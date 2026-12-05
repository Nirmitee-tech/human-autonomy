"""The female skull: the male head bones (BodyParts3D) warped onto the CT's TotalSegmentator `skull` label.

The female's upper jaw has no teeth, and her mouth hangs open by about their height. A jaw is a hinge, not a bend,
so the jaw (mandible and lower teeth) is placed and warped as a group of its own (`warp_head`), and afterwards
turned about its condyles until the teeth meet (`close_jaw`). The hyoid has no label: it rides the cranium's warp
and, given the CT, is then fitted rigidly to its own bone there (`fit_hyoid`).
"""

from __future__ import annotations

import csv
import json
from collections.abc import Collection, Mapping
from pathlib import Path

import nibabel as nib
import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.frames import _apply, icp
from female.warp import (
    FIT_SAMPLES,
    N_MAX,
    TOOLS,
    _describe,
    _sample,
    _stats,
    _union,
    bone_distances,
    load_bp3d,
    similarity_fit,
    target_distances,
    warp_group,
)

BONES_CSV = TOOLS / "female" / "bones.csv"
MALE_CSV = TOOLS / "pipeline" / "curation" / "skeleton-parts.csv"

SKULL_REGIONS = ("Skull", "Teeth", "Neck")  # male regions of the head's template bones (Neck: the hyoid)
MANDIBLE, HYOID = "FMA52748", "FMA52749"
NASAL_BONES = ("FMA53647", "FMA53648")

# Gates, on the female's outer skull surface to the nearest warped bone (p95). The vault is smooth and fits
# closely; the face, skull base and mandible hold thin, folded bone, so they get their own, looser limit.
VAULT_P95_MM, FACE_P95_MM = 2.5, 3.5
VAULT_ABOVE_NASION_MM = 10.0  # the vault starts this far above the nasion (the top of the nasal bones): the brows
JACOBIAN_RANGE = (0.5, 2.0)  # the warp may neither fold nor balloon a bone

JAW_STARTS = range(-40, 11, 10)  # hinge angles (degrees, negative opens) tried as starts for the jaw fit
JAW_ROUNDS = 4
JAW_REACH_MM = 12.0  # target points farther than this from the jaw are not the jaw's
OPEN_DEG, MAX_CLOSE_DEG, BITE_MM = 15, 40, 0.5  # shutting the jaw: search range (degrees) and tooth contact (mm)

HYOID_RADIUS_MM = 30.0  # how far from its warped place the hyoid's own bone is looked for
BONE_HU = 200
HYOID_SIZE = (0.5, 1.5)  # a CT piece's longest side, relative to the warped hyoid's, for it to be the hyoid
HYOID_MIN_VOXELS = 100
HYOID_RMS_MM = 2.0  # worst accepted ICP RMS of the hyoid onto that piece


class SkullError(RuntimeError):
    """The skull cannot be built to its gates."""


# --- the bones -----------------------------------------------------------------------------------------------------


def skull_parts(bones_csv: Path = BONES_CSV, male_csv: Path = MALE_CSV) -> dict[str, dict]:
    """The head's template rows of bones.csv: {source_key: {ids, part_id, name, region}}.

    These are the male parts in the Skull and Teeth regions and the hyoid (Neck). `ids` are the BodyParts3D file
    IDs the key lists (whitespace separated, as in the male catalog's male_mesh_ids).
    """
    with open(male_csv, newline="") as fh:
        male = {r["id"]: r for r in csv.DictReader(fh)}
    parts = {}
    with open(bones_csv, newline="") as fh:
        for row in csv.DictReader(fh):
            if row["source"] != "template":
                continue
            m = male[row["part_id"]]
            if m["region"] not in SKULL_REGIONS:
                continue
            ids = row["source_key"].split()
            if ids != m["male_mesh_ids"].split():
                raise ValueError(f"{row['file_id']}: source_key {row['source_key']!r} is not the male mesh list")
            parts[row["source_key"]] = {"ids": ids, "part_id": row["part_id"], "name": m["name"], "region": m["region"]}
    return parts


def jaw_keys(parts: Mapping[str, dict]) -> list[str]:
    """The mandible and the lower teeth: the bones that hinge open with the jaw."""
    return [
        k
        for k, p in parts.items()
        if p["part_id"] == MANDIBLE or (p["region"] == "Teeth" and " lower " in f" {p['name'].lower()} ")
    ]


# --- the jaw -------------------------------------------------------------------------------------------------------


