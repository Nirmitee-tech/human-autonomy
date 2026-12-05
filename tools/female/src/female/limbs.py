"""The female forearms and hands: one rigid, scaled copy of the male BodyParts3D forearm and hand per arm.

She lies with her arms at her sides, her hands resting on the front of her thighs and her fingers curled; the male
template stands with palms forward and its fingers straight. What ships (`run`) keeps his arrangement: each arm is
one copy of his 29 bones, scaled by her humerus over his. The left is placed by its radius and ulna on her left
forearm (`fit_rigid_group`) and seated at its elbow (`seat_elbow`); the right, which the scan cuts off, is the
left's mirror moved as her right humerus was (`mirror_arm`). The export re-poses each forearm about its elbow.

Each bone is also fitted on its own to her CT (`fit_arm`, with `female.chain.fit_chain`), as QC only.
"""

from __future__ import annotations

import csv
import json
from collections.abc import Mapping, Sequence
from pathlib import Path

import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.chain import BONE_POINTS, OWN_TRIM, PLACE_ROUNDS, _fit_bone, _in_view, _long_axis, _near, _target, fit_chain
from female.ctbones import FACE, surface
from female.frames import _apply, icp, kabsch
from female.warp import (
    FIT_SAMPLES,
    OUTER_DENSITY,
    SURFACE_DENSITY,
    TOOLS,
    _dense,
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

# --- the shipped arm ---
CARPAL_P95_MM = 3.5  # the carpals merge into one clump in the CT
QC_WINDOW_HU = (200.0, 1600.0)  # hand bones are thin: a lower window than the skull's
PAIR_P95_MM = 5.0  # the shipped arm's radius and ulna to her bone, p95 (her wrist merges with the carpals; the
# right forearm is cut off by the scan and streaked)
MIRROR_RESIDUAL_MM = 1e-3  # the right humerus must be the mirrored left one moved rigidly, to this (PLY precision)
ELBOW_MM = 15.0  # the mirrored right arm's check: the shipped right humerus ends this close to her labelled one
DISTAL_MM = 20.0  # a humerus's distal end: the middle of its surface's last this many mm along its long axis
SEAT_MAX_MM = 15.0  # seating the elbow moves the arm group at most this far
SEAT_STEPS_MM = ((2.0, 16.0), (0.5, 2.0), (0.125, 0.5), (0.03125, 0.125))  # search grids: (step, half width)
SEAT_DENSITY = 1.0  # surface samples per mm^2 while searching
SEAT_PULL = 1e-3  # 1/mm^2: among seats that meet the gaps alike, the shortest move wins
ELBOW_GAP_TOL_MM = 2.0  # the elbow gate: each forearm bone's gap to the humerus within this of the template's
ELBOW_DEPTH_MM = 1.0  # and no forearm point more than this inside the humerus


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


class _SignedDistance:
    """Signed distance (mm) to a closed mesh with outward faces: the distance to the nearest of dense samples on its
    surface, negative where the point lies behind that sample's face (inside the mesh). The sign is the face's normal
    at the nearest surface point, so it holds in hollows (the elbow's fossae) as well as on bulges."""

    def __init__(self, mesh: trimesh.Trimesh, density: float = SURFACE_DENSITY):
        count = int(np.clip(mesh.area * density, 20000, 4_000_000))
        points, faces = trimesh.sample.sample_surface(mesh, count, seed=9)
        self.points, self.normals = np.asarray(points), mesh.face_normals[faces]
        self.tree = cKDTree(self.points)

    def __call__(self, points: np.ndarray) -> np.ndarray:
        d, i = self.tree.query(points)
        inside = ((points - self.points[i]) * self.normals[i]).sum(1) < 0
        return np.where(inside, -d, d)


def _forearm_points(mesh: trimesh.Trimesh, density: float = SURFACE_DENSITY) -> np.ndarray:
    return np.vstack([mesh.vertices, _dense(mesh, density, seed=10)])


def elbow_gaps(humerus: trimesh.Trimesh, bones: Mapping[str, trimesh.Trimesh]) -> dict[str, dict]:
    """Per forearm bone (`bones`: e.g. radius and ulna): its gap to the humerus (mm), the least signed distance of its
    vertices and dense surface points to the humerus (`_SignedDistance`; negative where it reaches inside), and how
    deep it reaches inside (0 if not)."""
    sd = _SignedDistance(humerus)
    out = {}
    for key, mesh in bones.items():
        gap = float(sd(_forearm_points(mesh)).min())
        out[key] = {"gap_mm": round(gap, 3), "depth_mm": round(max(0.0, -gap), 3)}
    return out


def elbow_targets(humerus: trimesh.Trimesh, radius: trimesh.Trimesh, ulna: trimesh.Trimesh, scale: float) -> dict:
    """The gaps (mm) the male template keeps at the elbow (`elbow_gaps` of his humerus, radius and ulna, in his own
    arrangement), at her `scale`."""
    gaps = elbow_gaps(humerus, {"radius": radius, "ulna": ulna})
    return {key: round(g["gap_mm"] * scale, 3) for key, g in gaps.items()}


def elbow_gate(gaps: Mapping[str, dict], targets: Mapping[str, float]) -> dict:
    """The elbow gate: each forearm bone's gap within ELBOW_GAP_TOL_MM of its target, and none reaching more than
    ELBOW_DEPTH_MM inside the humerus."""
    off = {k: round(abs(gaps[k]["gap_mm"] - targets[k]), 3) for k in targets}
    deepest = max(gaps[k]["depth_mm"] for k in targets)
    passed = all(v <= ELBOW_GAP_TOL_MM for v in off.values()) and deepest <= ELBOW_DEPTH_MM
    return {
        "targets_mm": dict(targets),
        "gaps": {k: dict(gaps[k]) for k in targets},
        "off_target_mm": off,
        "tolerance_mm": ELBOW_GAP_TOL_MM,
        "max_depth_mm": ELBOW_DEPTH_MM,
        "passed": bool(passed),
    }


def seat_elbow(
    group: Mapping[str, trimesh.Trimesh],
    radius: str,
    ulna: str,
    humerus: trimesh.Trimesh,
    targets: Mapping[str, float],
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Seat a placed arm group at its elbow: the translation of the whole group, at most SEAT_MAX_MM, that brings the
    `radius` and `ulna` bones' gaps to the humerus (`elbow_gaps`) to their `targets` (`elbow_targets`). Nothing else
    fixes how far along her forearm a fit of the pair lies where it merges with her wrist, and an open elbow does
    not survive the re-pose about it. Searched on grids of SEAT_STEPS_MM, each about the last best, with surfaces
    sampled at SEAT_DENSITY, the cost the squared misses plus a small pull to the shortest move; the gaps reported
    and gated are then measured in full (`elbow_gaps`). Returns the seated group and a report: the translation,
    the gaps before and after, and the gate (`elbow_gate`) after."""
    sd = _SignedDistance(humerus, SEAT_DENSITY)
    pts = {}
    for key, name in (("radius", radius), ("ulna", ulna)):
        p = _forearm_points(group[name], SEAT_DENSITY)
        s = sd(p)
        pts[key] = p[s <= s.min() + 2 * SEAT_MAX_MM]  # sd is 1-Lipschitz: no other point can be nearest after a seat

    def gaps(t: np.ndarray) -> dict[str, float]:
        return {k: float(sd(p + t).min()) if len(p) else np.inf for k, p in pts.items()}

    def cost(t: np.ndarray) -> float:
        g = gaps(t)
        return sum((g[k] - targets[k]) ** 2 for k in targets) + SEAT_PULL * float(t @ t)

    best = np.zeros(3)
    for step, half in SEAT_STEPS_MM:
        axis = np.arange(-half, half + step / 2, step)
        grid = best + np.stack(np.meshgrid(axis, axis, axis, indexing="ij"), -1).reshape(-1, 3)
        grid = grid[np.linalg.norm(grid, axis=1) <= SEAT_MAX_MM]
        best = min(grid, key=cost)
    seated = {k: trimesh.Trimesh(m.vertices + best, m.faces.copy(), process=False) for k, m in group.items()}
    names = {"radius": radius, "ulna": ulna}
    before = elbow_gaps(humerus, {k: group[n] for k, n in names.items()})
    after = elbow_gaps(humerus, {k: seated[n] for k, n in names.items()})
    gate = elbow_gate(after, targets)
    report = {
        "translation_mm": np.round(best, 3).tolist(),
        "moved_mm": round(float(np.linalg.norm(best)), 3),
        "limit_mm": SEAT_MAX_MM,
        "before": before,
        "after": after,
        "gate": gate,
        "passed": gate["passed"],
    }
    return seated, report


def arm_verdicts(left: Mapping[str, bool], right: Mapping[str, bool]) -> dict[str, bool]:
    """Which arms ship: the left if all its checks pass (`left`: name -> passed); the right, the left's mirror, only
    if the left ships and all its own checks pass."""
    ok = all(left.values())
    return {"left": ok, "right": ok and all(right.values())}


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
    mask: np.ndarray,
    names: Mapping[int, str] | None = None,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Fit one arm's male forearm and hand bones (`meshes`, `parts`: `arm_parts`) to her CT (`hu`, `labels`, as for
    `arm_bone_mask`; `view`: `scan_view`; `mask`: the arm's bone, `arm_bone_mask`). Two groups (`fit_chain`): the forearm, each bone started on each of her
    two forearm shafts (`forearm_starts`), then the hand, from the fitted radius, placed by its palm (carpals and
    metacarpals: the fingers curl). The carpals' gate is CARPAL_P95_MM.
    Returns the fitted bones and `fit_chain`'s report."""
    if names is None:
        from totalsegmentator.map_to_binary import class_map

        names = class_map["total"]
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
    return fit_chain(template, mask, affine, order, parents, gates, seen=view, starts=starts, groups=groups, rigid=palm)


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


def _gap_text(gaps: Mapping[str, dict]) -> str:
    return ", ".join(f"{k} {g['gap_mm']:.2f}" for k, g in gaps.items())


def _per_bone_qc(rep: dict) -> dict:
    """`fit_arm`'s per-bone report, cut down for limbs.json: each bone's distances and gate, without its pose."""
    keep = ("start", "joint_shift_mm", "behind_joint_mm", "p95_mm", "gate_mm", "passed", "bone_to_ct", "ct_to_bone")
    return {k: {f: b[f] for f in keep} | {"seen": b["seen"]} for k, b in rep["bones"].items()}


def run(ct_path: Path, seg_path: Path, bp3d_dir: Path, out_dir: Path, ctbones_dir: Path) -> dict:
    """The female forearms and hands from the male BodyParts3D ones, one rigid copy per arm.

    Each arm (radius, ulna, 8 carpals, 5 metacarpals, 14 phalanges) ships as one copy of the male group, in his own
    arrangement (straight fingers; the export re-poses the limbs to the male stance anyway), scaled by her left
    humerus's length over his (her right humerus is cut off by the scan).
    - The left is placed by its radius and ulna (`fit_rigid_group`, from `pair_starts`) on her left forearm (the
      pair gate: p95 at most PAIR_P95_MM), then seated at its elbow on `ctbones_dir`'s humerus_left.ply
      (`seat_elbow`, to the male's elbow gaps, `elbow_targets`; the elbow gate).
    - The right is the seated left mirrored, moved as her right humerus was (`mirror_arm`, with humerus_left.ply and
      humerus_right.ply): the scan cuts her right forearm off, and both elbows keep one humerus-to-forearm relation
      (the export re-poses each forearm about its elbow, so her CT forearm's angle never reaches the product). Its
      checks: the shipped right humerus ends within ELBOW_MM of her labelled one (`elbow_check`), and its own elbow
      gaps pass the elbow gate; the forearm's angle to her visible right forearm is recorded.
    - The right ships only with the left (`arm_verdicts`).

    Writes limbs.json, front and side pictures of each shipped arm over the CT of that arm's bone
    (`limbs-<side>-<view>.png`), and one `<source_key>.ply` (RAS mm) for each bone of an arm that ships; PLYs of an
    earlier run are removed first. Only then is each bone also fitted on its own (`fit_arm`), as QC (limbs.json's
    `per_bone_qc`, not the shipped pose). Raises LimbError, after writing the rest, if an arm fails.
    """
    import nibabel as nib
    from totalsegmentator.map_to_binary import class_map

    from female import qc
    from female.warp import load_bp3d

    humeri_ply = {side: trimesh.load(ctbones_dir / f"humerus_{side}.ply", process=False) for side in ("left", "right")}
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.ply"):  # nothing of an earlier run is left to pass for this one's
        old.unlink()
    ct, seg = nib.load(ct_path), nib.load(seg_path)
    if ct.shape != seg.shape or not np.allclose(ct.affine, seg.affine):
        raise LimbError("the CT and its labels must share one grid")
    affine = ct.affine
    hu, labels = np.asarray(ct.dataobj), np.asarray(seg.dataobj)
    names = class_map["total"]
    label_ids = {n: i for i, n in names.items()}
    view = scan_view(hu, affine)
    masks = {side: arm_bone_mask(hu, labels, side, affine, names) for side in ("left", "right")}
    parts = arm_parts()
    humeri = {side: male_humerus_ids(side) for side in ("right", "left")}
    ids = sorted({i for p in parts.values() for i in p["ids"]} | {i for v in humeri.values() for i in v})
    files = load_bp3d(ids, bp3d_dir)
    meshes = {k: trimesh.util.concatenate([files[i] for i in p["ids"]]) for k, p in parts.items()}
    male_humeri = {side: trimesh.util.concatenate([files[i] for i in v]) for side, v in humeri.items()}

    humerus = _humerus(labels, "left", affine, label_ids, ndimage.find_objects(labels))
    his = _sample(male_humeri["left"], FIT_SAMPLES)
    size = _length(humerus) / _length(his)
    report: dict = {
        "shipped": "one rigid copy per arm of the male forearm and hand group (29 bones), in his arrangement, "
        "scaled; the left placed by its radius and ulna and seated at its elbow, the right its mirror",
        "scale": {
            "value": round(size, 4),
            "measure": "her left humerus's length over the male left humerus's (her right one is cut off by the scan)",
            "her_mm": round(_length(humerus), 1),
            "his_mm": round(_length(his), 1),
        },
        "sides": {},
        "bones": {},
    }
    left = {k: p for k, p in parts.items() if p["side"] == "left"}
    right = {k: p for k, p in parts.items() if p["side"] == "right"}
    role = {p["role"]: k for k, p in left.items()}
    template = {k: meshes[k] for k in left}
    pair = [role["radius"], role["ulna"]]
    starts = pair_starts(masks["left"], affine, humerus, _sample(_union(template, pair), FIT_SAMPLES), his, size)
    placed, rep = fit_rigid_group(template, pair, masks["left"], affine, starts, seen=view)
    targets = elbow_targets(male_humeri["left"], meshes[role["radius"]], meshes[role["ulna"]], size)
    seated, seat = seat_elbow(placed, role["radius"], role["ulna"], humeri_ply["left"], targets)
    report["sides"]["left"] = {
        "placed": "fitted to her left forearm by its radius and ulna, from her two forearm shafts (the pair gate), "
        "then seated at its elbow on humerus_left.ply (the elbow gate)",
        "mask_voxels": int(masks["left"].sum()),
        **rep,
        "elbow_targets_mm": {"from": "the male BodyParts3D humerus, radius and ulna, times the scale", **targets},
        "elbow_seat": seat,
    }
    print(
        f"left arm: radius and ulna p95 {rep['p95_mm']} mm (gate {PAIR_P95_MM}, seen {rep['seen']}); seated by "
        f"{seat['moved_mm']} mm: gaps {_gap_text(seat['before'])} -> {_gap_text(seat['after'])} mm "
        f"(targets {targets['radius']}, {targets['ulna']})"
    )

    by_role = {p["role"]: k for k, p in right.items()}
    pairs = {k: by_role[p["role"]] for k, p in left.items()}
    mirrored, mirror_report = mirror_arm(seated, pairs, humeri_ply["left"], humeri_ply["right"])
    elbow = elbow_check(humeri_ply["right"], _humerus_mesh(labels, "right", affine, label_ids))
    right_pair = [pairs[k] for k in pair]
    right_gaps = elbow_gaps(humeri_ply["right"], {"radius": mirrored[right_pair[0]], "ulna": mirrored[right_pair[1]]})
    right_gate = elbow_gate(right_gaps, targets)
    shipped_axis = _long_axis(np.vstack([mirrored[k].vertices for k in right_pair]))
    her_elbow = _elbow(_humerus(labels, "right", affine, label_ids, ndimage.find_objects(labels)))
    her_axis = _frame(np.vstack(_shafts(masks["right"], affine, her_elbow)[0]), her_elbow)[1]
    angle = float(np.degrees(np.arccos(min(1.0, abs(float(shipped_axis @ her_axis))))))
    verdicts = arm_verdicts(
        {"pair": rep["passed"], "elbow": seat["passed"]},
        {"elbow_check": elbow["passed"], "elbow": right_gate["passed"]},
    )
    report["sides"]["left"]["passed"] = verdicts["left"]
    report["sides"]["right"] = {
        "placed": "mirror of left arm (R17/R18)",
        "how": "the shipped (seated) left arm mirrored through the CT frame's x = 0, then moved by the rigid transform "
        "that ctbones.mirror_fit found for the right humerus (recovered exactly from the two humerus meshes)",
        "mask_voxels": int(masks["right"].sum()),
        "humerus_transform": mirror_report["transform"],
        "humerus_residual_mm": mirror_report["residual_mm"],
        "elbow_check": elbow,
        "elbow_gate": right_gate,
        "forearm_angle_vs_her_visible_right_forearm_deg": round(angle, 1),
        "passed": verdicts["right"],
    }
    print(
        f"right arm (mirror of the left): elbow {elbow['distance_mm']} mm from hers (limit {ELBOW_MM}); gaps "
        f"{_gap_text(right_gaps)} mm; forearm {angle:.1f} deg from her visible right forearm"
    )

    shipped = {**seated, **mirrored}
    mirrored_from = {v: k for k, v in pairs.items()}
    for side, mine in (("left", left), ("right", right)):
        ok = verdicts[side]
        print(f"{side} arm {'ships' if ok else 'FAILS'}")
        for k, p in mine.items():
            mesh = (
                f"male {k}"
                if side == "left"
                else f"male {mirrored_from[k]} ({left[mirrored_from[k]]['name']}), mirrored"
            )
            report["bones"][k] = {"side": side, "name": p["name"], "part_id": p["part_id"], "mesh": mesh, "passed": ok}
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
    write_outputs(out_dir, shipped, report)
    print(f"{len(shipped) - len(report['failed'])} bones -> {out_dir}")

    # QC only, after the shipped arms are written: each bone fitted on its own
    qc_report: dict = {"note": "each bone fitted on its own (fit_chain): QC only, NOT the shipped pose"}
    qc_report |= {"sides": {}, "bones": {}}
    for side in ("left", "right"):
        _, rep = fit_arm(hu, labels, affine, side, meshes, parts, male_humeri[side], view, masks[side], names)
        qc_report["sides"][side] = {"groups": rep["groups"], "unexplained": rep["unexplained"]}
        qc_report["bones"] |= _per_bone_qc(rep)
        n = sum(b["passed"] for b in rep["bones"].values())
        print(f"{side}, per-bone QC (not shipped): {n} of {len(rep['bones'])} bones within their gates")
    report["per_bone_qc"] = qc_report
    (out_dir / "limbs.json").write_text(json.dumps(report, indent=1))
    failed = [side for side, ok in verdicts.items() if not ok]
    if failed:
        raise LimbError(f"the {' and '.join(failed)} arm fails its gate or check: no PLYs for it")
    return report
