"""Articulated fits: template bones fitted to the bone of a CT mask, each moved rigidly on its own (`fit_chain`).

Generic: the forearms and hands (`female.limbs`, as QC) and the feet use it. A whole template, or a group of its
bones, is placed first; then the bones are fitted one by one, proximal to distal, each starting where its parent
ended up and turned about their joint, keeping the start that fits best. Her bone a fitted bone has claimed is left
to it, so two bones never share one of hers. Each bone is judged both ways against her bone that no bone before it
explains.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence

import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.ctbones import surface
from female.frames import _apply, icp
from female.warp import (
    OUTER_DENSITY,
    SURFACE_DENSITY,
    _dense,
    _describe,
    _sample,
    _stats,
    _union,
    centred_start,
    outer_points,
    similarity_fit,
)

REACH_MM = 15.0  # a bone is fitted to the target points within this distance of it
OWN_MM = 6.0  # a two-way fit (and a size measure) takes the target points nearest the bone, this close to it
OWN_TRIM = 0.97  # it drops only its farthest 3% of pairs: trimming more lets a bone slide off along its own bone
GATE_P95_MM = 2.5  # per bone, p95 both ways: its outer surface to her bone, her outer bone surface to it
MIN_SEEN = 0.5  # a bone is judged only if the scan saw at least this share of its outer surface
BONE_POINTS = 2000  # surface points per bone for its own fits
TARGET_DENSITY = 2.0  # target samples per mm^2
TURNS_DEG = (20, 40, 60, 80)  # each bone also starts turned this far about its joint, both ways, about 4 axes
CLAIM_MM = 2.0  # target points this close to a fitted bone are its own: the next bones fit to the rest
JOINT_FREE_MM = 2.0  # a start whose joint opens or slides farther than this pays the excess in its score
SCALE_ROUNDS = 5  # the template's size is re-measured from the fitted bones at most this often
SCALE_TOL = 0.005
SIZE_PASSES = 3  # each size measure refits the bones this often, as their sizes change which points are theirs
REFITS = 2  # two-way refits of a group's bones after its chain
PLACE_ROUNDS = 4  # a placing from given starts gathers the target near the template this often
PLACE_CANDIDATES = 3  # a later group's best placings fitted through, to keep the one its bones fit best from
CANDIDATE_APART_DEG = 20.0  # placings closer in turn than this count as one
PLACE_SAMPLES = 5000  # template (and, for a fit onto the whole target, target) points for a similarity fit
GROUP_ROLLS_DEG = range(0, 360, 30)  # a later group starts turned about its long axis through its joint, each way
GROUP_TILTS_DEG = (-30, 30)  # and also tilted this far across it, about two axes
BEHIND_MM = 20.0  # a later group's bone lies beyond the joint it hangs from (a hand beyond the wrist), or at most
# this far behind it


class ChainError(RuntimeError):
    """The template cannot be placed on the target."""


# --- the articulated fit -------------------------------------------------------------------------------------------


def _turn(centre: np.ndarray, axis: np.ndarray, deg: float) -> np.ndarray:
    T = np.eye(4)
    T[:3, :3] = Rotation.from_rotvec(np.deg2rad(deg) * axis / np.linalg.norm(axis)).as_matrix()
    T[:3, 3] = centre - T[:3, :3] @ centre
    return T


def _scale_about(centre: np.ndarray, k: float) -> np.ndarray:
    T = np.diag([k, k, k, 1.0])
    T[:3, 3] = (1 - k) * centre
    return T


def _trimmed(d: np.ndarray, keep: float = 0.9) -> float:
    d = np.sort(d)[: max(1, int(keep * len(d)))]
    return float(np.sqrt((d**2).mean()))


def _long_axis(points: np.ndarray) -> np.ndarray:
    return np.linalg.svd(points - points.mean(0), full_matrices=False)[2][0]


def _joint(child: np.ndarray, parent: np.ndarray) -> np.ndarray:
    """The joint between two bones (template frame): the midpoint of their closest pair of surface points."""
    d, i = cKDTree(parent).query(child)
    j = int(np.argmin(d))
    return (child[j] + parent[i[j]]) / 2


def _place(
    src: np.ndarray, tgt: np.ndarray, starts: Sequence[np.ndarray] | None = None, joint=None
) -> list[tuple[np.ndarray, dict]]:
    """The fit of a whole template (`src` points) onto the target, by two-way ICP (a one-way scaled fit shrinks onto a
    part of the target), from several starts, ranked by how close each ends, both ways (trimmed RMS).

    Without `starts`: a similarity (`warp.similarity_fit`, two-way), onto the whole target, from `warp.centred_start`
    turned about the template's long axis by each of 0, 60, ..., 300 degrees. With `starts` (4x4s): rigid, at the starts' size, from
    each, onto the target points within REACH_MM of the template and then within OWN_MM, gathered afresh
    PLACE_ROUNDS times (the target may hold more than this template: a scaled fit would stretch over it). With
    `joint` (template joint point, where the parent put it), a fit that moves the joint farther than JOINT_FREE_MM
    pays the excess in its score, as in `_fit_bone`. Returns every start's fit (4x4, report), best first."""
    tree = cKDTree(tgt)
    scaled = starts is None
    if starts is None:
        axis = _long_axis(src)
        starts = [centred_start(src, tgt) @ _turn(src.mean(0), axis, deg) for deg in range(0, 360, 60)]
    ranked: list[tuple[float, np.ndarray, int]] = []
    for n, T in enumerate(starts):
        near = tgt
        if scaled:
            T, _ = similarity_fit(src, tgt, init=T, symmetric=True)
        for r in range(0 if scaled else PLACE_ROUNDS):  # wide at first, then close: not her other bones near it
            near = _near(tgt, tree, _apply(src, T), REACH_MM if r == 0 else OWN_MM)
            if len(near) < 20:
                break
            T, _ = icp(src, near, T, iterations=100 // PLACE_ROUNDS, symmetric=True)
        if len(near) < 20:
            continue
        moved = _apply(src, T)
        score = _trimmed(cKDTree(near).query(moved)[0]) + _trimmed(cKDTree(moved).query(near)[0])
        if joint is not None:
            score += max(0.0, float(np.linalg.norm(_apply(joint[0][None], T)[0] - joint[1])) - JOINT_FREE_MM)
        ranked.append((score, T, n))
    if not ranked:
        raise ChainError("no target near any start of the template's fit")
    ranked.sort(key=lambda r: r[0])
    return [(T, {**_describe(T), "score_mm": round(score, 3), "start": n}) for score, T, n in ranked]


def _near(tgt: np.ndarray, tree: cKDTree, moved: np.ndarray, reach: float = REACH_MM) -> np.ndarray:
    """The target points within `reach` of the `moved` bone points."""
    centre = moved.mean(0)
    radius = float(np.linalg.norm(moved - centre, axis=1).max()) + reach
    ball = tgt[tree.query_ball_point(centre, radius)]
    if not len(ball):
        return ball
    d = cKDTree(moved).query(ball, distance_upper_bound=reach)[0]
    return ball[np.isfinite(d)]


def _owners(moved: Sequence[np.ndarray], tgt: np.ndarray, reach: float = REACH_MM) -> tuple[np.ndarray, np.ndarray]:
    """Each target point's nearest bone (index into `moved`, the bones' points in place; -1 if none is within
    `reach`) and its distance to it."""
    label = np.concatenate([[i] * len(p) for i, p in enumerate(moved)])
    d, idx = cKDTree(np.vstack(moved)).query(tgt, distance_upper_bound=reach)
    found = np.isfinite(d)
    owner = np.full(len(tgt), -1)
    owner[found] = label[idx[found]]
    return owner, d


def _fit_bone(
    pts: np.ndarray, tgt: np.ndarray, starts: list[tuple[np.ndarray, str]], look, joint=None
) -> tuple[np.ndarray, str]:
    """Rigid ICP of one bone from each start onto the target points near it, with those of its points the scan
    sees there (`look`; a quick fit on half of them, the best start then refined on all). Returns the fit and which
    start it came from. `joint` = (template joint point, where the parent put it): a fit that moves the joint
    farther than JOINT_FREE_MM pays the excess in its score."""
    if len(tgt) < 20:  # no target left for this bone: keep the first start
        return starts[0][0], "none"
    tree = cKDTree(tgt)
    best: tuple[float, np.ndarray, str] | None = None
    for start, name in starts:
        mine = pts[look(_apply(pts, start))]
        near = _near(tgt, tree, _apply(mine, start)) if len(mine) >= 20 else []
        if len(near) < 20:
            continue
        T, _ = icp(mine[::2], near, start, iterations=30)
        score = _trimmed(tree.query(_apply(mine, T))[0])
        if joint is not None:
            score += max(0.0, float(np.linalg.norm(_apply(joint[0][None], T)[0] - joint[1])) - JOINT_FREE_MM)
        if best is None or score < best[0]:
            best = (score, T, name)
    if best is None:
        return starts[0][0], "none"
    mine = pts[look(_apply(pts, best[1]))]
    T, _ = icp(mine, _near(tgt, tree, _apply(mine, best[1])), best[1])
    return T, best[2]


def _across(u: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Two unit vectors across `u`, at right angles to it and to each other."""
    e1 = np.cross(u, [1.0, 0, 0] if abs(u[0]) < 0.9 else [0, 1.0, 0])
    e1 /= np.linalg.norm(e1)
    return e1, np.cross(u, e1)


def _rotation(T: np.ndarray) -> np.ndarray:
    return T[:3, :3] / np.cbrt(np.linalg.det(T[:3, :3]))


def _chain(
    roots: Mapping[str, list[tuple[np.ndarray, str]]],
    order: Sequence[str],
    parents: Mapping[str, str | None],
    pts: Mapping[str, np.ndarray],
    joints: Mapping[str, np.ndarray],
    tgt: np.ndarray,
    free: np.ndarray,
    done: Mapping[str, np.ndarray],
    look,
    prefer: Mapping[str, str] | None = None,
) -> tuple[dict[str, np.ndarray], dict[str, str]]:
    """Fit the bones one by one in `order` (step 2 of `fit_chain`) onto the `free` target points. Target points
    within CLAIM_MM of a bone already fitted are its own and left to it, so that two bones never share one bone in
    the CT. A bone tries its own starts in `roots` (4x4, name) if it has any, else its parent's place (its parent is
    in this pass) turned about their joint; its joint with its parent (here or among the bones fitted before,
    `done`: their 4x4s) counts in the score. With `prefer` (each bone's start in an earlier pass), a bone tries only
    that start (and its parent's place). Returns each bone's 4x4 and the start it came from."""
    T: dict[str, np.ndarray] = {}
    start: dict[str, str] = {}
    free = free.copy()
    for k in order:
        p = parents.get(k)
        starts = list(roots.get(k, []))
        joint = (joints[k], _apply(joints[k][None], done[p])[0]) if p in done else None
        if p in T and not starts:
            base, j = T[p], joints[k]
            at = _apply(j[None], base)[0]
            R = _rotation(base)
            e1, e2 = _across(_long_axis(pts[k]))
            starts.append((base, "parent"))
            for n, axis in enumerate([e1, e2, e1 + e2, e1 - e2]):
                for deg in TURNS_DEG:
                    for sign in (1, -1):
                        starts.append((_turn(at, R @ axis, sign * deg) @ base, f"axis {n}, {sign * deg} deg"))
            joint = (j, at)
        if prefer and k in prefer and any(name == prefer[k] for _, name in starts):
            starts = [st for st in starts if st[1] in ("parent", prefer[k])]
        T[k], start[k] = _fit_bone(pts[k], tgt[free], starts, look, joint=joint)
        free &= _unclaimed(tgt, _apply(pts[k], T[k]))
    return T, start


def _group(
    roots: Mapping[str, list[tuple[np.ndarray, str]]],
    keys: Sequence[str],
    parents: Mapping[str, str | None],
    pts: Mapping[str, np.ndarray],
    joints: Mapping[str, np.ndarray],
    tgt: np.ndarray,
    free: np.ndarray,
    T: Mapping[str, np.ndarray],
    earlier: Sequence[Sequence[str]],
    look,
    prefer: Mapping[str, str] | None = None,
) -> tuple[dict[str, np.ndarray], dict[str, str]]:
    """One group's bones: the chain (`_chain`, the bones of the `earlier` groups fitted before), then REFITS two-way
    refits among them (`_own_fits`) on the target the earlier groups left `free`."""
    done = {k: T[k] for group in earlier for k in group}
    Tg, sg = _chain(roots, keys, parents, pts, joints, tgt, free, done, look, prefer)
    for _ in range(REFITS):
        Tg.update(_own_fits(Tg, pts, tgt[free], look, scale=False))
    return Tg, sg


def _explains(
    Tg: Mapping[str, np.ndarray], pts: Mapping[str, np.ndarray], tgt: np.ndarray, centre: np.ndarray
) -> float:
    """How well fitted bones explain her bone (mm, lower is better): trimmed RMS of their points to the target, plus
    of the target around them (within their reach of `centre`, and REACH_MM more) to them."""
    moved = np.vstack([_apply(pts[k], T) for k, T in Tg.items()])
    reach = float(np.linalg.norm(moved - centre, axis=1).max()) + REACH_MM
    around = tgt[np.linalg.norm(tgt - centre, axis=1) <= reach]
    return _trimmed(cKDTree(tgt).query(moved)[0]) + _trimmed(cKDTree(moved).query(around)[0])


def _pick(
    fits: Sequence[tuple[np.ndarray, dict]],
    keys: Sequence[str],
    own: Collection[str],
    rigid: Collection[str],
    roots: Mapping[str, list[tuple[np.ndarray, str]]],
    parents: Mapping[str, str | None],
    pts: Mapping[str, np.ndarray],
    joints: Mapping[str, np.ndarray],
    tgt: np.ndarray,
    free: np.ndarray,
    T: Mapping[str, np.ndarray],
    look,
) -> tuple[np.ndarray, dict, dict[str, np.ndarray], dict[str, str]]:
    """A later group's place, from its placings (`_place`, best first): the bones of a group that bends (a hand's
    curled fingers) can fit far better or worse than the placing's own score says. So the group (`_group`) is fitted
    from each of the best PLACE_CANDIDATES placings that differ by over CANDIDATE_APART_DEG, and the placing whose
    bones explain her bone best (`_explains`, about the joint) wins. Returns it, its report and the group's fit."""
    chosen: list[tuple[np.ndarray, dict]] = []
    for Sg, info in fits:
        if all(
            np.rad2deg(Rotation.from_matrix(_rotation(Sg) @ _rotation(C).T).magnitude()) > CANDIDATE_APART_DEG
            for C, _ in chosen
        ):
            chosen.append((Sg, info))
        if len(chosen) == PLACE_CANDIDATES:
            break
    p = parents[keys[0]]
    at = _apply(joints[keys[0]][None], T[p])[0]
    earlier = [[k for k in T if k not in keys]]
    best = None
    for Sg, info in chosen:
        trial = {**roots, **{k: [(Sg, "placed")] for k in keys if k in own or k in rigid}}
        Tg, sg = _group(trial, keys, parents, pts, joints, tgt, free, T, earlier, look)
        score = _explains(Tg, pts, tgt[free], at)
        if best is None or score < best[0]:
            best = (score, Sg, {**info, "explains_mm": round(score, 3)}, Tg, sg)
    assert best is not None
    return best[1:]


def _unclaimed(tgt: np.ndarray, moved: np.ndarray) -> np.ndarray:
    """The target points farther than CLAIM_MM from the `moved` bone points."""
    return cKDTree(moved).query(tgt, distance_upper_bound=CLAIM_MM)[0] > CLAIM_MM


def _in_view(points: np.ndarray, seen: np.ndarray, affine: np.ndarray, pad_mm: float = 0.0) -> np.ndarray:
    """Which points the scan saw: their voxel lies in the volume and in `seen`, and so do the voxels `pad_mm` away
    along each axis."""
    inv = np.linalg.inv(affine)
    shape = np.array(seen.shape)
    ok = np.ones(len(points), bool)
    for step in [np.zeros(3), *(sign * pad_mm * e for e in np.eye(3) for sign in (1, -1))] if pad_mm else [0]:
        ijk = np.rint(_apply(points + step, inv)).astype(int)
        inside = ((ijk >= 0) & (ijk < shape)).all(1)
        ok &= inside
        ok[inside] &= seen[tuple(ijk[inside].T)]
    return ok


def _own_fits(
    T: Mapping[str, np.ndarray], pts: Mapping[str, np.ndarray], tgt: np.ndarray, look, scale: bool
) -> dict[str, np.ndarray]:
    """Each bone's two-way ICP (rigid, or scaled) onto the target points nearest it, from where it is, with those of
    its points the scan saw (`look`). A target point is its nearest bone's (within OWN_MM). Bones with fewer than 20
    of either are left out."""
    keys = list(T)
    moved = [_apply(pts[k], T[k]) for k in keys]
    owner, _ = _owners(moved, tgt, OWN_MM)
    out = {}
    for i, k in enumerate(keys):
        mine = tgt[owner == i]
        seen = pts[k][look(_apply(pts[k], T[k]))]
        if len(mine) >= 20 and len(seen) >= 20:
            out[k], _ = icp(seen, mine, T[k], trim=OWN_TRIM, scale=scale, symmetric=True)
    return out


def _sizes(T: Mapping[str, np.ndarray], pts: Mapping[str, np.ndarray], tgt: np.ndarray, look) -> dict[str, float]:
    """How much bigger each bone fits than it stands: the scale it takes in its own two-way scaled fit onto the
    target points nearest it (`_own_fits`, among all the bones). Which points are nearest depends on the bones'
    sizes, so the fits are redone SIZE_PASSES times, each from the last. Bones that could not be measured are left
    out."""
    now = dict(T)
    for _ in range(SIZE_PASSES):
        now.update(_own_fits(now, pts, tgt, look, scale=True))
    return {
        k: float(np.cbrt(np.linalg.det(now[k][:3, :3]) / np.linalg.det(T[k][:3, :3]))) for k in T if now[k] is not T[k]
    }


def _measure(fitted: Mapping[str, trimesh.Trimesh], target: trimesh.Trimesh, tgt: np.ndarray, look) -> dict[str, dict]:
    """Per bone (in `fitted`'s order, the chain's), two ways (mm), against her bone that no bone before it explains:
    as in the chain, her bone surface within CLAIM_MM of a bone is that bone's, and later bones are measured against
    the rest (a bone lying on another's bone in her CT does not pass for being on bone).
    - `bone_to_ct`: its outer surface (outer among all the fitted bones, so not the faces of a joint) to her bone
      surface left to it, over the part the scan saw (`look`); `seen` is that part's share;
    - `ct_to_bone`: her outer bone surface (`tgt`) that is this bone's (within CLAIM_MM of it and of no bone before
      it, or else nearest it, within OWN_MM) to it.
    Also the share of `tgt` that no bone lies within OWN_MM of (`unexplained`: bone the template has no bone for,
    such as unlabelled bits of the humerus at the elbow or sesamoids, or bone of a bone fitted astray)."""
    keys = list(fitted)
    pts = [_dense(fitted[k], OUTER_DENSITY, seed=5) for k in keys]
    label = np.concatenate([[i] * len(p) for i, p in enumerate(pts)])
    every = np.vstack(pts)
    outer = outer_points(every)
    every, label = every[outer], label[outer]
    inside = look(every)
    surf = _dense(target, SURFACE_DENSITY, seed=6)
    bones = [_dense(fitted[k], SURFACE_DENSITY, seed=7) for k in keys]
    owner, back = _owners(bones, tgt, OWN_MM)
    free_surf = np.ones(len(surf), bool)
    free_tgt = np.ones(len(tgt), bool)
    out = {}
    for i, k in enumerate(keys):
        mine = label == i
        d = cKDTree(surf[free_surf]).query(every[mine & inside])[0] if free_surf.any() else np.empty(0)
        out[k] = {"bone_to_ct": _stats(d), "seen": round(float(inside[mine].mean()), 3) if mine.any() else 0.0}
        claim = free_tgt & ~_unclaimed(tgt, bones[i])
        owner[claim] = i
        back[claim] = cKDTree(bones[i]).query(tgt[claim])[0]
        free_tgt &= ~claim
        free_surf &= _unclaimed(surf, bones[i])
    for i, k in enumerate(keys):
        out[k]["ct_to_bone"] = _stats(back[owner == i])
    return out | {"unexplained": round(float((owner < 0).mean()), 4)}


def _target(target_mask: np.ndarray, affine: np.ndarray, seen: np.ndarray) -> tuple[trimesh.Trimesh, np.ndarray]:
    """Her bone's surface (the mask's, holes filled) and the points on its outer surface (`warp.outer_points`: not
    the marrow cavities, nor the faces of joints too tight for the CT to part) that the scan saw (`seen`), less the
    cut faces where the view ends."""
    target = surface(ndimage.binary_fill_holes(target_mask), affine)
    dense = _dense(target, TARGET_DENSITY, seed=2)
    tgt = dense[outer_points(dense)]
    return target, tgt[_in_view(tgt, seen, affine, pad_mm=2.0)]


def fit_chain(
    template: Mapping[str, trimesh.Trimesh],
    target_mask: np.ndarray,
    affine: np.ndarray,
    order: Sequence[str],
    parents: Mapping[str, str | None] | None = None,
    gates: Mapping[str, float] | None = None,
    seen: np.ndarray | None = None,
    starts: Mapping[str, Sequence[np.ndarray]] | None = None,
    groups: Sequence[Sequence[str]] | None = None,
    rigid: Collection[str] = (),
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Fit template bones (one frame, mm) to the bone of a CT mask (`target_mask` with its `affine`), each bone
    moved rigidly on its own. Only her outer bone surface is fitted to (`warp.outer_points`): not the marrow
    cavities, nor the faces of joints too tight for the CT to part. `seen` (a mask like `target_mask`; default:
    all of it) is where the scan shows bone: the target's surface where it meets the rest is a cut, not her bone,
    and is not fitted to, and template bone outside it is neither fitted nor judged.

    1. Placing. The bones fall into `groups` (default: one), each placed as a whole before its bones are fitted
       (`_place`), by its `rigid` bones if it has any (bones that keep their places relative to each other, as the
       palm's do while the fingers curl), else by all of them. In the first, the bones without a parent in it start
       from the caller's `starts` (key -> 4x4s), if given; else the group is placed by a similarity fit onto the
       whole target. A later group starts where the parent of its first bone ended up (its parent is in an earlier
       group), turned about its long axis through their joint by each of GROUP_ROLLS_DEG (a forearm's radius,
       nearly round, does not tell how the hand is turned) and tilted by GROUP_TILTS_DEG across it; it is placed
       rigidly, the joint counting as below, and of its best few placings the one its fitted bones explain her bone
       best from is kept (`_pick`).
    2. The chain. The bones are fitted in `order` (proximal to distal), each by rigid ICP onto the target points
       within REACH_MM of it that no bone fitted before has claimed (`_chain`). A group's rigid bones and its bones
       without a parent in it start from the group's place (or their `starts`). The others (`parents`: key -> parent
       key or None; by default each bone's parent is the one before it in `order`) start where their parent ended,
       also turned about their joint by each of TURNS_DEG, both ways, about four axes across the bone. The start that
       ends closest to the target wins, a joint opened or slid by more than JOINT_FREE_MM counting against it.
    3. The size. With `starts`, the caller has sized the bones (each start's own size; a later group keeps its
       parent's) and the size is kept. A similarity fit cannot size bones that bend (a hand's spread shrinks as it
       curls), so after one each group's size is re-measured from its fitted bones (`_sizes`) and the chain fitted
       again at the new size, until it settles (SCALE_ROUNDS, SCALE_TOL). After its chain, each group's bones are
       refitted both ways onto the target points nearest them (`_own_fits`, among the group's bones, on the target
       the groups before have not claimed), REFITS times, before the next group is placed from them.
    4. The gate, per bone (`_measure`): the p95 both ways, bone to CT and CT to bone, is at most its gate (`gates`:
       key -> mm; default GATE_P95_MM), and the scan saw at least MIN_SEEN of it. A later group's bone must also lie
       beyond the joint the group hangs from, or at most BEHIND_MM behind it (along the parent bone): a finger bone
       that ends up on the forearm has been fitted to the wrong bone.

    Returns every bone in its fitted place (same keys, faces and vertex order) and a report: per group its place
    and size factors, and per bone its parent, start, joint shift, distances, gate, whether it passed and its 4x4
    (template -> fitted); `failed` lists the bones that did not pass. A bone that fails stays without a female model:
    the caller keeps only the bones that passed.
    """
    order = list(order)
    if sorted(order) != sorted(template):
        raise ValueError("`order` must name every template bone once")
    parents = dict(zip(order, [None, *order[:-1]])) if parents is None else dict(parents)
    for k in order:
        p = parents.get(k)
        if p is not None and (p not in template or order.index(p) >= order.index(k)):
            raise ValueError(f"{k}: its parent {p!r} must be a template bone fitted before it")
    groups = [list(order)] if groups is None else [[k for k in order if k in g] for g in groups]
    if sorted(k for g in groups for k in g) != sorted(order):
        raise ValueError("`groups` must share out every bone once")
    for g in groups[1:]:
        first = g[0]
        if parents.get(first) is None or any(parents[first] in later for later in groups[groups.index(g) :]):
            raise ValueError(f"{first}: a later group's first bone needs a parent in an earlier group")
    if starts is not None and sorted(starts) != sorted(k for k in groups[0] if parents.get(k) not in groups[0]):
        raise ValueError("`starts` must name the first group's bones that have no parent in it")
    gate = {k: float((gates or {}).get(k, GATE_P95_MM)) for k in order}
    seen = np.ones(target_mask.shape, bool) if seen is None else np.asarray(seen, bool)

    def look(points: np.ndarray) -> np.ndarray:
        return _in_view(points, seen, affine)

    target, tgt = _target(target_mask, affine, seen)
    pts = {k: _sample(template[k], BONE_POINTS, seed=i) for i, k in enumerate(order)}
    joints = {k: _joint(pts[k], pts[p]) for k in order if (p := parents.get(k)) is not None}
    T: dict[str, np.ndarray] = {}
    start: dict[str, str] = {}
    roots: dict[str, list[tuple[np.ndarray, str]]] = {}  # each bone's own starts: those not started by a parent
    placed: list[dict] = []
    for _ in range(SCALE_ROUNDS if starts is None else 1):  # with starts, the caller has sized the bones
        free = np.ones(len(tgt), bool)
        prefer = dict(start)  # after the first pass only the size changes: each bone keeps its start
        for g, keys in enumerate(groups):
            own = [k for k in keys if parents.get(k) not in keys]  # no parent in the group: not started by one
            fitted_group: list = []
            if len(placed) == g:  # first pass: place the group
                core = [k for k in keys if k in rigid] or keys
                every = _sample(_union(template, core), PLACE_SAMPLES)
                if g == 0 and starts is not None:
                    for k in own:
                        roots[k] = [(T0, f"start {n}") for n, T0 in enumerate(starts[k])]
                    similarity = None
                else:
                    if g == 0:
                        Sg, similarity = _place(every, tgt[:: max(1, len(tgt) // PLACE_SAMPLES)])[0]
                    else:  # from where the parent of its first bone ended, turned about their joint
                        p = parents[keys[0]]
                        at = _apply(joints[keys[0]][None], T[p])[0]
                        R = _rotation(T[p])
                        u = _long_axis(every)
                        tilts = [np.eye(4)] + [_turn(at, R @ e, deg) for e in _across(u) for deg in GROUP_TILTS_DEG]
                        rolls = [_turn(at, R @ u, deg) for deg in GROUP_ROLLS_DEG]
                        group_starts = [tilt @ roll @ T[p] for roll in rolls for tilt in tilts]
                        fits = _place(every, tgt[free], group_starts, (joints[keys[0]], at))
                        Sg, similarity, *fitted_group = _pick(
                            fits, keys, own, rigid, roots, parents, pts, joints, tgt, free, T, look
                        )
                    for k in keys:
                        if k in own or k in rigid:
                            roots[k] = [(Sg, "placed")]
                placed.append({"bones": keys, "placed_by": core, "placed": similarity, "size_factors": []})
            if fitted_group:  # fitted while its place was picked
                Tg, sg = fitted_group
            else:
                Tg, sg = _group(roots, keys, parents, pts, joints, tgt, free, T, groups[:g], look, prefer)
            T |= Tg
            start |= sg
            for k in keys:
                free &= _unclaimed(tgt, _apply(pts[k], T[k]))
        if starts is not None:
            break
        factors = _sizes(T, pts, tgt, look)
        settled = True
        for g, keys in enumerate(groups):
            mine = [factors[k] for k in keys if k in factors]
            if not mine:
                continue
            f = float(np.median(mine))
            placed[g]["size_factors"].append(round(f, 4))
            if abs(f - 1) >= SCALE_TOL:
                settled = False
                for k in keys:  # resize each bone's own starts about the bone's centre
                    if k in roots:
                        c = template[k].vertices.mean(0)
                        roots[k] = [(T0 @ _scale_about(c, f), name) for T0, name in roots[k]]
        if settled:
            break
    behind: dict[str, float] = {}  # how far a later group's bone lies behind the joint it hangs from
    for g, keys in enumerate(groups):
        placed[g]["scale"] = round(float(np.cbrt(np.linalg.det(T[keys[0]][:3, :3]))), 4)
        if g > 0:
            p = parents[keys[0]]
            at = _apply(joints[keys[0]][None], T[p])[0]
            centre = _apply(pts[p], T[p]).mean(0)
            u = (at - centre) / np.linalg.norm(at - centre)  # along the parent, towards the joint
            for k in keys:
                behind[k] = round(float(-(_apply(pts[k], T[k]).mean(0) - at) @ u), 2)

    fitted = {
        k: trimesh.Trimesh(_apply(template[k].vertices, T[k]), template[k].faces.copy(), process=False) for k in order
    }
    dist = _measure(fitted, target, tgt, look)
    bones = {}
    for k in order:
        d, p = dist[k], parents.get(k)
        shift = None
        if p is not None:
            j = joints[k][None]
            shift = round(float(np.linalg.norm(_apply(j, T[k]) - _apply(j, T[p]))), 3)
        p95s = [d["bone_to_ct"]["p95"], d["ct_to_bone"]["p95"]]
        worst = None if p95s[0] is None else max(x for x in p95s if x is not None)
        beyond = behind.get(k, -np.inf) <= BEHIND_MM
        passed = None not in p95s and worst <= gate[k] and d["seen"] >= MIN_SEEN and beyond
        bones[k] = {
            "parent": p,
            "start": start[k],
            "joint_shift_mm": shift,
            "behind_joint_mm": behind.get(k),
            "p95_mm": worst,
            "gate_mm": gate[k],
            "passed": bool(passed),
            **d,
            "transform": T[k].tolist(),
        }
    report = {
        "groups": placed,
        "unexplained": dist["unexplained"],
        "bones": bones,
        "failed": [k for k in order if not bones[k]["passed"]],
    }
    return fitted, report
