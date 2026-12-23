"""Joint seating: a placed group of template bones moved, as one, until its gaps to fixed bones are the template's.

A rigid template group (a forearm and hand, a foot) is placed on her CT by some of its bones. Where her bone merges
at the joint, nothing in that fit says how far into the joint the group sits. The template itself does: the gaps its
own bones keep there (`joint_targets`). `seat_joint` translates the whole group until its gaps (`joint_gaps`) match
those, and `joint_gate` judges the result. The elbow (`female.limbs`: radius and ulna to the humerus, and again after
the re-pose, `female.repose`) and the ankle (`female.legs`: talus to tibia and fibula) use it. `seat_turn` seats by a
small rotation about a fixed point instead (a rib about its junction with its cartilage, `female.thorax`).
`seat_clear` moves a group off a bone it must not enter while its junctions stay within bounds, by a translation or a
turn about a pivot (the scapula off the ribs, about the acromioclavicular joint, then the shoulder girdle with its
clavicle kept at the sternum, `female.repose`).
"""

from __future__ import annotations

from collections.abc import Callable, Collection, Mapping, Sequence

import numpy as np
import trimesh
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.warp import SURFACE_DENSITY, _dense

SEAT_MAX_MM = 15.0  # seating moves the group at most this far
SEAT_STEPS_MM = ((2.0, 16.0), (0.5, 2.0), (0.125, 0.5), (0.03125, 0.125))  # search grids: (step, half width)
SEAT_DENSITY = 1.0  # surface samples per mm^2 while searching
SEAT_PULL = 1e-3  # 1/mm^2: among seats that meet the gaps alike, the shortest move wins
TURN_MAX_DEG = 3.0  # a turning seat (`seat_turn`) turns the group at most this far
TURN_STEPS_DEG = ((0.5, 3.0), (0.125, 0.5), (0.03125, 0.125))  # its search grids: (step, half width), degrees
TURN_PULL = 1e-2  # 1/deg^2: among turns that meet the gaps alike, the smallest wins
BACK_POINTS = 2000  # a two-way seat searches with the fixed bone's this many points nearest the moving one (the
# gaps it reports and gates are then measured in full)
CONTACT_BAND_MM = 3.0  # `contact_centre`: each bone's surface within this of its nearest approach to the other
GAP_TOL_MM = 2.0  # the joint gate: each gap within this of its target
DEPTH_MM = 1.0  # and no point of the group more than this inside a fixed bone
CLEAR_MAX_MM = 10.0  # clearing a group off a bone (`seat_clear`) moves it at most this far
CLEAR_MARGIN_MM = 0.2  # and aims this far inside each bound: its search samples the surfaces more sparsely than the
# gaps it reports are measured, and a sparse sample misreads a depth by up to about 0.1 mm
CLEAR_TURN_MAX_DEG = 10.0  # clearing by a turn about a pivot turns the group at most this far (a scapula about its
# acromioclavicular joint: about a third of that joint's range, and 5 mm at the scapula's centre)
CLEAR_TURN_STEPS_DEG = ((2.0, 10.0), (0.5, 2.0), (0.125, 0.5), (0.03125, 0.125))  # its search grids: (step, half width)
CLEAR_TURN_PULL = (
    1e-4  # 1/deg^2: among clearing turns alike, the least wins; weak beside a miss (seat_turn's TURN_PULL,
)
# made for a rib's 3 degrees, would stop a 7-degree turn some 0.25 mm short of its aim)
FIRM_WEIGHT = 100.0  # a firm bound's miss (a junction kept while clearing) weighs this much more than another's: where
# not every bound can hold, the firm ones do
END_MM = 15.0  # a long bone's end (`bone_end`): its surface within this of its extreme along its principal axis
JUNCTION_MIN_MM = 3.0  # a junction's gap limit (`junction_limit`) is never under this
JUNCTION_SLACK_MM = 2.0  # over the male template's own gap there, at her scale
INSIDE_COS = 0.5  # a point is inside if its offset from the nearest surface sample is within 60 deg of inwards
TIE_SHARE = 0.05  # samples at most this share of a point's distance farther than the nearest are as near: each must
TIE_MM = 0.5  # see the point inside for it to be (the share at most this, of the nearest TIE_K samples)
TIE_K = 16

# A pair: (moving bone, fixed bone). The moving bone is one of the group's; the fixed one is not moved by the seat.
Pair = tuple[trimesh.Trimesh, trimesh.Trimesh]


