"""The stitch: CT series 371 (feet first, mid-thigh to feet) moved into the frame of series 370 (head first, head to
mid-thigh).

The series barely overlap: they meet at mid-thigh, where her femurs are cut. So the femur bridges them: a whole femur
(HuBMAP's, of the same donor) is fitted to her femur in both series at once, and her shaft must run on across the cut.
The gates see three things: the miss across her shaft at the cut, the femur's fit to her bone in 371, and the gap or
overlap the stitch leaves between the series' cut slices (along her shaft, a femur fits as well a few mm up or down;
the two series were scanned one after the other, so they meet: neither a gap nor an overlap of more than a few mm).
"""

from __future__ import annotations

from collections.abc import Mapping

import numpy as np
import trimesh
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.chain import _long_axis, _trimmed
from female.ctbones import surface
from female.frames import _apply, icp, kabsch
from female.limbs import _axes
from female.warp import _dense, _describe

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
STITCH_GATE_MM = 1.5  # the stitch gates: the miss across her femur's shaft at the cut, RMS;
BRIDGE_GATE_MM = 2.0  # the bridging femur to her bone in 371, RMS (as a femur's own fit, R15);
CUT_GAP_MM = 3.0  # and the gap the stitch leaves between 370's last slice and 371's first, at her femur, either way
# (1 mm: the next slice; under 0: the series overlap; they were scanned one after the other, so they meet)
KNEE_MM = 20.0  # a femur's knee: the middle of its lowest this many mm
PER_LEG_SHARE = 0.10  # each leg is stitched on its own if the joint stitch fits a leg this much worse than its own


def _s_range(affine: np.ndarray, shape) -> tuple[float, float]:
    """The S (mm) of a volume's lowest and highest slices."""
    world, coords = _axes(affine, shape)
    s = coords[world.index(2)]
    return float(s.min()), float(s.max())


def _surface_points(mask: np.ndarray, affine: np.ndarray, density: float, seed: int) -> np.ndarray:
    """Dense points (RAS mm) on a mask's surface, less those within EDGE_MM of the volume's first or last slice
    along S (the cut faces where the scan ends)."""
    points = _dense(surface(mask, affine), density, seed=seed)
    lo, hi = _s_range(affine, mask.shape)
    return points[(points[:, 2] > lo + EDGE_MM) & (points[:, 2] < hi - EDGE_MM)]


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
        self.slice370 = _s_range(affine370, femur370.shape)[0]  # 370's last slice (its lowest S)
        self.slice371 = _s_range(affine371, leg371.shape)[1]  # 371's first slice (its highest S, own frame)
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

    def cut_gap(self, T: np.ndarray) -> float:
        """The gap (mm) between 370's last slice and 371's first (moved by `T`) at her femur: where her shaft's axis
        (the middle of 370's surface near the cut, slid along it) crosses 370's last slice, how far that lies above
        371's first slice, along 371's S. 1 mm is the next slice; under 0 the series overlap."""
        axis = _slide(self.low.mean(0)[None], self.slice370, self.u)
        return float(_apply(axis, np.linalg.inv(T))[0, 2] - self.slice371)

    def knee(self, G: np.ndarray) -> np.ndarray:
        """The femur's knee (370 frame, placed by `G`): the middle of its lowest KNEE_MM."""
        b = _apply(self.bridge, G)
        return b[b[:, 2] <= b[:, 2].min() + KNEE_MM].mean(0)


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
    """How well a stitch fits one leg, and its gates: her shaft across the cut (`junction`, both ways, RMS at most
    STITCH_GATE_MM), the femur placed by `G` to her bone in 371 (`bridge_rms_mm`, RMS over all its points below the
    cut, at most BRIDGE_GATE_MM) and the gap between the series at her femur (`cut_gap_mm`, negative where they
    overlap: at most CUT_GAP_MM either way)."""
    _, _, j = leg.junction_pairs(T, 1.0)
    _, _, b = leg.bridge_pairs(T, G, 1.0)
    rms_j, rms_b = float(np.sqrt((j**2).mean())), float(np.sqrt((b**2).mean()))
    gap = leg.cut_gap(T)
    gates = {"junction": rms_j <= STITCH_GATE_MM, "bridge": rms_b <= BRIDGE_GATE_MM, "cut_gap": abs(gap) <= CUT_GAP_MM}
    return {
        "junction": {"rms_mm": round(rms_j, 3), "p95_mm": round(float(np.percentile(j, 95)), 3), "points": len(j)},
        "bridge_rms_mm": round(rms_b, 3),
        "cut_gap_mm": round(gap, 2),
        "rms_mm": round(float(np.sqrt((rms_j**2 + rms_b**2) / 2)), 3),
        "gates_mm": {"junction": STITCH_GATE_MM, "bridge": BRIDGE_GATE_MM, "cut_gap": CUT_GAP_MM},
        "gates_passed": {k: bool(v) for k, v in gates.items()},
        "passed": bool(all(gates.values())),
    }


