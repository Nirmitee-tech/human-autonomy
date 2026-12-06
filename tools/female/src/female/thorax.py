"""The thorax's junctions: her costal cartilages from the male template, and her ribs seated on her vertebrae.

Her ribs are the male ribs warped onto her CT ones (`female.ctwarp`); her costal cartilages are traced from the CT
(`female.ctbones`); her vertebrae, sternum and manubrium are HuBMAP's, placed by region (`female.hubmap`). Where they
meet, two things fall short:

- Her segmented costal cartilages are rough CT traces, and 6 and 7 stop 17-70 mm short of her (HuBMAP) sternum.
  `fit_cartilage` replaces each (1-7 of each side) with the male BodyParts3D cartilage: his cartilage mapped by its
  two ends (where it meets his rib, onto her rib's anterior end; where it meets his sternum, onto her sternum at the
  same level), then turned about the line between them to lie on her own piece. `run` writes all 14
  (`thorax/<BodyParts3D file ID>.ply`).
- Some rib heads stop a few mm short of their vertebra. `seat_ribs` (in the export) turns each of ribs 1-10, at most
  RIB_TURN_DEG, about its junction with its cartilage (or its far end) until its gap to its vertebra is his
  (`joints.seat_turn`), and moves each floating rib (11, 12) there instead (`joints.seat_joint`).
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from pathlib import Path

import numpy as np
import trimesh
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.joints import contact_centre, joint_gaps, seat_joint, seat_turn
from female.limbs import ORDINALS
from female.warp import _describe, _sample

RIB_TURN_DEG = 3.0  # a rib turns at most this far about its junction
FLOATING_RIBS = (11, 12)  # these have no anterior attachment: they are moved (`joints.seat_joint`), not turned
PIVOT_CONTACT_MM = (
    2.0  # a rib turns about its junction with its cartilage if they come this close, else about its far end
)
FAR_END_MM = 5.0  # a rib's far end: its vertices within this of the farthest from its vertebra's centroid
LEVEL_BAND_MM = 2.0  # her sternum "at a level": its surface within this of the level's plane
RAY_MM = 2.0  # her sternal end: the surface at the level within this of the ray from its middle, the farthest out
PIECE_REACH_MM = 20.0  # her cartilage piece: its surface within this of the line between the template's mapped ends
ROLL_STEPS_DEG = ((2.0, 180.0), (0.25, 2.0))  # the turn about that line: searched on grids (step, half width)
ROLL_TRIM = 0.8  # the turn's cost: the mean of the nearest 80% of her piece's distances to the template
SAMPLES = 4000  # surface points per mesh for the fits
TEMPLATE_CARTILAGES = (1, 2, 3, 4, 5, 6, 7)  # every costal cartilage is fitted from the male's
# her own segmented cartilage k of a side: the ctbones step's output, which no bones.csv row ships any more
PIECE = "ctbones/costal_cartilage_{side}_{k}.ply"


# --- the ribs --------------------------------------------------------------------------------------------------------


def rib_pivot(
    rib: trimesh.Trimesh, vertebra: trimesh.Trimesh, cartilage: trimesh.Trimesh | None = None
) -> tuple[np.ndarray, str]:
    """What a rib turns about: where it meets its `cartilage` (`joints.contact_centre`), if they come within
    PIVOT_CONTACT_MM; else (a floating rib, or one whose cartilage is not its own) its far end, the middle of its
    vertices within FAR_END_MM of the one farthest from its `vertebra`. Returns the point and which it is."""
    if cartilage is not None and joint_gaps({"c": (rib, cartilage)})["c"]["gap_mm"] <= PIVOT_CONTACT_MM:
        return contact_centre(rib, cartilage), "cartilage"
    d = np.linalg.norm(rib.vertices - vertebra.centroid, axis=1)
    return rib.vertices[d >= d.max() - FAR_END_MM].mean(0), "far end"


def seat_ribs(
    bones: Mapping[str, trimesh.Trimesh], rows: Sequence, male: Mapping[str, trimesh.Trimesh]
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Seat each rib of `rows` (`export.BoneRow`s; `bones` and `male`, her and his meshes by file ID) whose thoracic
    vertebra is there too, until its gap to vertebra k is his rib k's to his vertebra k:

    - ribs 1-10 turned about their pivot (`rib_pivot`; the cartilage is costal cartilage k for ribs 1-7, none for 8-10,
      whose cartilage is not their own) by at most RIB_TURN_DEG (`joints.seat_turn`);
    - the floating ribs (FLOATING_RIBS), which have no anterior attachment to keep, moved by at most
      `joints.SEAT_MAX_MM` (`joints.seat_joint`): a turn about their far end moves the head across the rib, and their
      vertebra may lie along it.

    Returns `bones` with the ribs replaced, and per rib ("right 1"...) how it was seated (the pivot and turn, or the
    translation), the target, the gaps before and after and the residual (after - target)."""
    by_name = {r.name: r.file_id for r in rows}
    out = dict(bones)
    report = {}
    for side in ("right", "left"):
        S = side.capitalize()
        for k, o in enumerate(ORDINALS, 1):
            rib, vertebra = by_name.get(f"{S} {o} rib"), by_name.get(f"{o.capitalize()} thoracic vertebra")
            if rib is None or vertebra is None:
                continue
            target = joint_gaps({"v": (male[rib], male[vertebra])})["v"]["gap_mm"]
            group, pairs, targets = {"rib": bones[rib]}, {"vertebra": ("rib", bones[vertebra])}, {"vertebra": target}
            if k in FLOATING_RIBS:
                seated, r = seat_joint(group, pairs, targets)
                seat = {"seat": "translation", "translation_mm": r["translation_mm"], "moved_mm": r["moved_mm"]}
                seat["limit_mm"] = r["limit_mm"]
            else:
                cartilage = by_name.get(f"{S} {o} costal cartilage") if k <= 7 else None
                pivot, how = rib_pivot(bones[rib], bones[vertebra], None if cartilage is None else bones[cartilage])
                seated, r = seat_turn(group, pairs, targets, pivot, RIB_TURN_DEG)
                seat = {"seat": "turn", "pivot": how, "pivot_mm": r["pivot_mm"], "rotation_deg": r["rotation_deg"]}
                seat |= {"turned_deg": r["turned_deg"], "limit_deg": RIB_TURN_DEG}
            out[rib] = seated["rib"]
            after = r["after"]["vertebra"]["gap_mm"]
            report[f"{side} {k}"] = {
                **seat,
                "target_mm": round(target, 3),
                "before_mm": r["before"]["vertebra"]["gap_mm"],
                "after_mm": after,
                "residual_mm": round(after - target, 3),
            }
    return out, report