FEW_POINTS = 60  # of a pair's points, the deepest and as many of the rest, for a search's first look
WORKERS = 6  # threads for the nearest-point searches, nearly all of the export's time: the answers are the same


class SignedDistance:
    """Signed distance (mm) to a closed mesh with outward faces: the distance to the nearest of dense samples on its
    surface, negative where the point lies behind that sample's face (inside the mesh). The sign is the face's normal
    at the nearest surface point, so it holds in hollows (the elbow's fossae) as well as on bulges. A point counts as
    behind the face only if its offset from the sample points against the normal by over INSIDE_COS: just past a rim
    (below a tibia's plafond, beside its edge) the nearest sample lies on the side wall, and the offset runs along
    that wall's face, not through it. And it is inside only if every sample about as near as the nearest (of the
    TIE_K nearest, those within TIE_SHARE of its distance, at most TIE_MM, beyond it) sees it so: where a blade thins to
    nothing (a scapula's), samples of its two faces lie at the same distance from a point beside it, and the nearest
    may be one facing away from it."""

    def __init__(self, mesh: trimesh.Trimesh, density: float = SURFACE_DENSITY):
        count = int(np.clip(mesh.area * density, 20000, 4_000_000))
        points, faces = trimesh.sample.sample_surface(mesh, count, seed=9)
        self.points, self.normals = np.asarray(points), mesh.face_normals[faces]
        self.tree = cKDTree(self.points)

    def __call__(self, points: np.ndarray) -> np.ndarray:
        d, i = self.tree.query(points, workers=WORKERS)
        inside = ((points - self.points[i]) * self.normals[i]).sum(1) < -INSIDE_COS * d
        if inside.any():
            p = points[inside]
            dk, ik = self.tree.query(p, k=min(TIE_K, len(self.points)), workers=WORKERS)
            behind = ((p[:, None, :] - self.points[ik]) * self.normals[ik]).sum(-1) < -INSIDE_COS * dk
            tie = d[inside, None] + np.minimum(TIE_SHARE * d[inside, None], TIE_MM)
            inside[inside] = (behind | (dk > tie)).all(1)
        return np.where(inside, -d, d)


def _points(mesh: trimesh.Trimesh, density: float = SURFACE_DENSITY) -> np.ndarray:
    """A bone's vertices and dense surface samples: where it comes nearest another bone."""
    return np.vstack([mesh.vertices, _dense(mesh, density, seed=10)])


def _distances(fixed: Collection[trimesh.Trimesh], density: float = SURFACE_DENSITY) -> dict[int, SignedDistance]:
    """One SignedDistance per distinct fixed mesh (by identity)."""
    return {id(m): SignedDistance(m, density) for m in fixed}


def joint_gaps(pairs: Mapping[str, Pair], both: bool = False) -> dict[str, dict]:
    """Per pair (name -> (moving bone, fixed bone)): the gap (mm), the least signed distance of the moving bone's
    vertices and dense surface points to the fixed bone (`SignedDistance`; negative where it reaches inside), and how
    deep it reaches inside (0 if not).

    With `both`, each way: the moving bone's points to the fixed bone (`forward_gap_mm`) and the fixed bone's to the
    moving one (`reverse_gap_mm`); the gap is the lesser and the depth the larger. One way is blind where a bone is a
    hollow shell (HuBMAP's hip bone is a closed cortical shell about 1.2 mm thick): points that pass its wall are in
    its hollow, outside it; its wall, though, lies inside the other bone."""
    sd = _distances([f for _, f in pairs.values()])
    back = _distances([m for m, _ in pairs.values()]) if both else {}
    out = {}
    for name, (moving, fixed) in pairs.items():
        gap = float(sd[id(fixed)](_points(moving)).min())
        out[name] = {"gap_mm": round(gap, 3), "depth_mm": round(max(0.0, -gap), 3)}
        if both:
            reverse = float(back[id(moving)](_points(fixed)).min())
            out[name] = {
                "gap_mm": round(min(gap, reverse), 3),
                "depth_mm": round(max(0.0, -gap, -reverse), 3),
                "forward_gap_mm": round(gap, 3),
                "reverse_gap_mm": round(reverse, 3),
            }
    return out


def joint_targets(pairs: Mapping[str, Pair], scale: float, both: bool = False) -> dict[str, float]:
    """The gaps (mm) the template keeps at the joint (`joint_gaps` of its own bones, in its own arrangement, `both`
    ways or one), at her `scale`."""
    return {name: round(g["gap_mm"] * scale, 3) for name, g in joint_gaps(pairs, both).items()}


