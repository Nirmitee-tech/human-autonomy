"""Her CT-traced bones made smooth: each male BodyParts3D bone warped onto her own (ribs, clavicles, scapulae, humeri).

The ctbones step meshes her ribs, clavicles, scapulae and humeri from TotalSegmentator's labels: marching cubes on
0.94 mm voxels, lightly smoothed. That is her shape, but a rough surface (`roughness` median about 9 degrees as
shipped, the male bones' 1.5-4). Here each is replaced by the male bone, bent onto hers the way `female.skull` bends
the male skull onto her CT (`warp.warp_group`): a two-way similarity fit (`warp.similarity_fit`), then coherent point
drift. The result has his mesh, so his smoothness and his triangle count (within the export's cap), and her shape.
Her right humerus's target is `humerus_right.ply`, her left mirrored and fitted to what the scan holds of her right
(`ctbones.mirror_fit`).

How stiff the warp is: SETTINGS (kernel width, smoothness weight, passes) are tried from the least stiff, and the
first whose result passes every gate (`gate`) is kept, so each bone takes her shape as closely as the gates allow:

- her surface, both ways: the warped bone's outer surface to her mesh (`warp.bone_distances`), and her outer surface
  to the warped bone (`warp.target_distances`: it must cover all of hers, her length and curvature, not lie on part of
  it), p95 at most P95_MM (SCAPULA_P95_MM for a scapula, whose blade is thin). A bone named in P95_EXCEPTIONS may go
  past the first (only that bone, only up to its accepted value); its coverage keeps the common limit;
- roughness median at most ROUGHNESS_DEG;
- the warp's Jacobian determinant over his vertices within JACOBIAN_RANGE: it neither folds nor stretches a bone to
  an extreme. The range is wider than the skull's (`skull.JACOBIAN_RANGE`): her lower ribs are shorter than his and
  are shortened along their length (down to about 0.34), her first ribs broader (up to about 2.25).

A bone that no setting passes is the closest of its fits (the least p95, the worse way), kept for inspection only.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import NamedTuple

import numpy as np
import trimesh

from female import warp
from female.limbs import ORDINALS
from female.warp import FIT_SAMPLES, N_MAX, _describe, _sample, _stats, similarity_fit

P95_MM = 2.5  # her surface to the warped bone and back, p95
SCAPULA_P95_MM = 3.0  # a scapula's blade is thin: a little partial volume moves her traced surface off the bone
ROUGHNESS_DEG = 5.0  # median angle between a vertex normal and its neighbours' mean
# the warp's Jacobian determinant over the template's vertices (controller ruling S2): no fold, no extreme stretch.
# Wider than the skull's [0.5, 2]: long thin ribs legitimately shorten or broaden more than a skull bends.
JACOBIAN_RANGE = (0.3, 2.5)


class Accepted(NamedTuple):
    """A per-bone exception to the bone-to-her p95 limit: the value accepted (mm), the value measured when it was
    accepted (mm) and why."""

    p95_mm: float
    measured_mm: float
    reason: str


# Per-bone exceptions (bones.csv file ID -> Accepted), each a controller ruling on measured data. Only the bone to her
# p95 is excused, and only for that bone up to that value; its her-to-bone coverage keeps the common limit.
P95_EXCEPTIONS = {
    "VF0004": Accepted(
        4.4,
        4.393,
        "ruling S3, left scapula: her TotalSegmentator label misses part of the thin supraspinous plate and the "
        "superior angle (CT sections at z -288/-303/-312 mm show bone there, outside her label); 77% of the warped "
        "surface over 3 mm from her mesh lies on CT bone (>= 250 HU within ~1 mm), against 86% of the surface on her "
        "mesh. Her surface to the warped bone (coverage) passes: p95 1.9 mm",
    ),
    "VF0015": Accepted(
        2.6,
        2.596,
        "ruling S4, left first rib: the male rib head reaches about 3 mm beyond her traced head, into soft tissue "
        "(the far surface's CT, max within ~1 mm, median 89 HU); coverage passes: p95 1.6 mm",
    ),
}
# (kernel width beta in mm, smoothness weight lambda, passes) for `warp.warp_group`, from the least stiff: a narrower
# kernel, a lighter weight and more passes each let the bone bend more. The fifth is the skull's.
SETTINGS = (
    (30.0, 0.5, 3),
    (30.0, 1.0, 3),
    (30.0, 2.0, 3),
    (40.0, 1.0, 3),
    (40.0, 3.0, 2),
    (40.0, 6.0, 2),
    (60.0, 10.0, 2),
)
# the last word of the male part's name -> the ctbones step's key stem
STEMS = {"rib": "rib", "clavicle": "clavicula", "scapula": "scapula", "humerus": "humerus"}
FAILED_DIR = "failed"  # under the output: the closest fit of a bone that fails its gate (not read by the export)


class CtWarpError(RuntimeError):
    """A bone cannot be warped to its gates."""


def target_key(name: str) -> str | None:
    """The ctbones step's key of the bone a male part (its English name) is warped onto, or None if this step does
    not make that part: "Right fifth rib" -> rib_right_5, "Left clavicle" -> clavicula_left, "Right scapula" ->
    scapula_right, "Right humerus" -> humerus_right."""
    words = name.lower().split()
    if len(words) < 2 or words[0] not in ("left", "right") or words[-1] not in STEMS:
        return None
    if words[-1] == "rib":
        return f"rib_{words[0]}_{ORDINALS.index(words[1]) + 1}" if len(words) == 3 and words[1] in ORDINALS else None
    return f"{STEMS[words[-1]]}_{words[0]}" if len(words) == 2 else None


def p95_limit(key: str) -> float:
    """The p95 limit (mm) of the bone with ctbones key `key`."""
    return SCAPULA_P95_MM if key.startswith("scapula") else P95_MM


def roughness(mesh: trimesh.Trimesh) -> np.ndarray:
    """Per vertex, the angle (degrees) between its normal and the mean of its 1-ring neighbours' normals (the normals
    the export writes, `export.vertex_normals`). A vertex with no neighbour gets 0."""
    from female.export import vertex_normals

    n = vertex_normals(mesh)
    e = np.asarray(mesh.edges_unique)
    total = np.zeros_like(n)
    np.add.at(total, e[:, 0], n[e[:, 1]])
    np.add.at(total, e[:, 1], n[e[:, 0]])
    length = np.linalg.norm(total, axis=1)
    cos = np.einsum("ij,ij->i", n, total) / np.where(length > 0, length, 1.0)
    return np.where(length > 0, np.rad2deg(np.arccos(np.clip(cos, -1.0, 1.0))), 0.0)


def _roughness_stats(mesh: trimesh.Trimesh) -> dict:
    r = roughness(mesh)
    return {"median": round(float(np.median(r)), 3), "p90": round(float(np.percentile(r, 90)), 3)}


def measure(mesh: trimesh.Trimesh, target: trimesh.Trimesh) -> dict:
    """The warped bone against her mesh: distances (mm) both ways over outer surfaces, and its roughness."""
    _, outer, d = warp.target_distances(target, {"bone": mesh})
    return {
        "distance_mm": {
            "bone_to_her": warp.bone_distances({"bone": mesh}, ["bone"], target)["bone"],
            "her_to_bone": _stats(d[outer]),
        },
        "roughness_deg": _roughness_stats(mesh),
    }


def gate(report: dict, limit_mm: float = P95_MM, accepted: Accepted | None = None) -> dict:
    """A warped bone's gates, from a report holding `measure`'s numbers and the warp's Jacobian range. `accepted`, the
    bone's entry in P95_EXCEPTIONS if it has one, replaces `limit_mm` for the bone to her p95 only."""
    dist, rough, jac = report["distance_mm"], report["roughness_deg"]["median"], report["jacobian"]
    there, back = dist["bone_to_her"]["p95"], dist["her_to_bone"]["p95"]
    there_limit = limit_mm if accepted is None else accepted.p95_mm
    lo, hi = JACOBIAN_RANGE
    checks = {
        "bone to her p95": there is not None and there <= there_limit,
        "her to bone p95": back is not None and back <= limit_mm,
        "roughness median": rough <= ROUGHNESS_DEG,
        "Jacobian range": lo <= jac["min"] and jac["max"] <= hi,
    }
    failed = [k for k, ok in checks.items() if not ok]
    return {
        "p95_limit_mm": limit_mm,
        "bone_to_her_limit_mm": there_limit,
        "exception": None if accepted is None else accepted._asdict(),
        "roughness_limit_deg": ROUGHNESS_DEG,
        "jacobian_range": [lo, hi],
        "failed": failed,
        "passed": not failed,
    }


