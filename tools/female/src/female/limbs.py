"""The female forearms and hands: the male BodyParts3D bones fitted to her CT, bone by bone.

She lies with her arms at her sides, her hands resting on the front of her thighs and her fingers curled. The male
template stands with palms forward and its fingers nearly straight. One smooth warp cannot bend a finger, so the
bones are fitted as an articulated chain (`fit_chain`, generic: the feet reuse it): each bone is moved rigidly on
its own, from the elbow outwards, starting where its parent ended up and turned about their joint. An arm is two
groups (`fit_arm`): the forearm, whose bones start on her two forearm shafts at the size her humerus is to his
(`forearm_starts`), then the hand, hung from the fitted radius and placed by its palm.
"""

from __future__ import annotations

import csv
import json
from collections.abc import Collection, Mapping, Sequence
from pathlib import Path

import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.ctbones import FACE, surface
from female.frames import _apply, icp, kabsch
from female.warp import (
    FIT_SAMPLES,
    OUTER_DENSITY,
    SURFACE_DENSITY,
    TOOLS,
    _dense,
    _describe,
    _sample,
    _stats,
    _union,
    outer_points,
)

BONES_CSV = TOOLS / "female" / "bones.csv"
MALE_CSV = TOOLS / "pipeline" / "curation" / "skeleton-parts.csv"

# --- the arm's bone in the CT ---
BONE_HU = 200
ELBOW_ABOVE_MM = 30.0  # the olecranon and the radial head reach this far above the humerus's lowest point
TRUNK_MARGIN_MM = 2.0  # labelled bone is grown by this much before it is left out (its unlabelled rim)
SOFT_HU = -500  # her body: anything denser than lung
CUT_MM = 4.0  # where her body comes this close to the scan's in-plane edge, the scan cuts her off
STREAK_MM = 20.0  # and, in that slice, streaks run this far in from that edge
ELBOW_BAND_MM = 10.0  # the elbow is the middle of the humerus's lowest this many mm
SHAFT_WINDOWS_MM = tuple((lo, lo + 80.0) for lo in range(50, 130, 10))  # her forearm's shafts lie this far from
# the elbow (the windows are tried in turn)
SHAFT_SHARE = 0.3  # two pieces of her forearm's bone are its two shafts if the smaller is this share of the larger
SHAFT_ROLLS_DEG = range(0, 360, 30)
HOP_MM = 6.0  # the arm's bones lie at most this far apart; soft tissue keeps any other bone farther away
TS_BONES = (
    "vertebrae_",
    "rib_",
    "hip_",
    "femur_",
    "sacrum",
    "humerus_",
    "scapula_",
    "clavicula_",
    "sternum",
    "skull",
    "costal_cartilages",
)

# --- the fit ---
REACH_MM = 15.0  # a bone is fitted to the target points within this distance of it
OWN_MM = 6.0  # a two-way fit (and a size measure) takes the target points nearest the bone, this close to it
OWN_TRIM = 0.97  # it drops only its farthest 3% of pairs: trimming more lets a bone slide off along its own bone
GATE_P95_MM = 2.5  # per bone, p95 both ways: its outer surface to her bone, her outer bone surface to it
CARPAL_P95_MM = 3.5  # the carpals merge into one clump in the CT
QC_WINDOW_HU = (200.0, 1600.0)  # hand bones are thin: a lower window than the skull's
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
PAIR_P95_MM = 5.0  # the shipped arm's radius and ulna to her bone, p95 (her wrist merges with the carpals; the
# right forearm is cut off by the scan and streaked)
MIRROR_RESIDUAL_MM = 1e-3  # the right humerus must be the mirrored left one moved rigidly, to this (PLY precision)
ELBOW_MM = 15.0  # the mirrored right arm's check: the shipped right humerus ends this close to her labelled one
DISTAL_MM = 20.0  # a humerus's distal end: the middle of its surface's last this many mm along its long axis
BEHIND_MM = 20.0  # a later group's bone lies beyond the joint it hangs from (a hand beyond the wrist), or at most
# this far behind it


class LimbError(RuntimeError):
    """The arm cannot be fitted."""


# --- the arm's bone mask -------------------------------------------------------------------------------------------


def _axes(affine: np.ndarray, shape: Sequence[int]) -> tuple[list[int], list[np.ndarray]]:
    """For an axis-aligned affine: the world axis (0=R, 1=A, 2=S) each voxel axis runs along, and the world
    coordinate of every index along it."""
    A = np.asarray(affine, float)[:3, :3]
    if np.count_nonzero(np.abs(A) > 1e-6) != 3:
        raise ValueError("an axis-aligned affine is needed")
    world = [int(np.argmax(np.abs(A[:, a]))) for a in range(3)]
    coords = [affine[w, a] * np.arange(n) + affine[w, 3] for a, (w, n) in enumerate(zip(world, shape))]
    return world, coords


def _largest(labels: np.ndarray, label: int, box: tuple[slice, ...]) -> np.ndarray:
    """The largest piece (26-connected) of `label` inside `box`, as a mask of the box."""
    pieces, n = ndimage.label(labels[box] == label, structure=np.ones((3, 3, 3)))
    if n <= 1:
        return pieces > 0
    sizes = ndimage.sum_labels(np.ones_like(pieces), pieces, index=np.arange(1, n + 1))
    return pieces == int(np.argmax(sizes)) + 1