def junction_limit(male_gap: float, scale: float = 1.0) -> float:
    """A junction's gap limit (the export's junction gate): the male template's own gap there (`joint_gaps` of his
    bones) times her `scale` (1 for her own bones), plus JUNCTION_SLACK_MM, and at least JUNCTION_MIN_MM."""
    return max(JUNCTION_MIN_MM, round(male_gap * scale + JUNCTION_SLACK_MM, 3))


def depth_inside(meshes: Collection[trimesh.Trimesh], fixed: Collection[trimesh.Trimesh]) -> float:
    """How deep (mm, 0 if not at all) any vertex or dense surface point of `meshes` reaches inside any `fixed` mesh
    (`SignedDistance`)."""
    if not meshes:
        return 0.0
    points = np.vstack([_points(m) for m in meshes])
    deepest = max((-float(sd(points).min()) for sd in _distances(fixed).values()), default=0.0)
    return round(max(0.0, deepest), 3)


def joint_gate(gaps: Mapping[str, dict], targets: Mapping[str, float], depth_mm: float | None = None) -> dict:
    """The joint gate: each gap within GAP_TOL_MM of its target, and no moving bone (nor, given `depth_mm`, any other
    bone of the group: `depth_inside`) reaching more than DEPTH_MM inside a fixed bone."""
    off = {k: round(abs(gaps[k]["gap_mm"] - targets[k]), 3) for k in targets}
    deepest = max([gaps[k]["depth_mm"] for k in targets] + ([] if depth_mm is None else [depth_mm]))
    passed = all(v <= GAP_TOL_MM for v in off.values()) and deepest <= DEPTH_MM
    out = {
        "targets_mm": dict(targets),
        "gaps": {k: dict(gaps[k]) for k in targets},
        "off_target_mm": off,
        "tolerance_mm": GAP_TOL_MM,
        "max_depth_mm": DEPTH_MM,
        "passed": bool(passed),
    }
    if depth_mm is not None:
        out["group_depth_mm"] = depth_mm
    return out


def _least(grid: np.ndarray, cost: Callable[[np.ndarray], float], floor: Callable[[np.ndarray], float]) -> np.ndarray:
    """The first of `grid` with the least `cost`, as `min(grid, key=cost)` finds it, without working out the cost of
    those whose `floor` (never over the cost, and quick) is already over the least found."""
    low = np.array([floor(x) for x in grid])
    top, best = np.inf, 0
    for i in np.argsort(low, kind="stable"):
        if low[i] > top:
            break
        c = cost(grid[i])
        if c < top or (c == top and i < best):
            top, best = c, i
    return grid[best]