def warp_bone(
    male: trimesh.Trimesh,
    target: trimesh.Trimesh,
    n_max: int = N_MAX,
    limit_mm: float = P95_MM,
    settings: Sequence[tuple[float, float, int]] = SETTINGS,
    accepted: Accepted | None = None,
) -> tuple[trimesh.Trimesh, dict]:
    """The male bone warped onto her mesh `target` (both RAS mm): a two-way similarity fit, then `warp.warp_group`
    with each of `settings` in turn until one passes `gate` (p95 limit `limit_mm`; `accepted`, a P95_EXCEPTIONS entry).

    Returns the warped mesh (his faces and vertex order) and a report: the similarity, every setting tried (its
    Jacobian, distances, roughness and failed gates), and the kept one's setting, Jacobian, distances, roughness and
    gate. If none passes, the kept one is the closest (the least p95, the worse way)."""
    S, _ = similarity_fit(_sample(male, FIT_SAMPLES), _sample(target, FIT_SAMPLES, seed=1), symmetric=True)
    tried, best = [], None
    for beta, lam, passes in settings:
        out, rep = warp.warp_group(
            {"bone": male}, target, placed={"all": S}, beta=beta, lam=lam, passes=passes, n_max=n_max
        )
        mesh = out["bone"]
        result = {
            "setting": {"beta_mm": beta, "lambda": lam, "passes": passes},
            "jacobian": dict(rep["jacobian"]),
            "sigma_mm": rep["nonrigid"].get("sigma_mm"),
            **measure(mesh, target),
        }
        result["gate"] = gate(result, limit_mm, accepted)
        d = result["distance_mm"]
        tried.append(
            {
                "setting": result["setting"],
                "jacobian": [result["jacobian"]["min"], result["jacobian"]["max"]],
                "bone_to_her_p95_mm": d["bone_to_her"]["p95"],
                "her_to_bone_p95_mm": d["her_to_bone"]["p95"],
                "roughness_median_deg": result["roughness_deg"]["median"],
                "failed": result["gate"]["failed"],
            }
        )
        worse = max(d["bone_to_her"]["p95"] or np.inf, d["her_to_bone"]["p95"] or np.inf)
        if best is None or result["gate"]["passed"] or worse < best[0]:
            best = (worse, mesh, result)
        if result["gate"]["passed"]:
            break
    assert best is not None, "no settings"
    _, mesh, result = best
    report = {"similarity": _describe(S), **result, "tried": tried, "triangles": len(male.faces)}
    return mesh, report