def _difference(leg: _Leg, G: np.ndarray, A: np.ndarray, B: np.ndarray) -> dict:
    """How far two stitches (`A`, `B`: 371 -> 370) place one leg apart: at its knee (the femur's, placed by `G`, as
    `A` puts it) in mm, and their turn in degrees."""
    knee = leg.knee(G)
    moved = _apply(_apply(knee[None], np.linalg.inv(A)), B)[0]
    turn = Rotation.from_matrix(B[:3, :3] @ A[:3, :3].T).magnitude()
    return {"knee_mm": round(float(np.linalg.norm(moved - knee)), 2), "rotation_deg": round(float(np.rad2deg(turn)), 3)}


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
    fixed: Mapping[str, np.ndarray] | None = None,
) -> tuple[dict[str, np.ndarray], dict]:
    """The rigid transform (4x4) moving CT series 371 into the 370 frame, per leg.

    `femur370`: side -> her femur in series 370 (a mask, `affine370`); `leg371`: side -> her leg's bone in 371
    (`legs.leg_bone_mask`, `affine371`); `femurs`: side -> a whole femur in the 370 frame, roughly on hers
    (HuBMAP's). Series 370 holds her femurs' upper part, 371 the rest; they may overlap little or not at all, so the
    femur bridges them:
    - Starts: 371's cut onto 370's (its in-plane offset from the two femurs' middles there), overlapping by 0 to
      OVERLAP_MAX_MM; from each, rigid ICP of the femur's part below the cut onto her bone in 371; the start whose
      fit ends nearest (trimmed RMS) wins.
    - Then STITCH_ROUNDS rounds: each femur refitted onto her femur in both series together; the stitch refitted on
      two terms, weighted alike: the femur's part below the cut on her bone in 371, and her shaft run on across the
      cut (the surfaces of both series within JUNCTION_MM of it, slid along the shaft to one height, must meet).
    - Both legs are stitched together, then each on its own. Her legs keep the joint stitch unless it fits one leg
      clearly worse than that leg's own (its RMS over PER_LEG_SHARE higher): her legs moved between the scans. How far
      the two place each leg apart (at its knee, and in turn) is recorded.
    - The gates, per leg (`_residuals`): the junction, the bridge and the cut gap.
    With `fixed` (side -> 4x4), that stitch is judged as it is: only the femurs are refitted onto it.
    Returns side -> 4x4 (371 -> 370), and a report: the mode ('joint', 'per leg' or 'fixed'), the starts, per leg its
    transform, residuals and gates (and the joint and own fits) and whether it passed."""
    sides = list(femurs)
    legs = {s: _Leg(femur370[s], affine370, leg371[s], affine371, femurs[s], 10 * n) for n, s in enumerate(sides)}
    if fixed is not None:
        report: dict = {"mode": "fixed", "sides": {}}
        for s in sides:
            G = np.eye(4)
            for _ in range(STITCH_ROUNDS):
                G = _refit_femur(legs[s], fixed[s], G)
            report["sides"][s] = _residuals(legs[s], fixed[s], G) | {"transform": np.asarray(fixed[s]).tolist()}
        report["passed"] = all(v["passed"] for v in report["sides"].values())
        return {s: np.asarray(fixed[s]) for s in sides}, report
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
    report = {
        "method": "the femur (HuBMAP's) bridges the cut: fitted to her femur in both series at once, and her shaft run "
        "on across the cut",
        "starts": [{"overlap_mm": float(o), "score_mm": round(sc, 3)} for sc, o, _ in starts],
        "start": {"overlap_mm": float(overlap), "score_mm": round(score, 3)},
        "mode": "per leg" if per_leg else "joint",
        "joint": _describe(T),
        "sides": {},
    }
    for s in sides:
        res = own[s][1] if per_leg else joint[s]
        report["sides"][s] = {
            **res,
            "joint_fit": joint[s],
            "own_fit": own[s][1],
            "joint_worse_by": worse[s],
            "joint_vs_own": _difference(legs[s], G[s], T, own[s][0]),
            "transform": out[s].tolist(),
        }
    report["passed"] = all(v["passed"] for v in report["sides"].values())
    return out, report