def scan_view(ct: np.ndarray, affine: np.ndarray) -> np.ndarray:
    """Where the CT shows bone cleanly (a mask of it). In an axial slice where her body (HU > SOFT_HU) comes within
    CUT_MM of an in-plane edge, the scan cut her off there, and truncation streaks run in from that edge: the
    STREAK_MM next to it are out of view."""
    ct = np.asarray(ct)
    world, coords = _axes(affine, ct.shape)
    s_axis = world.index(2)
    view = np.ones(ct.shape, bool)
    for a in range(3):
        if a == s_axis:
            continue
        c = coords[a]
        for end in (0, len(c) - 1):
            dist = np.abs(c - c[end])
            edge = np.take(ct, np.flatnonzero(dist < CUT_MM), axis=a) > SOFT_HU
            cut = edge.any(axis=tuple(x for x in range(3) if x != s_axis))  # per slice
            drop = np.outer(dist < STREAK_MM, cut)
            shape = [1, 1, 1]
            shape[a], shape[s_axis] = len(c), len(cut)
            view &= ~(drop if a < s_axis else drop.T).reshape(shape)
    return view


def _humerus(
    labels: np.ndarray, side: str, affine: np.ndarray, ids: Mapping[str, int], boxes: Sequence[tuple[slice, ...] | None]
) -> np.ndarray:
    """RAS mm of the voxels of the largest piece of the side's humerus label (`boxes`: ndimage.find_objects)."""
    i = ids.get(f"humerus_{side}")
    if i is None or i > len(boxes) or boxes[i - 1] is None:
        raise LimbError(f"no humerus_{side} label: the elbow cannot be found")
    box = boxes[i - 1]
    return _apply(np.argwhere(_largest(labels, i, box)) + [b.start for b in box], affine)


def _elbow(humerus: np.ndarray) -> np.ndarray:
    """The elbow (RAS mm): the middle of the humerus's lowest ELBOW_BAND_MM (its trochlea and capitulum)."""
    return humerus[humerus[:, 2] <= humerus[:, 2].min() + ELBOW_BAND_MM].mean(0)


def _length(points: np.ndarray) -> float:
    t = (points - points.mean(0)) @ _long_axis(points)
    return float(t.max() - t.min())