def _hinge(axis: np.ndarray, pivot: np.ndarray, deg: float) -> np.ndarray:
    T = np.eye(4)
    T[:3, :3] = Rotation.from_rotvec(np.deg2rad(deg) * axis).as_matrix()
    T[:3, 3] = pivot - T[:3, :3] @ pivot
    return T


def _condyles(points: np.ndarray, axes: np.ndarray) -> np.ndarray:
    """The top back of the jaw on each side (a mandible's condyles), as 2x3. `axes` holds the head's lateral,
    anterior and superior directions as columns."""
    side, front, up = axes.T
    h = points @ up
    top = points[h >= h.max() - 15]
    mid = points.mean(0)
    out = []
    for half in (top[(top - mid) @ side > 0], top[(top - mid) @ side <= 0]):
        a = half @ front
        out.append(half[a <= np.percentile(a, 40)].mean(0))
    return np.array(out)


def _hinge_axis(points: np.ndarray, axes: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    cond = _condyles(points, axes)
    axis = cond[0] - cond[1]
    return axis / np.linalg.norm(axis), cond.mean(0)


def _fit_jaw(
    jaw_pts: np.ndarray, cranium_pts: np.ndarray, tgt: np.ndarray, axes: np.ndarray
) -> tuple[np.ndarray, float, int]:
    """The jaw's own similarity fit, made after the cranium's.

    A target point is the jaw's when it is nearer the jaw than the cranium and within JAW_REACH_MM of the jaw; the
    fit and that split are redone for JAW_ROUNDS rounds. The jaw can hang open by tens of degrees, too far for
    that to find from the closed pose, so each hinge angle in JAW_STARTS (about the axis through the condyles) is
    a start. Returns the fit that ends closest to the target (trimmed RMS, mm) and its start angle.
    """
    axis, pivot = _hinge_axis(jaw_pts, axes)
    to_cranium = cKDTree(cranium_pts).query(tgt)[0]
    whole = cKDTree(tgt)
    best: tuple[np.ndarray, float, int] | None = None
    for deg in JAW_STARTS:
        T = _hinge(axis, pivot, deg)
        for _ in range(JAW_ROUNDS):
            moved = _apply(jaw_pts, T)
            to_jaw = cKDTree(moved).query(tgt)[0]
            mine = tgt[(to_jaw < to_cranium) & (to_jaw < JAW_REACH_MM)]
            if len(mine) < 50:
                break
            step, _ = similarity_fit(moved, mine, init=np.eye(4))
            T = step @ T
        d = np.sort(whole.query(_apply(jaw_pts, T))[0])[: int(0.9 * len(jaw_pts))]
        rms = float(np.sqrt((d**2).mean()))
        if best is None or rms < best[1]:
            best = (T, rms, deg)
    assert best is not None
    return best


def warp_head(
    meshes: Mapping[str, trimesh.Trimesh],
    target: trimesh.Trimesh,
    fit: Collection[str],
    jaw: Collection[str],
    n_max: int = N_MAX,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Warp the head bones onto the target, the jaw as a group of its own (`warp.warp_group`).

    1. Similarity-fit the `fit` bones to the target, then refit on those outside the jaw (the cranium).
    2. Give the jaw its own similarity fit (`_fit_jaw`).
    3. Bend the cranium and the jaw, each with its own warp.

    Returns the meshes in the target's pose (the jaw as found) and the report of `warp.warp_group` plus the
    cranium's similarity and the jaw's fit.
    """
    rest = [k for k in fit if k not in jaw]
    jaw_fit = [k for k in jaw if k in fit]
    if not rest or not jaw_fit:
        raise ValueError("both the cranium and the jaw need bones to fit")
    tgt = _sample(target, FIT_SAMPLES, seed=1)
    S, _ = similarity_fit(_sample(_union(meshes, fit), FIT_SAMPLES), tgt)
    S, scale = similarity_fit(_sample(_union(meshes, rest), FIT_SAMPLES), tgt, init=S)
    J, rms, start = _fit_jaw(
        _apply(_sample(_union(meshes, jaw_fit), FIT_SAMPLES // 4), S),
        _apply(_sample(_union(meshes, rest), FIT_SAMPLES), S),
        tgt,
        S[:3, :3] / scale,
    )
    groups = {"cranium": [k for k in meshes if k not in jaw], "jaw": list(jaw)}
    out, report = warp_group(meshes, target, fit=fit, groups=groups, placed={"cranium": S, "jaw": J @ S}, n_max=n_max)
    jaw_report = {"keys": list(jaw), **_describe(J), "rms_mm": round(rms, 3), "start_deg": start}
    return out, {"similarity": _describe(S), "jaw": jaw_report, **report}


def close_jaw(
    meshes: Mapping[str, trimesh.Trimesh], jaw: Collection[str], lower: Collection[str], upper: Collection[str]
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Shut the mouth: turn the `jaw` bones about the axis through its condyles (the top back of the jaw bones
    other than the `lower` teeth; RAS axes) until the `lower` teeth first come within BITE_MM of the `upper` ones.

    The turn starts OPEN_DEG wider than the jaw is found, so teeth that already overlap are parted rather than
    pushed through. Returns the meshes (only the jaw's moved) and the turn: angle (degrees, positive closes),
    pivot, axis and 4x4.
    """
    hinge_keys = [k for k in jaw if k not in lower]
    axis, pivot = _hinge_axis(_sample(_union(meshes, hinge_keys), FIT_SAMPLES), np.eye(3))
    low = _sample(_union(meshes, lower), FIT_SAMPLES)
    top = _sample(_union(meshes, upper), FIT_SAMPLES)
    teeth = cKDTree(top)
    if np.linalg.norm(_apply(low, _hinge(axis, pivot, 1.0)).mean(0) - top.mean(0)) > np.linalg.norm(
        low.mean(0) - top.mean(0)
    ):
        axis = -axis  # positive turns now close

    def gap(deg: float) -> float:
        return float(teeth.query(_apply(low, _hinge(axis, pivot, deg)))[0].min())

    if gap(-OPEN_DEG) <= BITE_MM:
        raise SkullError(f"the lower teeth touch the upper ones even {OPEN_DEG} degrees wider open")
    coarse = np.arange(-OPEN_DEG, MAX_CLOSE_DEG + 1)
    hit = next((a for a in coarse if gap(a) <= BITE_MM), None)
    if hit is None:
        raise SkullError(f"the lower teeth never reach the upper ones within {MAX_CLOSE_DEG} degrees")
    deg = next(a for a in np.arange(hit - 1, hit + 0.01, 0.05) if gap(a) <= BITE_MM)
    T = _hinge(axis, pivot, deg)
    out = {
        k: trimesh.Trimesh(_apply(m.vertices, T), m.faces, process=False) if k in jaw else m for k, m in meshes.items()
    }
    turn = {
        "closing_deg": round(float(deg), 2),
        "pivot_mm": np.round(pivot, 2).tolist(),
        "axis": np.round(axis, 4).tolist(),
        "transform": T.tolist(),
    }
    return out, turn


# --- the hyoid -----------------------------------------------------------------------------------------------------


def fit_hyoid(
    hyoid: trimesh.Trimesh, ct, labels, affine: np.ndarray, radius: float = HYOID_RADIUS_MM
) -> tuple[trimesh.Trimesh, dict]:
    """Move the warped hyoid rigidly onto the CT's own hyoid.

    The candidates are pieces of bone (HU > BONE_HU) that carry no segmentation label (so not the mandible, skull or
    vertebrae), whose centroid lies within `radius` mm of the warped hyoid's, with at least HYOID_MIN_VOXELS voxels
    and a longest side within HYOID_SIZE of the warped hyoid's. The nearest is the hyoid; the warped one is fitted
    to its surface with ICP from their centroids. If no piece qualifies, or the fit is worse than HYOID_RMS_MM, the
    warped hyoid is kept. `ct` and `labels` may be nibabel array proxies: only a box around the hyoid is read.
    Returns the hyoid and a report: fitted or not (and why), shift (mm), rotation (degrees), RMS and 4x4.
    """
    from female.ctbones import surface

    centre = hyoid.vertices.mean(0)
    size = float(np.ptp(hyoid.vertices, 0).max())
    reach = radius + size
    corners = np.array([centre + reach * (2 * np.array(s) - 1) for s in np.ndindex(2, 2, 2)])
    ijk = nib.affines.apply_affine(np.linalg.inv(affine), corners)
    lo = np.maximum(np.floor(ijk.min(0)).astype(int), 0)
    hi = np.minimum(np.ceil(ijk.max(0)).astype(int) + 1, np.array(labels.shape))
    if np.any(hi <= lo):
        return hyoid, {"fitted": False, "reason": "the warped hyoid lies outside the CT"}
    box = tuple(slice(a, b) for a, b in zip(lo, hi))
    bone = (np.asarray(ct[box]) > BONE_HU) & (np.asarray(labels[box]) == 0)
    sub = affine @ np.vstack([np.column_stack([np.eye(3), lo]), [0, 0, 0, 1]])
    pieces, n = ndimage.label(bone, structure=np.ones((3, 3, 3)))
    found: list[tuple[float, int]] = []
    for i, where in enumerate(ndimage.find_objects(pieces), start=1):
        voxels = np.argwhere(pieces[where] == i) + [s.start for s in where]
        if len(voxels) < HYOID_MIN_VOXELS:
            continue
        world = nib.affines.apply_affine(sub, voxels)
        off = float(np.linalg.norm(world.mean(0) - centre))
        longest = float(np.ptp(world, 0).max())
        if off <= radius and HYOID_SIZE[0] * size <= longest <= HYOID_SIZE[1] * size:
            found.append((off, i))
    if not found:
        return hyoid, {"fitted": False, "reason": f"no bone of a hyoid's size within {radius} mm"}
    _, best = min(found)
    piece = surface(pieces == best, sub)
    src, dst = _sample(hyoid, 5000), _sample(piece, 10000, seed=1)
    init = np.eye(4)
    init[:3, 3] = dst.mean(0) - src.mean(0)
    T, rms = icp(src, dst, init)
    report = {
        "rms_mm": round(rms, 3),
        "piece_voxels": int((pieces == best).sum()),
        "shift_mm": round(float(np.linalg.norm(_apply(centre[None], T)[0] - centre)), 2),
        "rotation_deg": round(float(np.rad2deg(Rotation.from_matrix(T[:3, :3]).magnitude())), 2),
        "transform": T.tolist(),
    }
    if rms > HYOID_RMS_MM:
        return hyoid, {"fitted": False, "reason": f"ICP RMS {rms:.2f} mm is above {HYOID_RMS_MM} mm", **report}
    return trimesh.Trimesh(_apply(hyoid.vertices, T), hyoid.faces, process=False), {"fitted": True, **report}


# --- measuring and the gate ----------------------------------------------------------------------------------------


def measure(
    target: trimesh.Trimesh, meshes: Mapping[str, trimesh.Trimesh], fit: Collection[str], nasion_s: float
) -> dict:
    """Distances (mm) between the label and the warped bones, in the label's pose, by region.

    The label's outer surface is split at VAULT_ABOVE_NASION_MM above `nasion_s` (RAS S, mm) into the vault and the
    face, skull base and mandible below it. Label points that are not outer (inner table, orbits, nasal cavity) are
    recorded too. Per fit bone (the bones the label holds): its outer surface to the label.
    """
    pts, outer, d = target_distances(target, meshes)
    split = nasion_s + VAULT_ABOVE_NASION_MM
    vault = outer & (pts[:, 2] > split)
    return {
        "vault_split_s_mm": round(float(split), 2),
        "distance_mm": {
            "outer": _stats(d[outer]),
            "vault": _stats(d[vault]),
            "face_base_mandible": _stats(d[outer & ~vault]),
            "inner_not_gated": _stats(d[~outer]),
        },
        "bone_to_label_mm": bone_distances(meshes, list(fit), target),
    }


def gate(report: dict) -> dict:
    """The skull's gates from a report holding `measure`'s distances and the warp's Jacobian range."""
    dist, jac = report["distance_mm"], report["jacobian"]
    vault, face = dist["vault"]["p95"], dist["face_base_mandible"]["p95"]
    lo, hi = JACOBIAN_RANGE
    checks = {
        "vault p95": vault is not None and vault <= VAULT_P95_MM,
        "face, base and mandible p95": face is not None and face <= FACE_P95_MM,
        "Jacobian range": lo <= jac["min"] and jac["max"] <= hi,
    }
    failed = [name for name, ok in checks.items() if not ok]
    return {
        "vault_p95_mm": vault,
        "vault_limit_mm": VAULT_P95_MM,
        "face_p95_mm": face,
        "face_limit_mm": FACE_P95_MM,
        "jacobian": [jac["min"], jac["max"]],
        "jacobian_range": [lo, hi],
        "failed": failed,
        "passed": not failed,
    }


# --- output --------------------------------------------------------------------------------------------------------


def _clear_plys(out_dir: Path) -> None:
    for old in out_dir.glob("*.ply"):
        old.unlink()


def write_outputs(out_dir: Path, meshes: Mapping[str, trimesh.Trimesh], report: dict) -> None:
    """Write skull.json, and one `<key>.ply` per bone only if the gate passed. PLYs of an earlier run go first."""
    out_dir.mkdir(parents=True, exist_ok=True)
    _clear_plys(out_dir)
    (out_dir / "skull.json").write_text(json.dumps(report, indent=1))
    if report["gate"]["passed"]:
        for key, mesh in meshes.items():
            mesh.export(out_dir / f"{key}.ply")


def _colour(part: dict, in_jaw: bool) -> tuple[float, float, float]:
    """QC colours: cranium ivory, mandible blue, upper teeth yellow, lower teeth orange, hyoid green."""
    if part["part_id"] == MANDIBLE:
        return (0.55, 0.75, 1.0)
    if part["region"] == "Teeth":
        return (1.0, 0.55, 0.2) if in_jaw else (1.0, 0.9, 0.3)
    if part["region"] == "Neck":
        return (0.4, 0.9, 0.4)
    return (0.93, 0.89, 0.78)


def run(seg_path: Path, bp3d_dir: Path, out_dir: Path, ct_path: Path | None = None) -> dict:
    """Warp the male head bones onto the female CT's TotalSegmentator `skull` label, fit the hyoid (given the CT)
    and shut the jaw.

    Writes skull.json and front and side QC pictures (`skull-front.png`, `skull-side.png`) to `out_dir`, and, only
    if every gate passes, one `<source_key>.ply` per bone (RAS mm, mouth shut). PLYs of an earlier run are removed
    first. Raises SkullError if a gate fails (skull.json then records which).
    """
    from totalsegmentator.map_to_binary import class_map

    from female import qc
    from female.ctbones import surface

    out_dir.mkdir(parents=True, exist_ok=True)
    _clear_plys(out_dir)
    parts = skull_parts()
    files = load_bp3d(sorted({i for p in parts.values() for i in p["ids"]}), bp3d_dir)
    meshes = {k: trimesh.util.concatenate([files[i] for i in p["ids"]]) for k, p in parts.items()}
    seg = nib.load(seg_path)
    labels = np.asarray(seg.dataobj)
    skull = labels == next(i for i, n in class_map["total"].items() if n == "skull")
    target = surface(skull, seg.affine)
    fit = [k for k, p in parts.items() if p["region"] == "Skull"]  # the 22 bones the label covers
    jaw = jaw_keys(parts)
    found, report = warp_head(meshes, target, fit, jaw)

    hyoid = next(k for k, p in parts.items() if p["part_id"] == HYOID)
    ct = nib.load(ct_path) if ct_path is not None else None
    if ct is not None:
        found[hyoid], report["hyoid"] = fit_hyoid(found[hyoid], ct.dataobj, labels, ct.affine)
    else:
        report["hyoid"] = {"fitted": False, "reason": "no CT given"}
    nasion = max(float(found[k].vertices[:, 2].max()) for k, p in parts.items() if p["part_id"] in NASAL_BONES)
    report |= measure(target, found, fit, nasion)
    report["gate"] = gate(report)
    teeth = [k for k, p in parts.items() if p["region"] == "Teeth"]
    out, report["bite"] = close_jaw(found, jaw, [k for k in teeth if k in jaw], [k for k in teeth if k not in jaw])
    write_outputs(out_dir, out, report)

    background, affine = (ct.dataobj, ct.affine) if ct is not None else (skull.astype(np.int16) * 1500, seg.affine)
    colours = {k: _colour(p, k in jaw) for k, p in parts.items()}
    for view in ("front", "side"):
        qc.compare(
            background,
            affine,
            view,
            target.bounds,
            [(found[k], colours[k]) for k in found],
            [(out[k], colours[k]) for k in out],
            out_dir / f"skull-{view}.png",
        )

    g, sim, jw, hy = report["gate"], report["similarity"], report["jaw"], report["hyoid"]
    print(f"similarity: scale {sim['scale']}, rotation {sim['rotation_deg']} deg")
    print(f"jaw: scale {jw['scale']}, rotation {jw['rotation_deg']} deg; shut by {report['bite']['closing_deg']} deg")
    print("hyoid: " + (f"moved {hy['shift_mm']} mm (RMS {hy['rms_mm']} mm)" if hy["fitted"] else hy["reason"]))
    print(
        f"outer p95: vault {g['vault_p95_mm']} mm (gate {g['vault_limit_mm']}), face, base and mandible "
        f"{g['face_p95_mm']} mm (gate {g['face_limit_mm']}); Jacobian {g['jacobian']} (gate {g['jacobian_range']})"
    )
    if not g["passed"]:
        raise SkullError(f"skull fails its gate: {', '.join(g['failed'])}")
    print(f"{len(out)} bones -> {out_dir}")
    return report