# --- the cartilages --------------------------------------------------------------------------------------------------


def _sternum_axis(sternum: trimesh.Trimesh) -> tuple[np.ndarray, float, float]:
    """The sternum's long axis (pointing down: RAS -S), and its surface's extent along it."""
    p = _sample(sternum, SAMPLES, seed=1)
    u = np.linalg.svd(p - p.mean(0), full_matrices=False)[2][0]
    u = u if u[2] < 0 else -u
    t = p @ u
    return u, float(t.min()), float(t.max())


def _turn(axis: np.ndarray, deg: float) -> np.ndarray:
    return Rotation.from_rotvec(np.deg2rad(deg) * axis).as_matrix()


def _onto(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """The least rotation taking unit vector `a` onto unit vector `b`."""
    v, c = np.cross(a, b), float(a @ b)
    if np.linalg.norm(v) < 1e-12:
        if c > 0:
            return np.eye(3)
        other = np.eye(3)[np.argmin(np.abs(a))]
        axis = np.cross(a, other)
        return _turn(axis / np.linalg.norm(axis), 180.0)
    return Rotation.from_rotvec(v / np.linalg.norm(v) * np.arctan2(np.linalg.norm(v), c)).as_matrix()


def fit_cartilage(
    his_cartilage: trimesh.Trimesh,
    his_rib: trimesh.Trimesh,
    his_sternum: trimesh.Trimesh,
    her_rib: trimesh.Trimesh,
    her_sternum: trimesh.Trimesh,
    her_piece: trimesh.Trimesh,
) -> tuple[trimesh.Trimesh, dict]:
    """His costal cartilage fitted between her rib and her sternum (each sternum: the body and the manubrium).

    - His ends: where his cartilage meets his rib, and where it meets his sternum (`joints.contact_centre`).
    - Hers: where her rib meets her own (short) cartilage `her_piece`; and the point of her sternum at the level along
      it that his sternal end has along his (the same share of its length), in the direction his end lies from the
      middle of his sternum there: where the ray from the middle of hers at that level leaves her sternum.
    - The map: the similarity taking his ends onto hers (his scale is her ends' distance over his), turning his
      cartilage the least way; then the turn about the line between her ends (the one rigid motion that keeps both)
      that lays it closest to her piece (the trimmed mean of her piece's distances to it, over her piece's surface
      within PIECE_REACH_MM of that line).

    Returns the fitted mesh (his faces) and a report: the ends, the scale, the turn and her piece's distances."""
    a_m, b_m = contact_centre(his_cartilage, his_rib), contact_centre(his_cartilage, his_sternum)
    a_f = contact_centre(her_rib, her_piece)
    u_m, lo_m, hi_m = _sternum_axis(his_sternum)
    u_f, lo_f, hi_f = _sternum_axis(her_sternum)
    share = (b_m @ u_m - lo_m) / (hi_m - lo_m)
    m_pts = _sample(his_sternum, 4 * SAMPLES, seed=2)
    c_m = m_pts[np.abs(m_pts @ u_m - b_m @ u_m) <= LEVEL_BAND_MM].mean(0)
    ray = (b_m - c_m) - ((b_m - c_m) @ u_m) * u_m  # from his sternum's middle at that level, out to his cartilage
    ray -= (ray @ u_f) * u_f
    ray /= np.linalg.norm(ray)
    f_pts = _sample(her_sternum, 4 * SAMPLES, seed=2)
    at = f_pts[np.abs(f_pts @ u_f - (lo_f + share * (hi_f - lo_f))) <= LEVEL_BAND_MM]
    if not len(at):
        raise ValueError("her sternum has no surface at his cartilage's level")
    c_f = at.mean(0)
    out = (at - c_f) @ ray
    near = at[(out > 0) & (np.linalg.norm((at - c_f) - out[:, None] * ray, axis=1) <= RAY_MM)]
    if not len(near):
        raise ValueError("her sternum has no surface along his cartilage's direction at its level")
    b_f = near[np.argmax((near - c_f) @ ray)]
    scale = float(np.linalg.norm(b_f - a_f) / np.linalg.norm(b_m - a_m))
    d_m, d_f = (b_m - a_m) / np.linalg.norm(b_m - a_m), (b_f - a_f) / np.linalg.norm(b_f - a_f)
    R0 = _onto(d_m, d_f)

    def placed(points: np.ndarray, roll: float) -> np.ndarray:
        return a_f + scale * (points - a_m) @ (_turn(d_f, roll) @ R0).T

    piece = _sample(her_piece, SAMPLES, seed=3)
    along = np.clip((piece - a_f) @ d_f, 0, np.linalg.norm(b_f - a_f))
    piece = piece[np.linalg.norm(piece - (a_f + along[:, None] * d_f), axis=1) <= PIECE_REACH_MM]
    template = _sample(his_cartilage, SAMPLES, seed=4)

    def cost(roll: float) -> float:
        d = np.sort(cKDTree(placed(template, roll)).query(piece)[0])
        return float(d[: max(1, int(ROLL_TRIM * len(d)))].mean())

    best = 0.0
    for step, half in ROLL_STEPS_DEG:
        best = min(np.arange(best - half, best + half + step / 2, step), key=cost)
    best = float((best + 180.0) % 360.0 - 180.0)
    fitted = trimesh.Trimesh(placed(his_cartilage.vertices, best), his_cartilage.faces.copy(), process=False)
    d = cKDTree(_sample(fitted, 4 * SAMPLES, seed=5)).query(piece)[0]
    T = np.eye(4)
    T[:3, :3] = scale * _turn(d_f, best) @ R0
    T[:3, 3] = a_f - T[:3, :3] @ a_m
    report = {
        "his_ends_mm": [np.round(a_m, 2).tolist(), np.round(b_m, 2).tolist()],
        "her_ends_mm": [np.round(a_f, 2).tolist(), np.round(b_f, 2).tolist()],
        "sternum_level_share": round(float(share), 3),
        "scale": round(scale, 4),
        "roll_deg": round(best, 2),
        "piece_points": len(piece),
        "piece_p50_mm": round(float(np.median(d)), 3) if len(d) else None,
        "piece_p95_mm": round(float(np.percentile(d, 95)), 3) if len(d) else None,
        "map": _describe(T),
    }
    return fitted, report


def cartilage_rows(rows: Sequence) -> list:
    """The template rows of `rows` (`export.load_bones`) that are costal cartilages TEMPLATE_CARTILAGES, in order."""
    return [
        r
        for r in rows
        if r.source == "template"
        and r.name.endswith(" costal cartilage")
        and ORDINALS.index(r.name.split()[1]) + 1 in TEMPLATE_CARTILAGES
    ]


def run(rows: Sequence, derived: Path, bp3d_dir: Path, out_dir: Path) -> dict:
    """Fit the male costal cartilages TEMPLATE_CARTILAGES of each side (`fit_cartilage`; `cartilage_rows` of `rows`,
    `export.load_bones`), and write each as `<out_dir>/<source_key>.ply` (RAS mm) with
    `thorax.json` (each fit's report) and a front picture (`thorax-front.png`: her ribs, sternum and own cartilage
    pieces grey, the fitted cartilages green). Her ribs, sternum and manubrium are read where their bones.csv rows
    say (`export.source_path`, under `derived`: the ribs from the ctwarp step, so run it first); her own cartilage
    pieces from the ctbones step (PIECE). Earlier outputs are removed first."""
    from female import qc
    from female.export import source_path
    from female.warp import load_bp3d

    by_name = {r.name: r for r in rows}
    chosen = cartilage_rows(rows)
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in [*out_dir.glob("*.ply"), out_dir / "thorax.json"]:
        old.unlink(missing_ok=True)
    names = ["Body of sternum", "Manubrium", *(r.name.replace("costal cartilage", "rib") for r in chosen)]
    his = load_bp3d(sorted({i for n in [*names, *(r.name for r in chosen)] for i in by_name[n].male_ids}), bp3d_dir)

    def his_part(name: str) -> trimesh.Trimesh:
        return trimesh.util.concatenate([his[i] for i in by_name[name].male_ids])

    def hers(name: str) -> trimesh.Trimesh:
        return trimesh.load(source_path(by_name[name], derived), process=False)

    her_sternum = trimesh.util.concatenate([hers("Body of sternum"), hers("Manubrium")])
    his_sternum = trimesh.util.concatenate([his_part("Body of sternum"), his_part("Manubrium")])
    report, fitted, shown = {}, {}, [(her_sternum, (0.95, 0.9, 0.6))]
    for r in chosen:
        rib = r.name.replace("costal cartilage", "rib")
        her_rib = hers(rib)
        k = ORDINALS.index(r.name.split()[1]) + 1
        piece = trimesh.load(Path(derived) / PIECE.format(side=r.side, k=k), process=False)
        mesh, rep = fit_cartilage(his_part(r.name), his_part(rib), his_sternum, her_rib, her_sternum, piece)
        rep["gaps"] = joint_gaps({"rib": (mesh, her_rib), "sternum": (mesh, her_sternum)})
        report[r.file_id] = {"name": r.name, "source_key": r.source_key, **rep}
        fitted[r.source_key] = mesh
        shown += [(her_rib, (0.75, 0.75, 0.75)), (piece, (0.55, 0.55, 0.55)), (mesh, (0.3, 0.85, 0.4))]
    for key, mesh in fitted.items():
        mesh.export(out_dir / f"{key}.ply")
    (out_dir / "thorax.json").write_text(json.dumps(report, indent=1))
    bounds = np.vstack([m.bounds for m, _ in shown])
    screen = qc.Screen("front", np.array([bounds.min(0), bounds.max(0)]), pixel=0.5)
    qc.save_panels(
        [("front: her ribs and pieces grey, fitted cartilages green", qc.draw(shown, screen)[0])],
        out_dir / "thorax-front.png",
    )
    return report