def _frame(points: np.ndarray, elbow: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The centre of `points` and their long axis, pointing away from the elbow."""
    u = _long_axis(points)
    return points.mean(0), (u if (points.mean(0) - elbow) @ u > 0 else -u)


def _shafts(mask: np.ndarray, affine: np.ndarray, elbow: np.ndarray) -> tuple[list[np.ndarray], tuple[float, float]]:
    """Her forearm's two shafts (RAS mm points) and the distances from the elbow they were taken between: the first
    window of SHAFT_WINDOWS_MM in which her arm's bone falls into two pieces, the smaller at least SHAFT_SHARE of the
    larger (near the elbow, streaks or the radioulnar joints can join them)."""
    vox = np.argwhere(mask)
    r = np.linalg.norm(_apply(vox, affine) - elbow, axis=1)
    lo = vox.min(0)
    for window in SHAFT_WINDOWS_MM:
        part = vox[(r >= window[0]) & (r <= window[1])] - lo
        slab = np.zeros(vox.max(0) - lo + 1, bool)
        slab[tuple(part.T)] = True
        pieces, n = ndimage.label(slab, structure=np.ones((3, 3, 3)))
        if n < 2:
            continue
        sizes = ndimage.sum_labels(slab, pieces, index=np.arange(1, n + 1))
        big = np.argsort(sizes)[::-1][:2]
        if sizes[big[1]] >= SHAFT_SHARE * sizes[big[0]]:
            return [_apply(np.argwhere(pieces == b + 1) + lo, affine) for b in big], window
    raise LimbError("her forearm does not part into two shafts")


def forearm_starts(
    mask: np.ndarray,
    affine: np.ndarray,
    humerus: np.ndarray,
    forearm: Mapping[str, np.ndarray],
    male_humerus: np.ndarray,
) -> dict[str, list[np.ndarray]]:
    """Starts (4x4s) for each male forearm bone (`forearm`: key -> surface points, RAS mm) on her arm's bone
    (`mask`). Her two shafts are found from her elbow (`_shafts`; `_elbow` of her labelled humerus's points); each
    bone's shaft, taken the same way from the male elbow (the male humerus's points), is put on each of hers, along
    it, at the size her humerus is to his, and turned about its axis by each of SHAFT_ROLLS_DEG: which of her
    shafts is which bone, and how far her forearm is turned in, are left to the fit."""
    elbow, male_elbow = _elbow(humerus), _elbow(male_humerus)
    size = _length(humerus) / _length(male_humerus)
    shafts, window = _shafts(mask, affine, elbow)
    hers = [_frame(shaft, elbow) for shaft in shafts]
    return {
        key: [T for shaft in hers for T in _on_shaft(points, male_elbow, window, shaft, size)]
        for key, points in forearm.items()
    }


def _on_shaft(
    points: np.ndarray,
    male_elbow: np.ndarray,
    window: tuple[float, float],
    shaft: tuple[np.ndarray, np.ndarray],
    size: float,
) -> list[np.ndarray]:
    """4x4s that put the male `points`' shaft (those `window` mm from his elbow, at her `size`) on her `shaft`
    (centre, axis), along it, turned about it by each of SHAFT_ROLLS_DEG."""
    r = np.linalg.norm(points - male_elbow, axis=1)
    his_centre, his_u = _frame(points[(r >= window[0] / size) & (r <= window[1] / size)], male_elbow)
    centre, u = shaft
    R0 = Rotation.align_vectors([u], [his_u])[0].as_matrix()
    out = []
    for deg in SHAFT_ROLLS_DEG:
        T = np.eye(4)
        T[:3, :3] = size * Rotation.from_rotvec(np.deg2rad(deg) * u).as_matrix() @ R0
        T[:3, 3] = centre - T[:3, :3] @ his_centre
        out.append(T)
    return out


def pair_starts(
    mask: np.ndarray,
    affine: np.ndarray,
    humerus: np.ndarray,
    pair: np.ndarray,
    male_humerus: np.ndarray,
    size: float,
) -> list[np.ndarray]:
    """Starts (4x4s) for the male radius and ulna together (`pair`: their surface points, RAS mm) on her forearm
    (`mask`), at `size`: the two shafts' middle and axis on hers (`_shafts`, each taken from its elbow as in
    `forearm_starts`), turned about the axis by each of SHAFT_ROLLS_DEG."""
    elbow = _elbow(humerus)
    shafts, window = _shafts(mask, affine, elbow)
    return _on_shaft(pair, _elbow(male_humerus), window, _frame(np.vstack(shafts), elbow), size)


def arm_bone_mask(
    ct: np.ndarray, labels: np.ndarray, side: str, affine: np.ndarray, names: Mapping[int, str] | None = None
) -> np.ndarray:
    """The bone of one forearm and hand (`side`: 'left' or 'right', the patient's) in a CT and its
    TotalSegmentator labels (`names`: label ID to class; the `total` task by default). Returns a mask of the CT.

    Bone is HU > BONE_HU on the patient's `side` (RAS x > 0 is the right), in the scan's clean view (`scan_view`),
    below the elbow: the lowest point of the largest piece of the side's humerus label, plus ELBOW_ABOVE_MM for the
    olecranon. Labelled bone is left out, as far as it lies in its label's largest piece (grown by
    TRUNK_MARGIN_MM): TotalSegmentator has no forearm or hand classes and calls some wrist and hand bones sacrum,
    lumbar or humerus, but only as small stray pieces.

    What is left holds more than the arm: streaks, wires and calcified vessels. A morphological opening drops what is
    one voxel thin (streaks, wires). The arm's bones are then the pieces joined to the largest piece by gaps of at
    most HOP_MM: inside the arm's soft tissue they lie close together, while the hands rest on her thighs with skin,
    fat and muscle between them and any other bone. Each kept piece gets back the rim the opening took from it.
    """
    if side not in ("left", "right"):
        raise ValueError(f"side must be 'left' or 'right', not {side!r}")
    if names is None:
        from totalsegmentator.map_to_binary import class_map

        names = class_map["total"]
    ids = {n: i for i, n in names.items()}
    labels = np.asarray(labels)
    world, coords = _axes(affine, labels.shape)
    boxes = ndimage.find_objects(labels)
    elbow = float(_humerus(labels, side, affine, ids, boxes)[:, 2].min())

    keep = []  # per voxel axis: which indices may hold the arm
    for a, w in enumerate(world):
        c = coords[a]
        ok = np.ones(len(c), bool)
        if w == 0:
            ok &= c > 0 if side == "right" else c < 0
        if w == 2:
            ok &= c <= elbow + ELBOW_ABOVE_MM
        keep.append(ok)
    if not all(k.any() for k in keep):
        return np.zeros(labels.shape, bool)
    lo = [int(np.flatnonzero(k)[0]) for k in keep]
    hi = [int(np.flatnonzero(k)[-1]) + 1 for k in keep]
    crop = tuple(slice(a, b) for a, b in zip(lo, hi))
    spacing = [abs(float(affine[w, a])) for a, w in enumerate(world)]

    trunk = np.zeros([b - a for a, b in zip(lo, hi)], bool)
    for name, i in ids.items():
        if not name.startswith(TS_BONES) or i > len(boxes) or boxes[i - 1] is None:
            continue
        box = boxes[i - 1]
        piece = _largest(labels, i, box)
        src = tuple(slice(max(c.start, b.start) - b.start, min(c.stop, b.stop) - b.start) for c, b in zip(crop, box))
        dst = tuple(slice(max(c.start, b.start) - c.start, min(c.stop, b.stop) - c.start) for c, b in zip(crop, box))
        if all(s.stop > s.start for s in src):
            trunk[dst] |= piece[src]
    if trunk.any():
        trunk = ndimage.distance_transform_edt(~trunk, sampling=spacing) <= TRUNK_MARGIN_MM

    bone = (np.asarray(ct[crop]) > BONE_HU) & ~trunk & scan_view(ct, affine)[crop]
    for a in range(3):  # the side and elbow limits within the crop
        shape = [1, 1, 1]
        shape[a] = -1
        bone &= keep[a][crop[a]].reshape(shape)
    solid = ndimage.binary_opening(bone, structure=FACE)  # no streaks or wires, one voxel thin
    pieces, n = ndimage.label(solid, structure=np.ones((3, 3, 3)))
    out = np.zeros(labels.shape, bool)
    if n == 0:
        return out
    sizes = ndimage.sum_labels(np.ones_like(pieces), pieces, index=np.arange(1, n + 1))
    seed = int(np.argmax(sizes)) + 1
    joined, _ = ndimage.label(ndimage.distance_transform_edt(~solid, sampling=spacing) <= HOP_MM / 2)
    arm = solid & (joined == joined[pieces == seed][0])
    out[crop] = bone & ndimage.binary_dilation(arm, structure=np.ones((3, 3, 3)))  # the rim the opening took
    return out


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

    Without `starts`: a similarity, onto the whole target, from the centroids and RMS radii, turned about the
    template's long axis by each of 0, 60, ..., 300 degrees. With `starts` (4x4s): rigid, at the starts' size, from
    each, onto the target points within REACH_MM of the template and then within OWN_MM, gathered afresh
    PLACE_ROUNDS times (the target may hold more than this template: a scaled fit would stretch over it). With
    `joint` (template joint point, where the parent put it), a fit that moves the joint farther than JOINT_FREE_MM
    pays the excess in its score, as in `_fit_bone`. Returns every start's fit (4x4, report), best first."""
    tree = cKDTree(tgt)
    scaled = starts is None
    if starts is None:
        s = np.sqrt(((tgt - tgt.mean(0)) ** 2).sum(1).mean() / ((src - src.mean(0)) ** 2).sum(1).mean())
        init = np.diag([s, s, s, 1.0])
        init[:3, 3] = tgt.mean(0) - s * src.mean(0)
        axis = _long_axis(src)
        starts, rounds = [init @ _turn(src.mean(0), axis, deg) for deg in range(0, 360, 60)], 1
    else:
        rounds = PLACE_ROUNDS
    ranked: list[tuple[float, np.ndarray, int]] = []
    for n, T in enumerate(starts):
        near = tgt
        for r in range(rounds):
            if not scaled:  # wide at first, then close: not her other bones next to this template
                near = _near(tgt, tree, _apply(src, T), REACH_MM if r == 0 else OWN_MM)
                if len(near) < 20:
                    break
            T, _ = icp(src, near, T, iterations=100 // rounds, scale=scaled, symmetric=True)
        if len(near) < 20:
            continue
        moved = _apply(src, T)
        score = _trimmed(cKDTree(near).query(moved)[0]) + _trimmed(cKDTree(moved).query(near)[0])
        if joint is not None:
            score += max(0.0, float(np.linalg.norm(_apply(joint[0][None], T)[0] - joint[1])) - JOINT_FREE_MM)
        ranked.append((score, T, n))
    if not ranked:
        raise LimbError("no target near any start of the template's fit")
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


# --- the shipped arm: one rigid copy of the male group ---------------------------------------------------------------


def fit_rigid_group(
    template: Mapping[str, trimesh.Trimesh],
    pair: Sequence[str],
    target_mask: np.ndarray,
    affine: np.ndarray,
    starts: Sequence[np.ndarray],
    seen: np.ndarray | None = None,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Place a whole template group (one frame, mm) as one rigid copy, by two of its bones (`pair`: an arm's radius
    and ulna) fitted to her bone (`target_mask` with its `affine`; `seen` as in `fit_chain`). Each of `starts` (4x4s,
    which carry the size: it is kept) is refined by rigid ICP of the pair's points the scan sees onto her outer bone
    surface near them, and the start that ends closest wins (`_fit_bone`). It is then refitted PLACE_ROUNDS times
    keeping all but 1 - OWN_TRIM of its pairs (with 10% dropped, a long pair slides along her forearm, its ends'
    pairs dropped). Where her forearm is cut off at the top and merges with her carpals at the wrist, nothing in the
    pair's own shape tells how far along her forearm it lies (a two-way fit is drawn onto her carpals): the start
    sets that. Every bone of the group takes the pair's transform, so the group keeps the template's own
    arrangement, only scaled.

    The gate: the pair's outer surface (outer between the two), over the part the scan saw, to her bone surface, p95
    at most PAIR_P95_MM. Returns the placed group (same keys, faces and vertex order) and a report: the start, the
    size, the distances, the share seen, the gate, whether it passed and the 4x4 (template -> CT)."""
    seen = np.ones(target_mask.shape, bool) if seen is None else np.asarray(seen, bool)

    def look(points: np.ndarray) -> np.ndarray:
        return _in_view(points, seen, affine)

    target, tgt = _target(target_mask, affine, seen)
    pts = _sample(_union(template, pair), BONE_POINTS * len(pair))
    T, start = _fit_bone(pts, tgt, [(S, f"start {n}") for n, S in enumerate(starts)], look)
    tree = cKDTree(tgt)
    for _ in range(PLACE_ROUNDS):  # then keeping nearly all pairs: a 10% trim drops a pair's overhanging ends
        mine = pts[look(_apply(pts, T))]
        near = _near(tgt, tree, _apply(mine, T)) if len(mine) >= 20 else []
        if len(near) < 20:
            break
        T, _ = icp(mine, near, T, trim=OWN_TRIM)
    placed = {k: trimesh.Trimesh(_apply(m.vertices, T), m.faces.copy(), process=False) for k, m in template.items()}
    stats, share = _pair_to_ct(placed, pair, _dense(target, SURFACE_DENSITY, seed=6), look)
    passed = stats["p95"] is not None and stats["p95"] <= PAIR_P95_MM
    report = {
        "pair": list(pair),
        "start": start,
        "scale": round(float(np.cbrt(np.linalg.det(T[:3, :3]))), 6),
        "bone_to_ct": stats,
        "p95_mm": stats["p95"],
        "seen": share,
        "gate_mm": PAIR_P95_MM,
        "passed": bool(passed),
        "transform": T.tolist(),
    }
    return placed, report


def _pair_to_ct(placed: Mapping[str, trimesh.Trimesh], pair: Sequence[str], ct: np.ndarray, look) -> tuple[dict, float]:
    """The distances (mm) from the `pair`'s outer surface (outer between the two), where `look` keeps it, to her
    bone surface (`ct`: points on it), and the share of that surface `look` keeps."""
    every = np.vstack([_dense(placed[k], OUTER_DENSITY, seed=5) for k in pair])
    every = every[outer_points(every)]
    kept = look(every)
    d = cKDTree(ct).query(every[kept])[0] if len(ct) else np.empty(0)
    return _stats(d), round(float(kept.mean()), 3)


def mirror_arm(
    left: Mapping[str, trimesh.Trimesh],
    pairs: Mapping[str, str],
    left_humerus: trimesh.Trimesh,
    right_humerus: trimesh.Trimesh,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """The right arm as the mirror image of the fitted left one (`left`; `pairs`: left key -> right key), through the
    CT frame's x = 0, then moved as the right humerus was. `ctbones.mirror_fit` made her right humerus as her left
    one mirrored the same way and moved by one rigid transform; it is recovered exactly from the two meshes (same
    vertex order) with `frames.kabsch`, and applied to the whole mirrored arm, so both elbows keep one
    humerus-to-forearm relation. Raises LimbError unless the humeri are such a pair (residual over
    MIRROR_RESIDUAL_MM). Returns the right arm's bones (faces turned to face out) and the transform and residual."""
    mirrored = left_humerus.vertices * [-1, 1, 1]
    if mirrored.shape != right_humerus.vertices.shape:
        raise LimbError("the right humerus is not the mirrored left one: their vertex counts differ")
    H = kabsch(mirrored, right_humerus.vertices)
    residual = float(np.abs(_apply(mirrored, H) - right_humerus.vertices).max())
    if residual > MIRROR_RESIDUAL_MM:
        raise LimbError(f"the right humerus is not the mirrored left one moved rigidly: residual {residual:.3g} mm")
    right = {
        pairs[k]: trimesh.Trimesh(_apply(m.vertices * [-1, 1, 1], H), m.faces[:, ::-1].copy(), process=False)
        for k, m in left.items()
    }
    return right, {"transform": H.tolist(), "residual_mm": residual}


def _humerus_mesh(labels: np.ndarray, side: str, affine: np.ndarray, ids: Mapping[str, int]) -> trimesh.Trimesh:
    """Her labelled humerus (the largest piece of its TotalSegmentator label), meshed (`ctbones.surface`)."""
    i = ids[f"humerus_{side}"]
    box = ndimage.find_objects(labels, max_label=i)[i - 1]
    if box is None:
        raise LimbError(f"no humerus_{side} label")
    shift = np.eye(4)
    shift[:3, 3] = [b.start for b in box]
    return surface(_largest(labels, i, box), affine @ shift)


def _distal_end(mesh: trimesh.Trimesh) -> np.ndarray:
    """A humerus's distal end (RAS mm): the middle of its surface's last DISTAL_MM along its long axis, at the
    lower end (her arms hang down)."""
    points = _dense(mesh, SURFACE_DENSITY, seed=8)
    u = _long_axis(points)
    t = points @ (u if u[2] < 0 else -u)
    return points[t >= t.max() - DISTAL_MM].mean(0)


def elbow_check(shipped: trimesh.Trimesh, hers: trimesh.Trimesh) -> dict:
    """Whether the shipped humerus (which carries the arm group's elbow) ends where hers does: the distance between
    their distal ends (`_distal_end`, the same way for both meshes; `hers`: her labelled humerus, meshed) is at most
    ELBOW_MM."""
    a, b = _distal_end(shipped), _distal_end(hers)
    distance = float(np.linalg.norm(a - b))
    return {
        "definition": f"the middle of each humerus's surface over its last {DISTAL_MM:g} mm along its long axis, "
        "at the lower end",
        "shipped_end_mm": np.round(a, 2).tolist(),
        "label_end_mm": np.round(b, 2).tolist(),
        "distance_mm": round(distance, 2),
        "limit_mm": ELBOW_MM,
        "passed": distance <= ELBOW_MM,
    }


# --- the arm's bones -----------------------------------------------------------------------------------------------

CARPALS = ("scaphoid", "lunate", "triquetral", "pisiform", "trapezium", "trapezoid", "capitate", "hamate")
DIGITS = ("thumb", "index", "middle", "ring", "little")
ORDINALS = ("first", "second", "third", "fourth", "fifth")
# carpal -> the bone it starts from: the radius carries the proximal row, the proximal row the distal one
CARPAL_PARENT = {
    "scaphoid": "radius",
    "lunate": "radius",
    "triquetral": "lunate",
    "pisiform": "triquetral",
    "trapezium": "scaphoid",
    "trapezoid": "scaphoid",
    "capitate": "lunate",
    "hamate": "triquetral",
}
METACARPAL_PARENT = ("trapezium", "trapezoid", "capitate", "hamate", "hamate")  # first .. fifth


def _role(name: str) -> tuple[str, str]:
    """A male part name -> (kind, role): ('forearm', 'radius'), ('carpal', 'lunate'), ('metacarpal', '3'),
    ('phalanx', 'middle 4') (digits numbered from the thumb, 1, to the little finger, 5)."""
    words = name.lower().split()
    if words[-1] in ("radius", "ulna"):
        return "forearm", words[-1]
    if words[-1] in CARPALS:
        return "carpal", words[-1]
    if "metacarpal" in words:
        return "metacarpal", str(ORDINALS.index(words[1]) + 1)
    if words[1] == "phalanx":
        digit = words[words.index("of") + 2]  # "middle phalanx of left middle finger"
        return "phalanx", f"{words[0]} {DIGITS.index(digit) + 1}"
    raise ValueError(f"not a forearm or hand bone: {name!r}")


def arm_parts(bones_csv: Path = BONES_CSV, male_csv: Path = MALE_CSV) -> dict[str, dict]:
    """The forearm and hand rows of bones.csv (template rows whose male part is in the Upper limb region):
    {source_key: {ids, part_id, name, side, kind, role}}. `ids` are the BodyParts3D file IDs of the key."""
    with open(male_csv, newline="") as fh:
        male = {r["id"]: r for r in csv.DictReader(fh)}
    parts = {}
    with open(bones_csv, newline="") as fh:
        for row in csv.DictReader(fh):
            if row["source"] != "template" or male[row["part_id"]]["region"] != "Upper limb":
                continue
            m = male[row["part_id"]]
            ids = row["source_key"].split()
            if ids != m["male_mesh_ids"].split():
                raise ValueError(f"{row['file_id']}: source_key {row['source_key']!r} is not the male mesh list")
            kind, role = _role(m["name"])
            parts[row["source_key"]] = {
                "ids": ids,
                "part_id": row["part_id"],
                "name": m["name"],
                "side": m["side"],
                "kind": kind,
                "role": role,
            }
    return parts


def arm_tree(parts: Mapping[str, dict]) -> tuple[list[str], dict[str, str | None]]:
    """The fitting order (proximal to distal) and each bone's parent, for one side's `arm_parts`."""
    by_role = {p["role"]: k for k, p in parts.items()}
    if len(by_role) != len(parts):
        raise ValueError("one side's bones only")
    parents: dict[str, str | None] = {}
    for k, p in parts.items():
        kind, role = p["kind"], p["role"]
        if kind == "forearm":
            parents[k] = None
        elif kind == "carpal":
            parents[k] = by_role[CARPAL_PARENT[role]]
        elif kind == "metacarpal":
            parents[k] = by_role[METACARPAL_PARENT[int(role) - 1]]
        else:
            level, digit = role.split()
            before = {"proximal": None, "middle": "proximal", "distal": "proximal" if digit == "1" else "middle"}
            parents[k] = by_role[digit] if before[level] is None else by_role[f"{before[level]} {digit}"]
    rank = {"forearm": 0, "carpal": 1, "metacarpal": 2, "phalanx": 3}
    level = {"proximal": 0, "middle": 1, "distal": 2}

    def key(k: str) -> tuple:
        p = parts[k]
        if p["kind"] == "carpal":
            return (1, list(CARPAL_PARENT).index(p["role"]))
        if p["kind"] == "phalanx":
            lv, digit = p["role"].split()
            return (3, level[lv], int(digit))
        return (rank[p["kind"]], p["role"])

    order = sorted(parts, key=key)
    return order, parents


# --- output --------------------------------------------------------------------------------------------------------


def write_outputs(out_dir: Path, meshes: Mapping[str, trimesh.Trimesh], report: dict) -> None:
    """Write limbs.json, and one `<key>.ply` for each bone that passed its gate. PLYs of an earlier run go first."""
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.ply"):
        old.unlink()
    (out_dir / "limbs.json").write_text(json.dumps(report, indent=1))
    for key, mesh in meshes.items():
        if report["bones"][key]["passed"]:
            mesh.export(out_dir / f"{key}.ply")


def _colour(part: dict, passed: bool) -> tuple[float, float, float]:
    """QC colours: forearm ivory, carpals blue, metacarpals green, phalanges yellow; a bone that failed magenta."""
    if not passed:
        return (1.0, 0.2, 1.0)
    return {
        "forearm": (0.93, 0.89, 0.78),
        "carpal": (0.55, 0.75, 1.0),
        "metacarpal": (0.4, 0.9, 0.4),
        "phalanx": (1.0, 0.9, 0.3),
    }[part["kind"]]


def male_humerus_ids(side: str, male_csv: Path = MALE_CSV) -> list[str]:
    """The BodyParts3D file IDs of the male humerus of `side` (its elbow places the male forearm on hers)."""
    with open(male_csv, newline="") as fh:
        row = next(r for r in csv.DictReader(fh) if r["name"] == f"{side.capitalize()} humerus")
    return row["male_mesh_ids"].split()


def fit_arm(
    hu: np.ndarray,
    labels: np.ndarray,
    affine: np.ndarray,
    side: str,
    meshes: Mapping[str, trimesh.Trimesh],
    parts: Mapping[str, dict],
    male_humerus: trimesh.Trimesh,
    view: np.ndarray,
    names: Mapping[int, str] | None = None,
) -> tuple[np.ndarray, dict[str, trimesh.Trimesh], dict]:
    """Fit one arm's male forearm and hand bones (`meshes`, `parts`: `arm_parts`) to her CT (`hu`, `labels`, as for
    `arm_bone_mask`; `view`: `scan_view`). Two groups (`fit_chain`): the forearm, each bone started on each of her
    two forearm shafts (`forearm_starts`), then the hand, from the fitted radius, placed by its palm (carpals and
    metacarpals: the fingers curl). The carpals' gate is CARPAL_P95_MM.
    Returns the arm's bone mask, the fitted bones and `fit_chain`'s report."""
    if names is None:
        from totalsegmentator.map_to_binary import class_map

        names = class_map["total"]
    mask = arm_bone_mask(hu, labels, side, affine, names)
    mine = {k: p for k, p in parts.items() if p["side"] == side}
    order, parents = arm_tree(mine)
    forearm = [k for k in order if mine[k]["kind"] == "forearm"]
    humerus = _humerus(labels, side, affine, {n: i for i, n in names.items()}, ndimage.find_objects(labels))
    points = {k: _sample(meshes[k], FIT_SAMPLES) for k in forearm}
    starts = forearm_starts(mask, affine, humerus, points, _sample(male_humerus, FIT_SAMPLES))
    gates = {k: CARPAL_P95_MM for k in order if mine[k]["kind"] == "carpal"}
    groups = [forearm, [k for k in order if k not in forearm]]
    palm = [k for k in order if mine[k]["kind"] in ("carpal", "metacarpal")]
    template = {k: meshes[k] for k in order}
    out, report = fit_chain(
        template, mask, affine, order, parents, gates, seen=view, starts=starts, groups=groups, rigid=palm
    )
    return mask, out, report


def _arm_ct(hu: np.ndarray, mask: np.ndarray, affine: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The CT of one arm's bone only (the rest at -1000 HU), cropped to it, and its affine: a QC projection of it
    shows neither the trunk nor the other arm."""
    vox = np.argwhere(mask)
    lo, hi = vox.min(0), vox.max(0) + 1
    box = tuple(slice(a, b) for a, b in zip(lo, hi))
    crop = np.where(mask[box], np.asarray(hu[box]), np.int16(-1000))
    shift = np.eye(4)
    shift[:3, 3] = lo
    return crop, affine @ shift


def _per_bone_qc(rep: dict) -> dict:
    """`fit_arm`'s per-bone report, cut down for limbs.json: each bone's distances and gate, without its pose."""
    keep = ("start", "joint_shift_mm", "behind_joint_mm", "p95_mm", "gate_mm", "passed", "bone_to_ct", "ct_to_bone")
    return {k: {f: b[f] for f in keep} | {"seen": b["seen"]} for k, b in rep["bones"].items()}


def run(ct_path: Path, seg_path: Path, bp3d_dir: Path, out_dir: Path, ctbones_dir: Path) -> dict:
    """The female forearms and hands from the male BodyParts3D ones, one rigid copy per arm.

    Each arm (radius, ulna, 8 carpals, 5 metacarpals, 14 phalanges) ships as one copy of the male group, in his own
    arrangement (straight fingers; the export re-poses the limbs to the male stance anyway), scaled by her left
    humerus's length over his (her right humerus is cut off by the scan).
    - The left is placed by its radius and ulna (`fit_rigid_group`, from `pair_starts`) on her left forearm. Gate:
      the pair to her bone, p95 at most PAIR_P95_MM.
    - The right is the left mirrored, moved as her right humerus was (`mirror_arm`, from `ctbones_dir`'s
      humerus_left.ply and humerus_right.ply): the scan cuts her right forearm off, and both elbows then keep one
      humerus-to-forearm relation (the export re-poses each forearm about its elbow, so her CT forearm's angle never
      reaches the product). The check: the shipped right humerus, which carries the group's elbow, ends within
      ELBOW_MM of her labelled one (`elbow_check`); the forearm's angle to her visible right forearm is recorded.

    Each bone is also fitted on its own (`fit_arm`), as QC only: limbs.json's `per_bone_qc` (not the shipped pose).

    Writes limbs.json, front and side pictures of each shipped arm over the CT of that arm's bone
    (`limbs-<side>-<view>.png`), and one `<source_key>.ply` (RAS mm) for each bone of an arm that passed; PLYs of an
    earlier run are removed first. Raises LimbError, after writing the rest, if an arm fails its gate or check.
    """
    import nibabel as nib

    from female import qc
    from female.warp import load_bp3d

    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.ply"):
        old.unlink()
    ct, seg = nib.load(ct_path), nib.load(seg_path)
    if ct.shape != seg.shape or not np.allclose(ct.affine, seg.affine):
        raise LimbError("the CT and its labels must share one grid")
    affine = ct.affine
    hu, labels = np.asarray(ct.dataobj), np.asarray(seg.dataobj)
    view = scan_view(hu, affine)
    parts = arm_parts()
    humeri = {side: male_humerus_ids(side) for side in ("right", "left")}
    ids = sorted({i for p in parts.values() for i in p["ids"]} | {i for v in humeri.values() for i in v})
    files = load_bp3d(ids, bp3d_dir)
    meshes = {k: trimesh.util.concatenate([files[i] for i in p["ids"]]) for k, p in parts.items()}
    male_humeri = {side: trimesh.util.concatenate([files[i] for i in v]) for side, v in humeri.items()}

    masks: dict[str, np.ndarray] = {}
    qc_report: dict = {"note": "each bone fitted on its own (fit_chain): QC only, NOT the shipped pose", "sides": {}}
    qc_report["bones"] = {}
    for side in ("left", "right"):
        masks[side], _, rep = fit_arm(hu, labels, affine, side, meshes, parts, male_humeri[side], view)
        qc_report["sides"][side] = {"groups": rep["groups"], "unexplained": rep["unexplained"]}
        qc_report["bones"] |= _per_bone_qc(rep)
        n = sum(b["passed"] for b in rep["bones"].values())
        print(f"{side}, per-bone QC (not shipped): {n} of {len(rep['bones'])} bones within their gates")

    from totalsegmentator.map_to_binary import class_map

    label_ids = {n: i for i, n in class_map["total"].items()}
    humerus = _humerus(labels, "left", affine, label_ids, ndimage.find_objects(labels))
    his = _sample(male_humeri["left"], FIT_SAMPLES)
    size = _length(humerus) / _length(his)
    report: dict = {
        "shipped": "one rigid copy per arm of the male forearm and hand group (29 bones), in his arrangement, "
        "scaled, placed by its radius and ulna",
        "scale": {
            "value": round(size, 4),
            "measure": "her left humerus's length over the male left humerus's (her right one is cut off by the scan)",
            "her_mm": round(_length(humerus), 1),
            "his_mm": round(_length(his), 1),
        },
        "sides": {},
        "bones": {},
    }
    shipped: dict[str, trimesh.Trimesh] = {}
    left = {k: p for k, p in parts.items() if p["side"] == "left"}
    right = {k: p for k, p in parts.items() if p["side"] == "right"}
    template = {k: meshes[k] for k in left}
    pair = [k for k, p in left.items() if p["kind"] == "forearm"]
    starts = pair_starts(masks["left"], affine, humerus, _sample(_union(template, pair), FIT_SAMPLES), his, size)
    placed, rep = fit_rigid_group(template, pair, masks["left"], affine, starts, seen=view)
    shipped |= placed
    report["sides"]["left"] = {
        "placed": "fitted to her left forearm by its radius and ulna, from her two forearm shafts",
        "mask_voxels": int(masks["left"].sum()),
        **rep,
    }
    print(f"left arm: radius and ulna p95 {rep['p95_mm']} mm (gate {PAIR_P95_MM}, seen {rep['seen']})")

    by_role = {p["role"]: k for k, p in right.items()}
    pairs = {k: by_role[p["role"]] for k, p in left.items()}
    humeri_ply = {side: trimesh.load(ctbones_dir / f"humerus_{side}.ply", process=False) for side in ("left", "right")}
    mirrored, mirror_report = mirror_arm(placed, pairs, humeri_ply["left"], humeri_ply["right"])
    shipped |= mirrored
    elbow = elbow_check(humeri_ply["right"], _humerus_mesh(labels, "right", affine, label_ids))
    right_pair = [pairs[k] for k in pair]
    shipped_axis = _long_axis(np.vstack([mirrored[k].vertices for k in right_pair]))
    her_elbow = _elbow(_humerus(labels, "right", affine, label_ids, ndimage.find_objects(labels)))
    her_axis = _frame(np.vstack(_shafts(masks["right"], affine, her_elbow)[0]), her_elbow)[1]
    angle = float(np.degrees(np.arccos(min(1.0, abs(float(shipped_axis @ her_axis))))))
    report["sides"]["right"] = {
        "placed": "mirror of left arm (R17/R18)",
        "how": "the shipped left arm mirrored through the CT frame's x = 0, then moved by the rigid transform that "
        "ctbones.mirror_fit found for the right humerus (recovered exactly from the two humerus meshes)",
        "mask_voxels": int(masks["right"].sum()),
        "humerus_transform": mirror_report["transform"],
        "humerus_residual_mm": mirror_report["residual_mm"],
        "elbow_check": elbow,
        "forearm_angle_vs_her_visible_right_forearm_deg": round(angle, 1),
        "passed": elbow["passed"],
    }
    verdict = "passes" if elbow["passed"] else "FAILS"
    print(
        f"right arm (mirror of the left): elbow {elbow['distance_mm']} mm from hers (limit {ELBOW_MM}) {verdict}; "
        f"forearm {angle:.1f} deg from her visible right forearm"
    )

    for side, mine in (("left", left), ("right", right)):
        ok = report["sides"][side]["passed"]
        for k, p in mine.items():
            report["bones"][k] = {"side": side, "name": p["name"], "part_id": p["part_id"], "passed": ok}
        arm_ct, arm_affine = _arm_ct(hu, masks[side], affine)
        corners = nib.affines.apply_affine(arm_affine, [[0, 0, 0], np.array(arm_ct.shape) - 1])
        every = np.vstack([shipped[k].vertices for k in mine])
        bounds = np.array([np.minimum(corners.min(0), every.min(0)), np.maximum(corners.max(0), every.max(0))])
        drawn = [(shipped[k], _colour(mine[k], ok)) for k in mine]
        alone = [(shipped[k], _colour(mine[k], True)) for k in mine]
        titles = ("CT, this arm's bone", f"shipped arm over it ({'passes' if ok else 'fails'})", "shipped arm")
        for v in ("front", "side"):
            path = out_dir / f"limbs-{side}-{v}.png"
            qc.compare(arm_ct, arm_affine, v, bounds, drawn, alone, path, titles=titles, window=QC_WINDOW_HU)
    report["failed"] = [k for k, b in report["bones"].items() if not b["passed"]]
    report["per_bone_qc"] = qc_report
    write_outputs(out_dir, shipped, report)
    print(f"{len(shipped) - len(report['failed'])} bones -> {out_dir}")
    failed = [side for side, r in report["sides"].items() if not r["passed"]]
    if failed:
        raise LimbError(f"the {' and '.join(failed)} arm fails its gate or check: no PLYs for it")
    return report