# --- the step --------------------------------------------------------------------------------------------------------


def _clear(out_dir: Path) -> None:
    for old in [*out_dir.glob("*.ply"), *(out_dir / FAILED_DIR).glob("*.ply")]:
        old.unlink()
    for name in ("ctwarp.json", "ctwarp-front.png"):
        (out_dir / name).unlink(missing_ok=True)


def run(rows: Sequence, ctbones_dir: Path, bp3d_dir: Path, out_dir: Path, n_max: int = N_MAX) -> dict:
    """Warp the male bone of each row of `rows` (`export.load_bones`) that this step makes (`target_key`) onto her
    ctbones mesh, and write `<out_dir>/<source_key>.ply` (RAS mm; the row's BodyParts3D file ID) for each that passes
    its gate, `ctwarp.json` (per row: the fit, every setting tried, the kept one's numbers and gate, and her CT mesh's
    roughness as the export would have shipped it, decimated to the same cap) and `ctwarp-front.png` (front and back:
    her CT bones beside the warped ones; a failing bone red). A failing bone's closest fit goes to `failed/`, which
    the export does not read. Earlier outputs are removed first. Raises CtWarpError, after writing the rest, if a bone
    fails."""
    from female import qc
    from female.export import MIN_TRIANGLES, decimate

    chosen = [r for r in rows if r.source == "template" and target_key(r.name)]
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / FAILED_DIR).mkdir(exist_ok=True)
    _clear(out_dir)
    males = warp.load_bp3d(sorted({i for r in chosen for i in r.male_ids}), bp3d_dir)
    report, before, after, failed = {}, [], [], []
    for r in chosen:
        key = target_key(r.name)
        male = trimesh.util.concatenate([males[i] for i in r.male_ids])
        hers = trimesh.load(Path(ctbones_dir) / f"{key}.ply", process=False)
        mesh, rep = warp_bone(male, hers, n_max=n_max, limit_mm=p95_limit(key), accepted=P95_EXCEPTIONS.get(r.file_id))
        cap = max(len(male.faces), MIN_TRIANGLES)
        shipped = decimate(hers, cap)
        rep["her_ct_mesh"] = {
            "triangles": len(hers.faces),
            "cap": cap,
            "shipped_triangles": len(shipped.faces),
            "roughness_deg": _roughness_stats(shipped),
        }
        report[r.file_id] = {"name": r.name, "target": key, "source_key": r.source_key, **rep}
        passed = rep["gate"]["passed"]
        mesh.export(out_dir / (f"{r.source_key}.ply" if passed else f"{FAILED_DIR}/{r.source_key}.ply"))
        if not passed:
            failed.append(r.file_id)
        before.append((hers, (0.85, 0.8, 0.7)))
        after.append((mesh, (0.93, 0.89, 0.78) if passed else (1.0, 0.2, 0.2)))
        d, rough, limit = rep["distance_mm"], rep["roughness_deg"]["median"], rep["gate"]["bone_to_her_limit_mm"]
        print(
            f"{r.name}: p95 {d['bone_to_her']['p95']} / {d['her_to_bone']['p95']} mm (limit {limit}), "
            f"roughness {rep['her_ct_mesh']['roughness_deg']['median']} -> {rough} deg, Jacobian "
            f"[{rep['jacobian']['min']}, {rep['jacobian']['max']}], setting {tuple(rep['setting'].values())}"
            + ("" if passed else f"  FAILED: {', '.join(rep['gate']['failed'])}"),
            flush=True,
        )
    report["failed"] = failed
    (out_dir / "ctwarp.json").write_text(json.dumps(report, indent=1))
    bounds = np.vstack([m.bounds for m, _ in before + after])
    panels = []
    for view in ("front", "back"):
        screen = qc.Screen(view, np.array([bounds.min(0), bounds.max(0)]), pixel=0.5)
        panels += [
            (f"{view}: her CT bones (ctbones)", qc.draw(before, screen)[0]),
            (f"{view}: the male bones warped onto them", qc.draw(after, screen)[0]),
        ]
    qc.save_panels(panels, out_dir / "ctwarp-front.png")
    if failed:
        names = ", ".join(f"{fid} ({report[fid]['name']})" for fid in failed)
        raise CtWarpError(f"{len(failed)} bone(s) fail their gate: {names}")
    return report