def _seat_search(
    group: Mapping[str, trimesh.Trimesh],
    pairs: Mapping[str, tuple[str, trimesh.Trimesh]],
    targets: Mapping[str, float],
    guard: Collection[str],
    move: Callable[[np.ndarray, np.ndarray], np.ndarray],
    steps: Sequence[tuple[float, float]],
    limit: float,
    pull: float,
    reach: Callable[[np.ndarray], float],
    both: bool | Collection[str] = False,
    bounds: Mapping[str, tuple[float, float]] | None = None,
    weights: Mapping[str, float] | None = None,
) -> tuple[dict[str, trimesh.Trimesh], np.ndarray, dict]:
    """The search the seats share: the motion `x` (a 3-vector, `move(points, x)` moves points by it, `move(points,
    -x)` undoes it, |x| at most `limit`) that brings each pair's gap (`joint_gaps`: two ways for every pair if `both`
    is True, or for the pairs it names; else one) to its target, and each pair of `bounds` (name -> (lo, hi)) within
    its range, searched on the grids `steps` (step, half width), each about the last best, the cost the squared misses
    (of a target, or out of a range, times its `weights` entry, 1 by default) plus `pull` |x|^2.

    A target is met by the lesser gap of a two-way pair (as `joint_gaps` reports it). A range holds both ways: its lo
    (a depth bound, when negative) under the lesser gap, its hi (a gap limit) over the larger, so that a junction gate
    that limits the gap one way, either way, and the depth both ways, passes what the search passes. `reach(points)`
    bounds how far a motion can move those points. Returns the seated group, the motion, and the gaps before and
    after and, given targets, the gate (`joint_gate`)."""
    two = set(pairs) if both is True else set(both or ())
    bounds, weights = bounds or {}, weights or {}
    sd = _distances([f for _, f in pairs.values()], SEAT_DENSITY)
    pts, few, back = {}, {}, {}
    for name, (key, fixed) in pairs.items():
        p = _points(group[key], SEAT_DENSITY)
        s = sd[id(fixed)](p)
        near = s <= s.min() + 2 * reach(p)  # sd is 1-Lipschitz: no other point can be nearest after a seat
        if name not in targets and name in bounds and np.isinf(bounds[name][1]):
            near &= s <= bounds[name][0] + reach(p)  # a depth bound alone: only points a motion can take past it
        pts[name] = p[near]
        order = np.argsort(s[near])  # the deepest, and some of the rest
        few[name] = p[near][np.r_[order[:FEW_POINTS], order[FEW_POINTS :: max(len(order) // FEW_POINTS, 1)]]]
        if name in two:  # the fixed bone's points nearest the moving one, and the moving one's signed distance
            mine = SignedDistance(group[key], SEAT_DENSITY)
            q = _points(fixed, SEAT_DENSITY)
            r = mine(q)
            near = np.flatnonzero(r <= r.min() + 2 * reach(_points(group[key], SEAT_DENSITY)))
            back[name] = (mine, q[near[np.argsort(r[near])[:BACK_POINTS]]])

    def ways(k: str, x: np.ndarray) -> tuple[float, float]:
        """The pair's gap the forward way and (two-way pairs; else inf) the reverse way; inf where no point can reach
        the other bone."""
        p = pts[k]
        forward = float(sd[id(pairs[k][1])](move(p, x)).min()) if len(p) else np.inf
        reverse = np.inf
        if k in back:  # the moving bone moved by x is the fixed points moved back by x
            mine, q = back[k]
            reverse = float(mine(move(q, -x)).min()) if len(q) else np.inf
        return forward, reverse

    def cost(x: np.ndarray) -> float:
        miss = sum((min(ways(k, x)) - targets[k]) ** 2 for k in targets)
        for k, (lo, hi) in bounds.items():
            forward, reverse = ways(k, x)
            deep, wide = min(forward, reverse), forward if k not in back else max(forward, reverse)
            out = (lo - deep) ** 2 if deep < lo else 0.0
            out += (wide - hi) ** 2 if wide > hi else 0.0  # inf > inf is false: a depth bound alone, no point near
            miss += weights.get(k, 1.0) * out
        return miss + pull * float(x @ x)

    def floor(x: np.ndarray) -> float:
        """At most `cost(x)`: how deep a few of the points go is at most how deep they all do."""
        miss = 0.0
        for k, (lo, _) in bounds.items():
            deep = float(sd[id(pairs[k][1])](move(few[k], x)).min()) if len(few[k]) else np.inf
            miss += weights.get(k, 1.0) * (lo - deep) ** 2 if deep < lo else 0.0
        return (miss + pull * float(x @ x)) * (1 - 1e-12)  # (rounding)

    def gaps(meshes: Mapping[str, trimesh.Trimesh]) -> dict[str, dict]:
        one = joint_gaps({k: (meshes[key], f) for k, (key, f) in pairs.items() if k not in two})
        out = one | joint_gaps({k: (meshes[key], f) for k, (key, f) in pairs.items() if k in two}, both=True)
        return {k: out[k] for k in pairs}

    best = np.zeros(3)
    for step, half in steps:
        axis = np.arange(-half, half + step / 2, step)
        grid = best + np.stack(np.meshgrid(axis, axis, axis, indexing="ij"), -1).reshape(-1, 3)
        grid = grid[np.linalg.norm(grid, axis=1) <= limit]
        best = _least(grid, cost, floor)
    seated = {k: trimesh.Trimesh(move(m.vertices, best), m.faces.copy(), process=False) for k, m in group.items()}
    out = {"before": gaps(group), "after": gaps(seated)}
    if targets:
        fixed = list({id(f): f for _, f in pairs.values()}.values())
        depth = depth_inside([seated[k] for k in guard], fixed) if guard else None
        out["gate"] = joint_gate(out["after"], targets, depth)
    return seated, best, out


def seat_joint(
    group: Mapping[str, trimesh.Trimesh],
    pairs: Mapping[str, tuple[str, trimesh.Trimesh]],
    targets: Mapping[str, float],
    guard: Collection[str] = (),
    both: bool = False,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Seat a placed group at its joint: the translation of the whole group, at most SEAT_MAX_MM, that brings each
    pair's gap (`pairs`: name -> (the group's moving bone, a fixed bone); `joint_gaps`, `both` ways or one) to its
    `targets` entry (`joint_targets`). Searched on grids of SEAT_STEPS_MM, each about the last best, with surfaces
    sampled at SEAT_DENSITY, the cost the squared misses plus a small pull to the shortest move; the gaps reported and
    gated are then measured in full. `guard` names more of the group's bones that must not reach inside a fixed bone
    either (`depth_inside`, in the gate). Returns the seated group and a report: the translation, the gaps before and
    after, and the gate (`joint_gate`) after."""
    seated, t, out = _seat_search(
        group,
        pairs,
        targets,
        guard,
        lambda p, t: p + t,
        SEAT_STEPS_MM,
        SEAT_MAX_MM,
        SEAT_PULL,
        lambda p: SEAT_MAX_MM,
        both,
    )
    report = {
        "translation_mm": np.round(t, 3).tolist(),
        "moved_mm": round(float(np.linalg.norm(t)), 3),
        "limit_mm": SEAT_MAX_MM,
        **out,
        "passed": out["gate"]["passed"],
    }
    return seated, report


def _turning(
    pivot: np.ndarray, max_deg: float
) -> tuple[Callable[[np.ndarray, np.ndarray], np.ndarray], Callable[[np.ndarray], float]]:
    """A turn about `pivot` as a seat's motion: `move(points, x)` turns points by the rotation vector `x` (degrees)
    about it, and `reach(points)` bounds how far a turn of at most `max_deg` moves them."""

    def move(p: np.ndarray, x: np.ndarray) -> np.ndarray:
        return pivot + (p - pivot) @ Rotation.from_rotvec(np.deg2rad(x)).as_matrix().T

    def reach(p: np.ndarray) -> float:
        return float(np.linalg.norm(p - pivot, axis=1).max()) * np.deg2rad(max_deg)

    return move, reach


def seat_turn(
    group: Mapping[str, trimesh.Trimesh],
    pairs: Mapping[str, tuple[str, trimesh.Trimesh]],
    targets: Mapping[str, float],
    pivot: np.ndarray,
    max_deg: float = TURN_MAX_DEG,
    guard: Collection[str] = (),
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Seat a placed group by turning it about a fixed `pivot` (a rib about its junction with its cartilage): the
    rotation, at most `max_deg`, that brings each pair's gap to its target, searched as `seat_joint` searches its
    translation (TURN_STEPS_DEG, a small pull to the smallest turn). Returns the seated group and a report: the
    rotation (vector, degrees), the gaps before and after, and the gate (`joint_gate`) after."""
    pivot = np.asarray(pivot, float)
    move, reach = _turning(pivot, max_deg)
    seated, x, out = _seat_search(group, pairs, targets, guard, move, TURN_STEPS_DEG, max_deg, TURN_PULL, reach)
    report = {
        "pivot_mm": np.round(pivot, 3).tolist(),
        "rotation_deg": np.round(x, 4).tolist(),
        "turned_deg": round(float(np.linalg.norm(x)), 4),
        "limit_deg": max_deg,
        **out,
        "passed": out["gate"]["passed"],
    }
    return seated, report


def seat_clear(
    group: Mapping[str, trimesh.Trimesh],
    pairs: Mapping[str, tuple[str, trimesh.Trimesh]],
    bounds: Mapping[str, tuple[float, float]],
    both: Collection[str] = (),
    limit: float | None = None,
    pivot: np.ndarray | None = None,
    firm: Collection[str] = (),
    targets: Mapping[str, float] | None = None,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Move a placed group off bones it must not enter, keeping its junctions: the least motion of the whole group
    that brings each pair's gap (`pairs`: name -> (the group's bone, a fixed bone); `joint_gaps`, two ways for the
    pairs `both` names, else one) within its `bounds` entry (lo, hi: lo, negative, a depth limit under the lesser gap;
    hi a gap limit over the larger, `_seat_search`), and, given `targets`, each of those pairs' gap to its target (a
    seat: the scapula toward the clavicle). The motion is a translation of at most
    `limit` (default CLEAR_MAX_MM), searched as `seat_joint` searches (SEAT_STEPS_MM); or, given a `pivot`, a turn
    about it of at most `limit` degrees (default CLEAR_TURN_MAX_DEG), searched as `seat_turn` searches
    (CLEAR_TURN_STEPS_DEG). A gap out of its range costs as a missed target does (FIRM_WEIGHT times as much for the
    pairs `firm` names: the junctions to keep, which hold where not every bound can), with a small pull to the least
    motion; the search aims CLEAR_MARGIN_MM inside each bound, and the gaps reported are then measured in full.
    Returns the moved group and a report: the translation (or the pivot and rotation), the bounds and aims, the gaps
    before and after, whether each is within its bounds after, and whether all are (`passed`)."""
    aims = {k: (lo + CLEAR_MARGIN_MM, hi - CLEAR_MARGIN_MM) for k, (lo, hi) in bounds.items()}
    targets = dict(targets or {})
    if pivot is None:
        limit = CLEAR_MAX_MM if limit is None else limit
        move, reach, steps, pull = (lambda p, t: p + t), (lambda p: limit), SEAT_STEPS_MM, SEAT_PULL
    else:
        limit = CLEAR_TURN_MAX_DEG if limit is None else limit
        pivot = np.asarray(pivot, float)
        (move, reach), steps, pull = _turning(pivot, limit), CLEAR_TURN_STEPS_DEG, CLEAR_TURN_PULL
    weights = {k: FIRM_WEIGHT for k in firm}
    seated, x, out = _seat_search(group, pairs, targets, (), move, steps, limit, pull, reach, both, aims, weights)
    after = out["after"]
    out.pop("gate", None)  # a target here is an aim, not a joint gate: the report gives the gaps and the bounds
    wide = {
        k: max(g.get("forward_gap_mm", g["gap_mm"]), g.get("reverse_gap_mm", g["gap_mm"])) for k, g in after.items()
    }
    within = {k: bool(lo <= after[k]["gap_mm"] and wide[k] <= hi) for k, (lo, hi) in bounds.items()}

    def ends(lo: float, hi: float) -> list[float | None]:  # an open end as None (JSON has no infinity)
        return [None if np.isinf(e) else round(float(e), 3) for e in (lo, hi)]

    if pivot is None:
        motion = {"translation_mm": np.round(x, 3).tolist(), "moved_mm": round(float(np.linalg.norm(x)), 3)}
        motion["limit_mm"] = limit
    else:
        motion = {"pivot_mm": np.round(pivot, 3).tolist(), "rotation_deg": np.round(x, 4).tolist()}
        motion |= {"turned_deg": round(float(np.linalg.norm(x)), 4), "limit_deg": limit}
    report = {
        **motion,
        "bounds_mm": {k: ends(*b) for k, b in bounds.items()},
        "aims_mm": {k: ends(*b) for k, b in aims.items()},
        "targets_mm": targets,
        **out,
        "within": within,
        "passed": all(within.values()),
    }
    return seated, report


def bone_end(mesh: trimesh.Trimesh, near: trimesh.Trimesh, length: float = END_MM) -> trimesh.Trimesh:
    """A long bone's end nearer another bone: the faces of `mesh` whose corners all lie within `length` of the extreme
    of its vertices along their principal axis, at whichever extreme lies nearer `near` (by their nearest vertices).
    The clavicle's acromial end is its lateral END_MM: the end nearer the scapula, whose other near approach, at the
    coracoid, lies some 35 mm medial of it. An open patch of the surface, its faces still facing out."""
    v = np.asarray(mesh.vertices, float)
    t = v @ np.linalg.svd(v - v.mean(0), full_matrices=False)[2][0]
    ends = (t >= t.max() - length, t <= t.min() + length)
    tree = cKDTree(np.asarray(near.vertices, float))
    end = ends[int(np.argmin([tree.query(v[e])[0].min() for e in ends]))]
    out = trimesh.Trimesh(v, np.asarray(mesh.faces)[end[mesh.faces].all(1)], process=False)
    out.remove_unreferenced_vertices()
    return out


def contact_centre(a: trimesh.Trimesh, b: trimesh.Trimesh, band: float = CONTACT_BAND_MM) -> np.ndarray:
    """Where two bones meet: the centroid of the points (vertices and dense surface samples) of each that lie within
    `band` of its nearest approach to the other (`SignedDistance`)."""
    near = []
    for m, other in ((a, b), (b, a)):
        p = _points(m)
        s = SignedDistance(other)(p)
        near.append(p[s <= s.min() + band])
    return np.vstack(near).mean(0)
