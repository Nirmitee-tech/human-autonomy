"""The female legs and feet: HuBMAP's leg bones refitted on her stitched CT, and the male foot as one rigid copy.

Her legs run across the CT's two series: 370 (head first) holds her thighs down to mid-thigh, 371 (feet first) the
rest, in a frame of its own. `stitch_371` moves 371 into the 370 frame. The series barely overlap (they meet at
mid-thigh), so the stitch is bridged by the femur, which both hold part of: HuBMAP's femur (of the same donor) is
fitted to her femur in both series at once, and her shaft must run on across the cut.

Each HuBMAP leg bone (femur, patella, tibia, fibula) is then refitted rigidly on its own to her bone in the stitched
CT (`refit_bone`). Each foot ships as one rigid copy of the male BodyParts3D foot (tarsals, metatarsals, phalanges,
sesamoids), scaled by her tibia over his, placed by its talus and calcaneus on her rear foot (`fit_foot`) and seated
at the ankle (`joints.seat_joint`). The export re-poses the limbs to the male stance.

The Denver lower-body meshes (Andreassen et al. 2023) are not used: their files were not available. Loading them is
a follow-up.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path

import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree

from female.chain import BONE_POINTS, OWN_MM, REACH_MM, _joint, _long_axis, _near, _target, _trimmed, _turn
from female.ctbones import surface
from female.frames import _apply, icp, kabsch
from female.hubmap import _fit
from female.hubmap import _sample as _even
from female.joints import SignedDistance, joint_targets, seat_joint
from female.limbs import (
    BONE_HU,
    BONES_CSV,
    MALE_CSV,
    _axes,
    _largest,
    _length,
    catalog_parts,
    fit_rigid_group,
    joined_bone,
)
from female.limbs import write_outputs as _write_outputs
from female.warp import SURFACE_DENSITY, _dense, _describe, _sample, _union, similarity_fit

# --- the stitch ---
EDGE_MM = 3.0  # a series' bone surface this close to its first or last slice is where the scan cut her: left out
STITCH_DENSITY = 1.0  # surface samples per mm^2 for the stitch
JUNCTION_MM = 10.0  # each series' femur surface this close to the cut between the series
AXIS_MM = 40.0  # the shaft's direction at the cut: the centreline of series 370's last this many mm of femur
OVERLAP_MAX_MM = 200.0  # the stitch is started with the series overlapping by 0 .. this much
OVERLAP_STEP_MM = 25.0
START_STEPS = 150  # ICP steps from each start (a femur slides slowly along its shaft)
START_EVERY = 4  # with every this many of the femur's points
STITCH_ROUNDS = 6  # then: refit the femur on both series, refit the stitch, this often
STITCH_STEPS = 15  # ICP steps of the stitch per round
STITCH_TRIM = 0.9  # each term keeps its nearest 90% of pairs
STITCH_GATE_MM = 1.5  # the stitch gate: the femur's shaft across the cut, RMS
PER_LEG_SHARE = 0.10  # each leg is stitched on its own if the joint stitch fits a leg this much worse than its own

# --- the leg bones ---
LEG_BONES = ("femur", "patella", "tibia", "fibula")
LEG_GATES_MM = {"femur": 2.0, "patella": 2.5, "tibia": 2.0, "fibula": 2.0}  # own rigid-fit RMS
CT_DENSITY = 2.0  # her bone surface: samples per mm^2
OWNED_MM = 3.0  # her bone surface this close to a fitted leg bone (and nearer it than to the others) is that bone's

# --- the foot ---
FOOT_TURNS_DEG = range(-80, 41, 10)  # starts: the male foot turned about her ankle's axis (toes down < 0)
FOOT_TILTS_DEG = (-15, 0, 15)  # and tilted about the foot's long axis
FOOT_ABOVE_MM = 40.0  # her rear foot: her bone up to this far above her tibia's lowest point
FOOT_CLEAR_MM = 1.5  # less what lies within this of her fitted tibia or fibula
POSE_ROUNDS = 3  # the foot's pose: similarity fits, each on her bone gathered afresh near the pair
QC_WINDOW_HU = (200.0, 1600.0)

SIDES = {"left": "L", "right": "R"}


class LegError(RuntimeError):
    """The legs cannot be built to their gates."""


# --- her leg's bone in a CT ------------------------------------------------------------------------------------------


def leg_bone_mask(ct: np.ndarray, affine: np.ndarray, side: str) -> np.ndarray:
    """One leg's bone (`side`: the patient's 'left' or 'right'; RAS x > 0 is the right) in a CT of the legs: HU over
    BONE_HU on that side of the midline (x = 0), kept by `limbs.joined_bone` (no wires or specks), each axial slice's
    holes filled (a long bone's marrow is fat: its cortex alone is over BONE_HU). Her feet nearly meet: her left big
    toe crosses the midline by up to 10 mm, 3-6 mm from her right foot, so a sliver of it goes with the right leg.
    Nothing is fitted to it (the foot is placed by its talus and calcaneus); a split by bone connectivity cannot tell
    whose a toe is where the two touch or lie gaps apart. Returns a mask of the CT."""
    if side not in SIDES:
        raise ValueError(f"side must be 'left' or 'right', not {side!r}")
    ct = np.asarray(ct)
    world, coords = _axes(affine, ct.shape)
    xa, sa = world.index(0), world.index(2)
    idx = np.flatnonzero(coords[xa] > 0 if side == "right" else coords[xa] < 0)
    crop = tuple(slice(int(idx[0]), int(idx[-1]) + 1) if a == xa else slice(None) for a in range(3))
    spacing = [abs(float(affine[w, a])) for a, w in enumerate(world)]
    leg = joined_bone(np.asarray(ct[crop]) > BONE_HU, spacing)
    out = np.zeros(ct.shape, bool)
    out[crop] = np.stack([ndimage.binary_fill_holes(sl) for sl in np.moveaxis(leg, sa, 0)], sa)
    return out


def _surface_points(mask: np.ndarray, affine: np.ndarray, density: float, seed: int) -> np.ndarray:
    """Dense points (RAS mm) on a mask's surface, less those within EDGE_MM of the volume's first or last slice
    along S (the cut faces where the scan ends)."""
    points = _dense(surface(mask, affine), density, seed=seed)
    world, coords = _axes(affine, mask.shape)
    s = coords[world.index(2)]
    return points[(points[:, 2] > s.min() + EDGE_MM) & (points[:, 2] < s.max() - EDGE_MM)]


# --- the stitch: series 371 into the 370 frame -----------------------------------------------------------------------


def _centreline_axis(points: np.ndarray) -> np.ndarray:
    """The direction (pointing up, +S) of a shaft's centreline through its surface `points`: the line through the
    middles of its 2 mm slices."""
    bins = np.floor(points[:, 2] / 2.0).astype(int)
    middles = np.array([points[bins == b].mean(0) for b in np.unique(bins) if (bins == b).sum() >= 20])
    u = _long_axis(middles)
    return u if u[2] > 0 else -u


def _slide(points: np.ndarray, z: np.ndarray | float, u: np.ndarray) -> np.ndarray:
    """`points` moved along the direction `u` to the heights `z`."""
    return points + ((z - points[:, 2]) / u[2])[:, None] * u


class _Leg:
    """One leg's stitch data: her femur's surface in 370 (`low`: its cut-free part near the cut), her leg's surface
    in 371 (its own frame; `high`: near the cut), the shaft's direction at the cut (`u`), and the bridging femur's
    points (370 frame)."""

    def __init__(self, femur370, affine370, leg371, affine371, femur: trimesh.Trimesh, seed: int):
        self.p370 = _surface_points(femur370, affine370, STITCH_DENSITY, seed)
        bridge = _dense(femur, STITCH_DENSITY, seed=seed + 1)
        p371 = _surface_points(leg371, affine371, STITCH_DENSITY, seed + 2)
        self.top371 = float(p371[:, 2].max())  # 371's cut, in its own frame
        length = float(np.ptp(bridge[:, 2]))
        self.p371 = p371[p371[:, 2] >= self.top371 - length]  # the femur cannot reach farther from the cut
        self.bottom370 = float(self.p370[:, 2].min())
        self.low = self.p370[self.p370[:, 2] <= self.bottom370 + JUNCTION_MM]
        self.high = self.p371[self.p371[:, 2] >= self.top371 - JUNCTION_MM]
        self.u = _centreline_axis(self.p370[self.p370[:, 2] <= self.bottom370 + AXIS_MM])
        self.bridge = bridge
        self.tree371 = cKDTree(self.p371)

    def bridge_pairs(
        self, T: np.ndarray, G: np.ndarray, trim: float, every: int = 1
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """The femur (moved by `G`; every `every`th point) below 371's cut (moved by `T`), each point paired with
        her nearest bone surface in 371: (371 points in 371's frame, femur points in the 370 frame, distances)."""
        b = _apply(self.bridge[::every], G)
        b = b[b[:, 2] < _apply(np.array([[0, 0, self.top371]]), T)[0, 2]]
        d, i = self.tree371.query(_apply(b, np.linalg.inv(T)))
        keep = d <= np.quantile(d, trim)
        return self.p371[i[keep]], b[keep], d

    def junction_pairs(self, T: np.ndarray, trim: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Her shaft across the cut: each series' surface near it, slid along the shaft into the heights the other
        series' holds there (no farther: where they overlap, not at all), paired with the other's nearest point there,
        both ways. Only the miss across the shaft counts (along it, a tube tells nothing, and the bands' ends would
        pull): returns (371 points, where they should lie in the 370 frame, the misses across the shaft)."""
        high = _apply(self.high, T)
        lo, hi = self.low[:, 2], high[:, 2]
        b = _slide(high, np.clip(hi, lo.min(), lo.max()), self.u)  # 371 points among 370's heights
        ia = cKDTree(self.low).query(b)[1]
        a = _slide(self.low, np.clip(lo, hi.min(), hi.max()), self.u)  # 370 points among 371's heights
        ib = cKDTree(high).query(a)[1]
        src = np.vstack([self.high, self.high[ib]])
        moved = np.vstack([b, high[ib]])
        miss = np.vstack([self.low[ia], a]) - moved
        miss -= (miss @ self.u)[:, None] * self.u
        d = np.linalg.norm(miss, axis=1)
        keep = d <= np.quantile(d, trim)
        return src[keep], (_apply(src, T) + miss)[keep], d


def _fit_stitch(
    legs: Mapping[str, _Leg], T: np.ndarray, G: Mapping[str, np.ndarray], steps: int, junction: bool, every: int = 1
) -> np.ndarray:
    """Steps of a two-term ICP for the stitch (371 -> 370): each leg's femur (as placed by `G`; every `every`th
    point) on her 371 bone, and, with `junction`, her shaft run on across the cut, the two terms weighted alike."""
    for _ in range(steps):
        src, dst = [], []
        for side, leg in legs.items():
            s, d, _ = leg.bridge_pairs(T, G[side], STITCH_TRIM, every)
            src.append(s)
            dst.append(d)
            if junction:
                js, jd, _ = leg.junction_pairs(T, STITCH_TRIM)
                k = max(1, int(round(len(s) / max(len(js), 1))))
                src.append(np.repeat(js, k, 0))
                dst.append(np.repeat(jd, k, 0))
        step = kabsch(np.vstack(src), np.vstack(dst)) @ np.linalg.inv(T)
        T = step @ T
        if np.linalg.norm(step[:3, 3]) < 1e-3 and np.allclose(step[:3, :3], np.eye(3), atol=1e-6):
            break
    return T


def _refit_femur(leg: _Leg, T: np.ndarray, G: np.ndarray) -> np.ndarray:
    """The bridging femur refitted (rigid ICP, femur to bone) onto her femur in both series, 371 moved by `T`."""
    G, _ = icp(leg.bridge, np.vstack([leg.p370, _apply(leg.p371, T)]), G, iterations=30)
    return G


def _residuals(leg: _Leg, T: np.ndarray, G: np.ndarray) -> dict:
    """How well a stitch fits one leg (mm): her shaft across the cut (`junction`, both ways), and the femur placed by
    `G` to her bone in 371 (`bridge`, RMS over all its points below the cut)."""
    _, _, j = leg.junction_pairs(T, 1.0)
    _, _, b = leg.bridge_pairs(T, G, 1.0)
    rms_j, rms_b = float(np.sqrt((j**2).mean())), float(np.sqrt((b**2).mean()))
    return {
        "junction": {"rms_mm": round(rms_j, 3), "p95_mm": round(float(np.percentile(j, 95)), 3), "points": len(j)},
        "bridge_rms_mm": round(rms_b, 3),
        "rms_mm": round(float(np.sqrt((rms_j**2 + rms_b**2) / 2)), 3),
        "cut_mm": {
            "series_370_ends": round(leg.bottom370, 1),
            "series_371_starts": round(float(_apply(np.array([[0, 0, leg.top371]]), T)[0, 2]), 1),
        },
    }


def _stitched(legs: Mapping[str, _Leg], T0: np.ndarray) -> tuple[np.ndarray, dict[str, np.ndarray]]:
    """The stitch of `legs` together, from `T0`: rounds of the femurs refitted on both series and the stitch refitted
    on the femurs and the shafts across the cut."""
    T, G = T0, {side: np.eye(4) for side in legs}
    for _ in range(STITCH_ROUNDS):
        T = _fit_stitch(legs, T, G, STITCH_STEPS, junction=True)
        G = {side: _refit_femur(leg, T, G[side]) for side, leg in legs.items()}
    return T, G


def stitch_371(
    femur370: Mapping[str, np.ndarray],
    affine370: np.ndarray,
    leg371: Mapping[str, np.ndarray],
    affine371: np.ndarray,
    femurs: Mapping[str, trimesh.Trimesh],
) -> tuple[dict[str, np.ndarray], dict]:
    """The rigid transform (4x4) moving CT series 371 into the 370 frame, per leg.

    `femur370`: side -> her femur in series 370 (a mask, `affine370`); `leg371`: side -> her leg's bone in 371
    (`leg_bone_mask`, `affine371`); `femurs`: side -> a whole femur in the 370 frame, roughly on hers (HuBMAP's).
    Series 370 holds her femurs' upper part, 371 the rest; they may overlap little or not at all, so the femur
    bridges them:
    - Starts: 371's cut onto 370's (its in-plane offset from the two femurs' middles there), overlapping by 0 to
      OVERLAP_MAX_MM; from each, rigid ICP of the femur's part below the cut onto her bone in 371; the start whose
      fit ends nearest (trimmed RMS) wins.
    - Then STITCH_ROUNDS rounds: each femur refitted onto her femur in both series together; the stitch refitted on
      two terms, weighted alike: the femur's part below the cut on her bone in 371, and her shaft run on across the
      cut (the surfaces of both series within JUNCTION_MM of it, slid along the shaft to one height, must meet).
    - Both legs are stitched together, then each on its own. Her legs keep the joint stitch unless it fits one leg
      clearly worse than that leg's own (its RMS over PER_LEG_SHARE higher): her legs moved between the scans.
    - The gate, per leg: her shaft across the cut (`junction`), RMS at most STITCH_GATE_MM.
    Returns side -> 4x4 (371 -> 370), and a report: the mode ('joint' or 'per leg'), the starts, per leg its
    transform, residuals (the joint and its own) and whether it passed."""
    sides = list(femurs)
    legs = {s: _Leg(femur370[s], affine370, leg371[s], affine371, femurs[s], 10 * n) for n, s in enumerate(sides)}
    shift = np.mean([leg.low.mean(0)[:2] - leg.high.mean(0)[:2] for leg in legs.values()], 0)
    cut = np.mean([leg.bottom370 - leg.top371 for leg in legs.values()])
    G0 = {s: np.eye(4) for s in sides}
    starts = []
    for overlap in np.arange(0.0, OVERLAP_MAX_MM + 1e-6, OVERLAP_STEP_MM):
        T = np.eye(4)
        T[:3, 3] = [*shift, cut + overlap]
        T = _fit_stitch(legs, T, G0, START_STEPS, junction=False, every=START_EVERY)
        score = float(np.mean([_trimmed(leg.bridge_pairs(T, G0[s], 1.0)[2]) for s, leg in legs.items()]))
        starts.append((score, overlap, T))
    score, overlap, T0 = min(starts, key=lambda st: st[0])
    T, G = _stitched(legs, T0)
    joint = {s: _residuals(legs[s], T, G[s]) for s in sides}
    own = {}
    for s in sides:
        Ts, Gs = _stitched({s: legs[s]}, T)
        own[s] = (Ts, _residuals(legs[s], Ts, Gs[s]))
    worse = {s: round(joint[s]["rms_mm"] / own[s][1]["rms_mm"] - 1, 3) for s in sides}
    per_leg = len(sides) > 1 and max(worse.values()) > PER_LEG_SHARE
    out = {s: (own[s][0] if per_leg else T) for s in sides}
    report: dict = {
        "method": "the femur (HuBMAP's) bridges the cut: fitted to her femur in both series at once, and her shaft run "
        "on across the cut",
        "starts": [{"overlap_mm": float(o), "score_mm": round(sc, 3)} for sc, o, _ in starts],
        "start": {"overlap_mm": float(overlap), "score_mm": round(score, 3)},
        "mode": "per leg" if per_leg else "joint",
        "joint": _describe(T),
        "gate_mm": STITCH_GATE_MM,
        "sides": {},
    }
    for s in sides:
        res = own[s][1] if per_leg else joint[s]
        passed = res["junction"]["rms_mm"] <= STITCH_GATE_MM
        report["sides"][s] = {
            **res,
            "joint_fit": joint[s],
            "own_fit": own[s][1],
            "joint_worse_by": worse[s],
            "transform": out[s].tolist(),
            "passed": bool(passed),
        }
    report["passed"] = all(v["passed"] for v in report["sides"].values())
    return out, report


# --- the leg bones ---------------------------------------------------------------------------------------------------


def leg_parts(bones_csv: Path = BONES_CSV, male_csv: Path = MALE_CSV) -> dict[str, dict]:
    """The leg bones of bones.csv (HuBMAP rows in the male Lower limb region: femur, patella, tibia, fibula per side):
    {source_key: {part_id, name, side, region, male_ids, bone}}."""
    parts = catalog_parts("hubmap", ["Lower limb"], bones_csv, male_csv)
    return {k: p | {"bone": k.rsplit("_", 1)[0]} for k, p in parts.items()}


def refit_bone(mesh: trimesh.Trimesh, ct: np.ndarray, gate: float) -> tuple[trimesh.Trimesh, dict]:
    """A bone (RAS mm, roughly in place) refitted rigidly onto her bone surface (`ct`: points on it, RAS mm), as
    HuBMAP's bones were placed (`hubmap._fit`: trimmed ICP of the bone's points onto hers, over the height range the
    CT holds). The gate: its own-fit RMS at most `gate`. Returns the moved bone and a report."""
    T, rms = _fit(_even(mesh, 20000), ct, np.eye(4))
    moved = trimesh.Trimesh(_apply(mesh.vertices, T), mesh.faces.copy(), process=False)
    report = {"rms_mm": round(rms, 3), "gate_mm": gate, "passed": bool(rms <= gate), "moved": _describe(T)}
    return moved, report


def owned_points(ct: np.ndarray, bones: Mapping[str, trimesh.Trimesh], key: str) -> np.ndarray:
    """Her bone surface points (`ct`) that are bone `key`'s: within OWNED_MM of it and nearer to it than to the other
    fitted `bones`."""
    keys = list(bones)
    pts = [_dense(bones[k], SURFACE_DENSITY, seed=11) for k in keys]
    label = np.concatenate([[i] * len(p) for i, p in enumerate(pts)])
    d, i = cKDTree(np.vstack(pts)).query(ct, distance_upper_bound=OWNED_MM)
    found = np.isfinite(d)
    mine = np.zeros(len(ct), bool)
    mine[found] = label[i[found]] == keys.index(key)
    return ct[mine]


# --- the foot --------------------------------------------------------------------------------------------------------


def foot_parts(bones_csv: Path = BONES_CSV, male_csv: Path = MALE_CSV) -> dict[str, dict]:
    """The foot bones of bones.csv (template rows in the male Lower limb region: 7 tarsals, 5 metatarsals, 14
    phalanges and the sesamoids, per side): {source_key: {ids, part_id, name, side, region, male_ids}}."""
    return catalog_parts("template", ["Lower limb"], bones_csv, male_csv)


def foot_role(parts: Mapping[str, dict], word: str) -> str:
    """The key of the one bone of `parts` whose name holds `word` ('talus', 'calcaneus')."""
    keys = [k for k, p in parts.items() if word in p["name"].lower()]
    if len(keys) != 1:
        raise ValueError(f"{len(keys)} bones named {word!r}")
    return keys[0]


def foot_starts(
    male_leg: trimesh.Trimesh, male_talus: trimesh.Trimesh, her_leg: trimesh.Trimesh, scale: float
) -> list[np.ndarray]:
    """Starts (4x4s: male -> her CT, at `scale`) for the male foot under her leg: his leg (`male_leg`: tibia, or
    tibia and fibula) fitted rigidly, at her size, onto hers (`her_leg`, the same bones), carrying his foot along;
    then turned about her ankle's axis (his left-right axis through his ankle: the middle of the talus's and tibia's
    nearest points) by each of FOOT_TURNS_DEG, and tilted about the foot's front-back axis by FOOT_TILTS_DEG."""
    src = _dense(male_leg, 1.0, seed=12)
    dst = _dense(her_leg, 1.0, seed=13)
    S = np.diag([scale, scale, scale, 1.0])
    S[:3, 3] = dst.mean(0) - scale * src.mean(0)
    S, _ = icp(src, dst, S, iterations=100, symmetric=True)
    ankle = _apply(_joint(_dense(male_talus, 1.0, seed=14), src)[None], S)[0]
    R = S[:3, :3] / np.cbrt(np.linalg.det(S[:3, :3]))
    across, along = R @ [1.0, 0, 0], R @ [0, 1.0, 0]
    return [
        _turn(ankle, along, tilt) @ _turn(ankle, across, turn) @ S for turn in FOOT_TURNS_DEG for tilt in FOOT_TILTS_DEG
    ]


def fit_foot(
    template: Mapping[str, trimesh.Trimesh],
    talus: str,
    calcaneus: str,
    target_mask: np.ndarray,
    affine: np.ndarray,
    starts: Sequence[np.ndarray],
    scale: float,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """The whole male foot (`template`) as one rigid copy at `scale`, placed by its `talus` and `calcaneus` on her
    rear foot (`target_mask`, `affine`).

    1. The pose: from each of `starts`, a two-way similarity fit (`warp.similarity_fit`) of the pair's points onto
       her bone near them (within `chain.REACH_MM`, then `chain.OWN_MM`, gathered afresh POSE_ROUNDS times); the one
       that ends nearest both ways (trimmed RMS) gives the pair's turn and place, at about the size her rear foot has
       (`free_scale`, recorded). A rigid fit at a size that is not hers settles lopsided, snug on one side of her bone
       and loose on the other, so its own starts are not trusted for the turn.
    2. That pose at `scale`, about the pair's middle, starts `limbs.fit_rigid_group`: rigid ICP of the pair, the
       whole foot carried along; the gate its pair's surface to her bone, p95 at most `limbs.PAIR_P95_MM`.
    Returns the placed foot and fit_rigid_group's report, with the free scale and which start gave the pose."""
    pair = [talus, calcaneus]
    pts = _sample(_union(template, pair), 2 * BONE_POINTS)
    _, tgt = _target(target_mask, affine, np.ones(target_mask.shape, bool))
    tree = cKDTree(tgt)
    best = None
    for n, start in enumerate(starts):
        S, k, near = start, 0.0, np.empty((0, 3))
        for r in range(POSE_ROUNDS):
            near = _near(tgt, tree, _apply(pts, S), REACH_MM if r == 0 else OWN_MM)
            if len(near) < 20:
                break
            S, k = similarity_fit(pts, near, init=S, iterations=30, symmetric=True)
        if len(near) < 20:
            continue
        moved = _apply(pts, S)
        score = _trimmed(tree.query(moved)[0]) + _trimmed(cKDTree(moved).query(near)[0])
        if best is None or score < best[0]:
            best = (score, S, k, n)
    if best is None:
        raise LegError("no bone of her rear foot near any start")
    _, S, k, n = best
    R, middle = S[:3, :3] / k, pts.mean(0)
    start = np.eye(4)
    start[:3, :3] = scale * R
    start[:3, 3] = _apply(middle[None], S)[0] - scale * R @ middle
    placed, report = fit_rigid_group(template, pair, target_mask, affine, [start])
    return placed, report | {"free_scale": round(k, 4), "pose_from_start": n}


def rear_foot_mask(
    leg: np.ndarray, affine: np.ndarray, tibia: trimesh.Trimesh, fibula: trimesh.Trimesh
) -> tuple[np.ndarray, np.ndarray]:
    """Her foot's bone, for the foot's fit: her leg's bone (`leg`, with `affine`) up to FOOT_ABOVE_MM above her
    (fitted) tibia's lowest point, less what lies within FOOT_CLEAR_MM of the tibia or fibula. Returns it cropped to
    its box, and the crop's affine."""
    vox = np.argwhere(leg)
    world = _apply(vox, affine)
    near = world[:, 2] <= tibia.vertices[:, 2].min() + FOOT_ABOVE_MM
    vox, world = vox[near], world[near]
    for bone in (tibia, fibula):
        clear = SignedDistance(bone)(world) > FOOT_CLEAR_MM
        vox, world = vox[clear], world[clear]
    if not len(vox):
        raise LegError("no foot bone below her tibia")
    lo, hi = vox.min(0), vox.max(0) + 1
    mask = np.zeros(hi - lo, bool)
    mask[tuple((vox - lo).T)] = True
    shift = np.eye(4)
    shift[:3, 3] = lo
    return mask, affine @ shift


def side_verdicts(stitched: bool, bones: Mapping[str, bool], foot: Mapping[str, bool]) -> dict[str, bool]:
    """What of one leg ships: each leg bone if the stitch and its own gate pass (`bones`: bone -> passed); the foot
    if its tibia and fibula ship and its own checks pass (`foot`: check -> passed)."""
    out = {k: bool(stitched and ok) for k, ok in bones.items()}
    out["foot"] = bool(out["tibia"] and out["fibula"] and all(foot.values()))
    return out


def write_outputs(out_dir: Path, meshes: Mapping[str, trimesh.Trimesh], report: dict) -> None:
    """Write legs.json, and one `<key>.ply` for each bone that ships. PLYs of an earlier run go first."""
    _write_outputs(out_dir, meshes, report, name="legs.json")


# --- QC pictures -----------------------------------------------------------------------------------------------------


def _corners(box: tuple[slice, ...]) -> np.ndarray:
    """The eight corner voxels (indices) of a box."""
    return np.array([[i, j, k] for i in (box[0].start, box[0].stop - 1) for j in (box[1].start, box[1].stop - 1)
                     for k in (box[2].start, box[2].stop - 1)], float)


def stitched_ct(
    hu370: np.ndarray,
    affine370: np.ndarray,
    mask370: np.ndarray,
    hu371: np.ndarray,
    affine371: np.ndarray,
    mask371: np.ndarray,
    T: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """The CT of one leg's bone in both series (the rest at -1000 HU) on one grid of the 370 frame (its axes and
    spacing): 370 as it is, 371 moved by `T` and resampled. Returns the volume and its affine."""
    box370 = ndimage.find_objects(mask370.astype(np.uint8))[0]
    box371 = ndimage.find_objects(mask371.astype(np.uint8))[0]
    world = np.vstack([_apply(_corners(box370), affine370), _apply(_corners(box371), T @ affine371)])
    ijk = _apply(world, np.linalg.inv(affine370))  # the 370 grid's index space, extended
    lo, hi = np.floor(ijk.min(0)).astype(int) - 2, np.ceil(ijk.max(0)).astype(int) + 3
    shift = np.eye(4)
    shift[:3, 3] = lo
    affine = affine370 @ shift
    out = np.full(hi - lo, -1000, np.int16)
    src = tuple(slice(b.start, b.stop) for b in box370)
    dst = tuple(slice(b.start - l, b.stop - l) for b, l in zip(box370, lo))
    out[dst] = np.where(mask370[src], np.asarray(hu370[src]), np.int16(-1000))
    crop = np.where(mask371[box371], np.asarray(hu371[box371]), np.int16(-1000)).astype(np.float32)
    at = np.eye(4)
    at[:3, 3] = [b.start for b in box371]
    M = np.linalg.inv(affine371 @ at) @ np.linalg.inv(T) @ affine
    moved = ndimage.affine_transform(crop, M[:3, :3], M[:3, 3], output_shape=out.shape, order=1, cval=-1000.0)
    return np.maximum(out, np.rint(moved).astype(np.int16)), affine


def _colour(kind: str, passed: bool) -> tuple[float, float, float]:
    """QC colours: leg bones ivory, tarsals blue, metatarsals green, phalanges and sesamoids yellow; failed magenta."""
    if not passed:
        return (1.0, 0.2, 1.0)
    return {
        "leg": (0.93, 0.89, 0.78),
        "tarsal": (0.55, 0.75, 1.0),
        "metatarsal": (0.4, 0.9, 0.4),
        "toe": (1.0, 0.9, 0.3),
    }[kind]


def _kind(name: str) -> str:
    name = name.lower()
    if "metatarsal" in name:
        return "metatarsal"
    if "phalanx" in name or "sesamoid" in name:
        return "toe"
    return "tarsal"


# --- the run ---------------------------------------------------------------------------------------------------------


def run(ct370_path: Path, seg370_path: Path, ct371_path: Path, bp3d_dir: Path, hubmap_dir: Path, out_dir: Path) -> dict:
    """Her legs and feet.

    1. The stitch (`stitch_371`): her femurs in series 370 (their TotalSegmentator labels), her legs' bone in 371
       (`leg_bone_mask`), bridged by HuBMAP's femurs as Task 3 placed them (`hubmap_dir`).
    2. Each of HuBMAP's leg bones (femur, patella, tibia, fibula, as Task 3 placed them) refitted rigidly on its own
       onto her bone in the stitched CT (`refit_bone`: her femur in 370 and her leg's bone in 371, moved), from where
       Task 3 put it. Gates: own-fit RMS at most LEG_GATES_MM.
    3. The scale: her tibias' length over his (`limbs._length`, the extent along the long axis of surface samples:
       hers of her CT bone surface that is the fitted tibia's, `owned_points`; his of the BodyParts3D tibia), over the
       tibias that pass.
    4. Each foot: the male foot (27 parts, 28 meshes) as one rigid copy at that scale, placed by its talus and
       calcaneus on her rear foot (`fit_foot`, from `foot_starts`; gate p95 at most 5 mm, before seating), then
       seated at the ankle on her fitted tibia and fibula (`joints.seat_joint`, to the male's talus-tibia and
       talus-fibula gaps times the scale; gate: each within 2 mm of its target, no foot point more than 1 mm inside
       the tibia or fibula).
    5. What ships (`side_verdicts`): each leg bone that passes, if its leg's stitch does; a foot if its tibia and
       fibula ship and it passes its own gates.

    Writes legs.json, front and side pictures of each leg over the stitched CT of its bone (`legs-<side>-<view>.png`)
    and one `<source_key>.ply` (RAS mm, 370 frame) per bone that ships; a foot part of two male meshes (the
    sesamoids) is one PLY of both. PLYs of an earlier run are removed first. Raises LegError, after writing the
    rest, if anything fails.
    """
    import nibabel as nib
    from totalsegmentator.map_to_binary import class_map

    from female import qc
    from female.warp import load_bp3d

    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.ply"):  # nothing of an earlier run is left to pass for this one's
        old.unlink()
    ct370, seg, ct371 = nib.load(ct370_path), nib.load(seg370_path), nib.load(ct371_path)
    if ct370.shape != seg.shape or not np.allclose(ct370.affine, seg.affine):
        raise LegError("series 370 and its labels must share one grid")
    a370, a371 = ct370.affine, ct371.affine
    labels = np.asarray(seg.dataobj)
    hu371 = np.asarray(ct371.dataobj)
    ids = {n: i for i, n in class_map["total"].items()}
    boxes = ndimage.find_objects(labels)
    femur370 = {}
    for side in SIDES:
        i = ids[f"femur_{side}"]
        if i > len(boxes) or boxes[i - 1] is None:
            raise LegError(f"no femur_{side} label in series 370")
        mask = np.zeros(labels.shape, bool)
        mask[boxes[i - 1]] = _largest(labels, i, boxes[i - 1])
        femur370[side] = mask
    leg371 = {side: leg_bone_mask(hu371, a371, side) for side in SIDES}
    placed = {f"{b}_{c}": trimesh.load(hubmap_dir / f"{b}_{c}.ply", process=False) for b in LEG_BONES for c in "LR"}

    T, stitch = stitch_371(femur370, a370, leg371, a371, {s: placed[f"femur_{c}"] for s, c in SIDES.items()})
    print(
        f"stitch ({stitch['mode']}): "
        + "; ".join(f"{s} junction RMS {v['junction']['rms_mm']} mm, femur {v['bridge_rms_mm']} mm" for s, v in
                    stitch["sides"].items())
        + f" (gate {STITCH_GATE_MM})"
    )
    report: dict = {
        "shipped": "HuBMAP's femur, patella, tibia and fibula refitted on her stitched CT; each foot one rigid copy of "
        "the male foot (27 parts), scaled by her tibia over his, placed by its talus and calcaneus and seated at the "
        "ankle",
        "denver": "not used (the files were not available): a follow-up",
        "stitch": stitch,
        "bones": {},
        "sides": {},
    }

    # her leg bones, refitted on the stitched CT
    leg = leg_parts()
    ct_points, fitted, bone_reports = {}, {}, {}
    for n, (side, c) in enumerate(SIDES.items()):
        p370 = _surface_points(femur370[side], a370, CT_DENSITY, seed=20 + n)
        p371 = _apply(_surface_points(leg371[side], a371, CT_DENSITY, seed=22 + n), T[side])
        ct_points[side] = (p370, p371)
        for b in LEG_BONES:
            key = f"{b}_{c}"
            fitted[key], bone_reports[key] = refit_bone(placed[key], np.vstack([p370, p371]), LEG_GATES_MM[b])
            print(f"{side} {b}: own-fit RMS {bone_reports[key]['rms_mm']} mm (gate {LEG_GATES_MM[b]})")

    # the scale: her tibias over his
    feet = foot_parts()
    male_ids = {k: p["male_ids"] for k, p in leg.items()}
    files = load_bp3d(sorted({i for p in feet.values() for i in p["ids"]} | {i for v in male_ids.values() for i in v}),
                      bp3d_dir)
    his = {k: trimesh.util.concatenate([files[i] for i in v]) for k, v in male_ids.items()}
    hers_mm, his_mm = {}, {}
    for side, c in SIDES.items():
        mine = {b: fitted[f"{b}_{c}"] for b in LEG_BONES}
        hers_mm[side] = _length(owned_points(ct_points[side][1], mine, "tibia"))
        his_mm[side] = _length(_dense(his[f"tibia_{c}"], SURFACE_DENSITY, seed=6))
    good = [s for s, c in SIDES.items() if bone_reports[f"tibia_{c}"]["passed"]] or list(SIDES)
    scale = float(np.mean([hers_mm[s] for s in good]) / np.mean([his_mm[s] for s in good]))
    report["scale"] = {
        "value": round(scale, 4),
        "measure": "her tibia's length over the male tibia's: the extent along the long axis of surface samples (hers "
        "of her CT bone surface within 3 mm of the fitted tibia and nearer it than to the other leg bones; his of the "
        "BodyParts3D tibia), averaged over the sides whose tibia passes",
        "her_mm": {s: round(v, 1) for s, v in hers_mm.items()},
        "his_mm": {s: round(v, 1) for s, v in his_mm.items()},
        "hubmap_tibia_mm": {s: round(_length(_dense(fitted[f"tibia_{c}"], SURFACE_DENSITY, seed=6)), 1)
                            for s, c in SIDES.items()},
        "sides_used": good,
    }
    print(f"foot scale {scale:.4f} (her tibia {report['scale']['her_mm']} mm, his {report['scale']['his_mm']} mm)")

    # each foot: one rigid copy of the male foot, placed by its talus and calcaneus, seated at the ankle
    shipped: dict[str, trimesh.Trimesh] = dict(fitted)
    hu370 = np.asarray(ct370.dataobj)
    for side, c in SIDES.items():
        mine = {k: p for k, p in feet.items() if p["side"] == side}
        template = {k: trimesh.util.concatenate([files[i] for i in p["ids"]]) for k, p in mine.items()}
        talus, calcaneus = foot_role(mine, "talus"), foot_role(mine, "calcaneus")
        tibia, fibula = fitted[f"tibia_{c}"], fitted[f"fibula_{c}"]
        male_leg = trimesh.util.concatenate([his[f"tibia_{c}"], his[f"fibula_{c}"]])
        starts = foot_starts(male_leg, template[talus], trimesh.util.concatenate([tibia, fibula]), scale)
        mask, affine = rear_foot_mask(leg371[side], T[side] @ a371, tibia, fibula)
        placed_foot, pair = fit_foot(template, talus, calcaneus, mask, affine, starts, scale)
        targets = joint_targets({"tibia": (template[talus], his[f"tibia_{c}"]),
                                 "fibula": (template[talus], his[f"fibula_{c}"])}, scale)
        seated, seat = seat_joint(placed_foot, {"tibia": (talus, tibia), "fibula": (talus, fibula)}, targets,
                                  guard=list(template))
        verdict = side_verdicts(
            stitch["sides"][side]["passed"],
            {b: bone_reports[f"{b}_{c}"]["passed"] for b in LEG_BONES},
            {"pair": pair["passed"], "ankle": seat["passed"]},
        )
        report["sides"][side] = {
            "verdicts": verdict,
            "foot": {
                "placed": "the male foot, scaled, placed by its talus and calcaneus on her rear foot (the pair gate, "
                "before seating), then seated at the ankle on her fitted tibia and fibula (the ankle gate)",
                "mask_voxels": int(mask.sum()),
                **{k: v for k, v in pair.items() if k != "transform"},
                "transform": pair["transform"],
                "ankle_targets_mm": {"from": "the male BodyParts3D talus, tibia and fibula, times the scale", **targets},
                "ankle_seat": seat,
            },
        }
        gaps = ", ".join(f"{k} {seat['before'][k]['gap_mm']:.2f} -> {seat['after'][k]['gap_mm']:.2f}" for k in targets)
        print(
            f"{side} foot: talus and calcaneus p95 {pair['p95_mm']} mm (gate 5.0); seated by {seat['moved_mm']} mm: "
            f"gaps {gaps} mm (targets {targets['tibia']}, {targets['fibula']}); depth "
            f"{seat['gate'].get('group_depth_mm')} mm -> foot {'ships' if verdict['foot'] else 'FAILS'}"
        )
        for b in LEG_BONES:
            key = f"{b}_{c}"
            p = leg[key]
            report["bones"][key] = {
                "side": side, "name": p["name"], "part_id": p["part_id"], **bone_reports[key],
                "mesh": "HuBMAP VH_F v1.10, refitted", "passed": verdict[b],
            }
        for k, p in mine.items():
            shipped[k] = seated[k]
            report["bones"][k] = {
                "side": side, "name": p["name"], "part_id": p["part_id"],
                "mesh": f"male {' + '.join(p['ids'])}, scaled", "passed": verdict["foot"],
            }

        # QC: the leg over the stitched CT of its bone
        vol, vaff = stitched_ct(hu370, a370, femur370[side], hu371, a371, leg371[side], T[side])
        keys = [f"{b}_{c}" for b in LEG_BONES] + list(mine)
        kinds = {k: ("leg" if k in fitted else _kind(feet[k]["name"])) for k in keys}
        corners = _apply(np.array([[0, 0, 0], np.array(vol.shape) - 1], float), vaff)
        every = np.vstack([shipped[k].vertices for k in keys])
        bounds = np.array([np.minimum(corners.min(0), every.min(0)), np.maximum(corners.max(0), every.max(0))])
        drawn = [(shipped[k], _colour(kinds[k], report["bones"][k]["passed"])) for k in keys]
        alone = [(shipped[k], _colour(kinds[k], True)) for k in keys]
        titles = ("stitched CT, this leg's bone", "shipped bones over it (magenta: fails)", "shipped bones")
        for v in ("front", "side"):
            qc.compare(vol, vaff, v, bounds, drawn, alone, out_dir / f"legs-{side}-{v}.png", titles=titles,
                       window=QC_WINDOW_HU)
        del vol

    report["failed"] = [k for k, b in report["bones"].items() if not b["passed"]]
    write_outputs(out_dir, shipped, report)
    print(f"{len(report['bones']) - len(report['failed'])} of {len(report['bones'])} bones -> {out_dir}")
    if report["failed"]:
        raise LegError(f"{len(report['failed'])} bones fail their gates: no PLYs for them ({report['failed']})")
    return report
