import json

import nibabel as nib
import numpy as np
import pytest
import trimesh
from scipy.spatial.transform import Rotation
from shapes import blob, box, moved

from female import joints, limbs
from female.ctbones import surface
from female.frames import _apply

# CT-like grid: x and y run backwards (patient right at low i), anisotropic voxels
AFFINE = np.array([[-0.9375, 0, 0, 61.0], [0, -0.9375, 0, 20.0], [0, 0, -1.0, 0.0], [0, 0, 0, 1]])
NAMES = {1: "humerus_right", 2: "humerus_left", 3: "hip_right", 4: "sacrum"}
CUT = (-35, -15)  # S range of the slices where the scan's edge cuts through her right arm


# --- the arm's bone mask -------------------------------------------------------------------------------------------


def _world(shape, affine):
    """RAS mm of every voxel centre, as three arrays of `shape`."""
    ijk = np.stack(np.meshgrid(*[np.arange(n) for n in shape], indexing="ij"), -1)
    return np.moveaxis(nib.affines.apply_affine(affine, ijk), -1, 0)


def _in(world, x, y, z):
    X, Y, Z = world
    return (x[0] <= X) & (X <= x[1]) & (y[0] <= Y) & (Y <= y[1]) & (z[0] <= Z) & (Z <= z[1])


def _arms():
    """CT and labels of two arms hanging beside a pelvis, all in RAS mm. Returns ct, labels and the voxels that
    are each arm's forearm and hand bones (labelled or not)."""
    shape = (131, 48, 172)  # R 61 .. -61, A 20 .. -24, S 0 .. -171
    W = _world(shape, AFFINE)
    ct = np.full(shape, -1000, np.int16)  # air
    ct[_in(W, (-50, 50), (-15, 12), (-999, 0))] = 40  # her body, clear of the scan's edges
    ct[_in(W, (50, 99), (-10, 10), CUT)] = 40  # except where her right arm runs out of the scan
    labels = np.zeros(shape, np.int16)
    mid = (-3, 3)

    def bone(where, hu=1200, label=0):
        ct[where] = hu
        labels[where] = label

    bone(_in(W, (24, 30), mid, (-40, -5)), label=1)  # right humerus: the elbow is at S = -40
    forearm = _in(W, (33, 36), mid, (-120, -25))  # starts beside the humerus, 15 mm above the elbow
    hand = [_in(W, (30, 36), mid, (-133 - 13 * n, -124 - 13 * n)) for n in range(3)]  # 4 mm joint gaps
    for piece in [forearm, *hand]:
        bone(piece)
    bone(hand[1], label=4)  # a hand bone that TotalSegmentator calls sacrum
    bone(_in(W, (-8, 8), (-14, -8), (-160, -110)), label=4)  # the sacrum itself
    bone(_in(W, (14, 24), mid, (-150, -120)), label=3)  # the hip, 7 mm from the hand
    bone(_in(W, (24.1, 25.5), mid, (-150, -120)), hu=900)  # its unlabelled rim, under 6 mm from the hand
    bone(_in(W, (10, 12), (8, 10), (-60, -58)), hu=600)  # a calcified vessel, far from the arm
    bone(_in(W, (41.5, 58), mid, (-30, -24)), hu=500)  # streaks, where the scan cuts her off; 5.5 mm from the forearm
    bone(_in(W, (10, 31), (-0.4, 0.5), (-80, -80)), hu=1500)  # a wire, one voxel thin, 2 mm from the forearm
    bone(_in(W, (-30, -24), mid, (-40, -5)), label=2)  # left humerus
    left = _in(W, (-36, -30), mid, (-120, -43))
    bone(left)
    right = forearm | hand[0] | hand[1] | hand[2]
    return ct, labels, right, left


def test_scan_view_drops_the_streaks_where_the_scan_cuts_her_off():
    ct, *_ = _arms()
    view = limbs.scan_view(ct, AFFINE)
    X, _, Z = _world(ct.shape, AFFINE)
    cut = (CUT[0] <= Z) & (Z <= CUT[1])
    assert not view[cut & (X > 61 - limbs.STREAK_MM)].any()
    assert view[cut & (X < 61 - limbs.STREAK_MM)].all()
    assert view[~cut].all()


def test_arm_bone_mask_keeps_forearm_and_hand():
    ct, labels, right, left = _arms()
    mask = limbs.arm_bone_mask(ct, labels, "right", AFFINE, NAMES)
    assert (mask == right).all(), (int((mask & ~right).sum()), int((right & ~mask).sum()))
    mask = limbs.arm_bone_mask(ct, labels, "left", AFFINE, NAMES)
    assert (mask == left).all()


def _rod(a, b, radius, n=4000, seed=0):
    """Points filling a rod from `a` to `b`."""
    rng = np.random.default_rng(seed)
    t = rng.uniform(0, 1, (n, 1))
    a, b = np.asarray(a, float), np.asarray(b, float)
    u = (b - a) / np.linalg.norm(b - a)
    e1 = np.cross(u, [1.0, 0, 0] if abs(u[0]) < 0.9 else [0, 1.0, 0])
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(u, e1)
    r, phi = radius * np.sqrt(rng.uniform(0, 1, n)), rng.uniform(0, 2 * np.pi, n)
    return a + t * (b - a) + (r * np.cos(phi))[:, None] * e1 + (r * np.sin(phi))[:, None] * e2


def test_forearm_starts_put_each_bone_on_each_shaft():
    affine = np.diag([-1.0, -1.0, -1.0, 1.0])
    affine[:3, 3] = [60, 60, 0]
    elbow = np.array([0.0, 0, -10])
    u = np.array([0.0, np.sin(0.5), -np.cos(0.5)])  # her forearm runs forwards and down
    shafts = [elbow + [8, 0, 0], elbow + [-8, 0, 0]]
    mask = np.zeros((120, 120, 230), bool)
    for start in shafts:
        ijk = np.rint(_apply(_rod(start + 10 * u, start + 190 * u, 4, 40000), np.linalg.inv(affine))).astype(int)
        mask[tuple(ijk.T)] = True
    humerus = _rod([0, 0, 280], [0, 0, -10], 10)  # her humerus: 290 mm, its lowest point at the elbow
    male_humerus = _rod([100, 0, 330], [100, 0, 10], 10)  # his: 320 mm long, elsewhere, his forearm hanging down
    bones = {"radius": _rod([109, 0, 0], [109, 0, -220], 5), "ulna": _rod([91, 0, 10], [91, 0, -220], 6)}
    starts = limbs.forearm_starts(mask, affine, humerus, bones, male_humerus)
    assert {k: len(v) for k, v in starts.items()} == {"radius": 24, "ulna": 24}
    for key, points in bones.items():
        on = []
        for T in starts[key]:
            assert abs(np.cbrt(np.linalg.det(T[:3, :3])) - 290 / 320) < 0.02  # her size, by her humerus
            moved = _apply(points, T)
            assert abs(np.linalg.svd(moved - moved.mean(0))[2][0] @ u) > 0.999  # along her forearm
            off = [np.linalg.norm(np.cross(moved.mean(0) - shaft, u)) for shaft in shafts]
            assert min(off) < 1.0, (key, off)  # its axis on one of her shafts' axes
            on.append(int(np.argmin(off)))
        assert sorted(on) == [0] * 12 + [1] * 12  # on each of them, turned 12 ways


# --- the shipped arm: one rigid copy of the male group, placed by its radius and ulna ---------------------------------

# Two long bones side by side and two hand bones below them: (top tip, (length, rx, ry)) along -z, each an elliptic
# capsule with a knob off to one side near its top, so the group is chiral (its mirror image is another group).
GROUP = {
    "radius": ((9.0, 0.0, 0.0), (100.0, 6.0, 4.5)),
    "ulna": ((-9.0, 0.0, 10.0), (112.0, 5.0, 4.0)),
    "carpus": ((0.0, 0.0, -104.0), (22.0, 12.0, 6.0)),
    "finger": ((5.0, 2.0, -128.0), (40.0, 5.0, 4.0)),
}
PAIR = ["radius", "ulna"]


def _part_inside(points, key, group=GROUP):
    top, (length, rx, ry) = group[key]
    p = points - top
    zc = np.clip(p[:, 2], -(length - ry), -ry)
    core = (p[:, 0] / rx) ** 2 + (p[:, 1] / ry) ** 2 + ((p[:, 2] - zc) / ry) ** 2 <= 1
    return core | (np.linalg.norm(p - [0.7 * rx, 0.7 * ry, -ry - 6], axis=1) <= 2.4)


def _group_template(group=GROUP):
    out = {}
    for key, (top, (length, rx, _)) in group.items():
        lo = np.array(top) - [rx + 5, rx + 5, length + 4]
        shape = (np.array([2 * rx + 10, 2 * rx + 10, length + 8]) / 0.5).astype(int)
        affine = np.diag([0.5, 0.5, 0.5, 1.0])
        affine[:3, 3] = lo
        inside = _part_inside(nib.affines.apply_affine(affine, np.argwhere(np.ones(shape, bool))), key, group)
        out[key] = surface(inside.reshape(shape), affine)
    return out


def _mirrored(meshes):
    """The mirror image (x -> -x) of each mesh, faces turned so that they still face out."""
    return {k: trimesh.Trimesh(m.vertices * [-1, 1, 1], m.faces[:, ::-1], process=False) for k, m in meshes.items()}


def _group_target(pose, group=GROUP, mirrored=False):
    """A CT-like mask of the group (or of its mirror image) placed by `pose` (template -> CT), and its affine."""
    corners = np.array([[x, y, z] for x in (-25, 25) for y in (-15, 15) for z in (15, -175)], float)
    world = _apply(corners, pose)
    lo, hi = world.min(0) - 6, world.max(0) + 6
    affine = np.diag([-0.9375, -0.9375, -1.0, 1.0])
    affine[:3, 3] = hi
    shape = np.ceil((hi - lo) / [0.9375, 0.9375, 1.0]).astype(int)
    pts = _apply(nib.affines.apply_affine(affine, np.argwhere(np.ones(shape, bool))), np.linalg.inv(pose))
    if mirrored:
        pts = pts * [-1, 1, 1]
    mask = np.zeros(len(pts), bool)
    for key in group:
        mask |= _part_inside(pts, key, group)
    return mask.reshape(shape), affine


def _pose(scale, rotvec_deg, shift):
    T = np.eye(4)
    T[:3, :3] = scale * Rotation.from_rotvec(np.deg2rad(rotvec_deg)).as_matrix()
    T[:3, 3] = shift
    return T


LEFT = _pose(0.95, [20.0, -10.0, 35.0], [-180.0, 30.0, -600.0])  # her left arm, as the template is to it


def _nudge(pose, rotvec_deg, shift):
    """`pose`, then turned about where it puts the template's middle and shifted."""
    centre = _apply(np.array([[0.0, 0, -70]]), pose)[0]
    T = _pose(1.0, rotvec_deg, shift)
    T[:3, 3] += centre - T[:3, :3] @ centre
    return T @ pose


def _rms(out, template, pose):
    return {
        k: float(np.sqrt(((out[k].vertices - _apply(m.vertices, pose)) ** 2).sum(1).mean()))
        for k, m in template.items()
    }


def test_shipped_group_is_one_rigid_copy_placed_by_its_pair():
    template = _group_template()
    mask, affine = _group_target(LEFT)
    start = _nudge(LEFT, [6.0, 0, 0], [5.0, -3.0, 2.0])  # 6 degrees and 6 mm off, at her size
    out, report = limbs.fit_rigid_group(template, PAIR, mask, affine, [start])
    assert max(_rms(out, template, LEFT).values()) < 1.0  # every bone, hand too, where the pair puts it
    scale = report["scale"]
    centres = {k: m.vertices.mean(0) for k, m in template.items()}
    for a in template:  # rigid: the template's own arrangement, only scaled
        assert np.array_equal(out[a].faces, template[a].faces)
        for b in template:
            d0 = np.linalg.norm(centres[a] - centres[b])
            assert abs(np.linalg.norm(out[a].vertices.mean(0) - out[b].vertices.mean(0)) - scale * d0) < 1e-6
    assert abs(scale - 0.95) < 1e-9  # the start's size is kept
    assert report["passed"] and report["p95_mm"] < 1.5


def test_rigid_group_is_fitted_and_judged_on_what_the_scan_saw():
    """The other arm (the group's mirror image), placed by its pair with the scan missing the pair's top, from a start
    turned 5 degrees and set 6 mm aside."""
    left = _group_template()
    right = _mirrored(left)
    mirror = np.diag([-1.0, 1.0, 1.0, 1.0])
    start = mirror @ LEFT @ mirror
    axis = start[:3, :3] @ [0, 0, -1.0]
    axis /= np.linalg.norm(axis)
    across = np.cross(axis, [0, 1.0, 0])
    truth = _nudge(start, 5 * across / np.linalg.norm(across), 6 * np.cross(axis, [1.0, 0, 0]))
    mask, affine = _group_target(truth, mirrored=True)
    S = nib.affines.apply_affine(affine, np.argwhere(np.ones(mask.shape, bool)))[:, 2].reshape(mask.shape)
    seen = S <= _apply(np.array([[0.0, 0, -35]]), truth)[0, 2]
    out, report = limbs.fit_rigid_group(right, PAIR, mask & seen, affine, [start], seen=seen)
    assert max(_rms(out, right, truth).values()) < 1.0
    assert report["seen"] < 0.9 and report["passed"]


def test_pair_gate_can_fail():
    short = {k: (top, (length * 0.7, rx, ry)) for k, (top, (length, rx, ry)) in GROUP.items()}  # her pair 30% shorter
    mask, affine = _group_target(LEFT, short)
    _, report = limbs.fit_rigid_group(_group_template(), PAIR, mask, affine, [LEFT])
    assert not report["passed"] and report["p95_mm"] > limbs.PAIR_P95_MM


def test_right_arm_is_the_mirrored_left_moved_as_the_humerus():
    left_humerus = moved(blob(), _pose(1.0, [0, 0, 0], [-150.0, 0, -400.0]))
    H = _pose(1.0, [3.0, -5.0, 8.0], [4.0, -6.0, 10.0])  # how ctbones.mirror_fit moved the mirrored left humerus
    right_humerus = trimesh.Trimesh(_apply(left_humerus.vertices * [-1, 1, 1], H), left_humerus.faces[:, ::-1])
    left = {"left radius": box([8, 8, 60], [-160, 0, -500]), "left thumb": box([4, 4, 20], [-170, 20, -590])}
    pairs = {"left radius": "right radius", "left thumb": "right thumb"}
    right, report = limbs.mirror_arm(left, pairs, left_humerus, right_humerus)
    assert sorted(right) == ["right radius", "right thumb"]
    for l, r in pairs.items():  # vertex for vertex: the mirrored left, moved as the humerus was
        assert np.allclose(right[r].vertices, _apply(left[l].vertices * [-1, 1, 1], H), rtol=0, atol=1e-9)
        assert np.array_equal(right[r].faces, left[l].faces[:, ::-1])  # still facing out
    assert np.allclose(report["transform"], H, atol=1e-9) and report["residual_mm"] < 1e-6
    bent = right_humerus.copy()
    bent.vertices[:, 2] *= 1.01  # not the mirrored left humerus moved rigidly
    with pytest.raises(limbs.LimbError, match="humer"):
        limbs.mirror_arm(left, pairs, left_humerus, bent)


def test_humerus_mesh_is_her_labelled_humerus():
    _, labels, _, _ = _arms()
    mesh = limbs._humerus_mesh(labels, "right", AFFINE, {n: i for i, n in NAMES.items()})
    assert np.allclose(mesh.bounds, [[24, -3, -40], [30, 3, -5]], atol=1.2)  # the right humerus's box, in RAS mm


def test_elbow_check_passes_on_her_elbow_and_fails_off_it():
    shipped = trimesh.creation.cylinder(radius=11, height=300, sections=32)  # along z: the elbow end at S = -570
    shipped.apply_translation([210.0, -60.0, -420.0])
    hers = shipped.copy()  # her labelled humerus, meshed: here the same bone
    report = limbs.elbow_check(shipped, hers)
    assert report["passed"] and report["distance_mm"] < 0.5
    assert abs(report["label_end_mm"][2] - (-570 + 7.8)) < 1.0  # the middle of its last 20 mm (the cap included)
    report = limbs.elbow_check(shipped, hers.copy().apply_translation([0, 0, -18.0]))  # her elbow 18 mm lower
    assert not report["passed"] and report["distance_mm"] > limbs.ELBOW_MM


def test_right_arm_ships_only_with_the_left(tmp_path):
    ok = {"pair": True, "elbow": True}
    assert limbs.arm_verdicts(ok, {"elbow_check": True, "elbow": True}) == {"left": True, "right": True}
    assert limbs.arm_verdicts(ok, {"elbow_check": False, "elbow": True}) == {"left": True, "right": False}
    verdict = limbs.arm_verdicts({"pair": False, "elbow": True}, {"elbow_check": True, "elbow": True})
    assert verdict == {"left": False, "right": False}  # the right is the left's mirror: no left, no right
    meshes = {"FJ0001": box([10, 10, 10], [-50, 0, 0]), "FJ0002": box([10, 10, 10], [50, 0, 0])}
    bones = {"FJ0001": {"passed": verdict["left"]}, "FJ0002": {"passed": verdict["right"]}}
    limbs.write_outputs(tmp_path, meshes, {"bones": bones, "failed": list(bones)})
    assert not list(tmp_path.glob("*.ply"))


def _elbow_model():
    """A humerus (round rod, its lower end at S = 0), an ulna under it 1 mm off and a radius beside it 3 mm off."""

    def rod(r, h, at):
        return trimesh.creation.cylinder(radius=r, height=h, sections=48).apply_translation(at)

    return rod(10, 200, [0, 0, 100.0]), {"radius": rod(5, 120, [18.0, 0, -58.0]), "ulna": rod(5, 120, [0, 0, -61.0])}


def test_seat_elbow_closes_the_elbow_to_the_template_gaps():
    humerus, pair = _elbow_model()
    targets = limbs.elbow_targets(humerus, pair["radius"], pair["ulna"], scale=1.0)
    assert abs(targets["radius"] - 3.0) < 0.3 and abs(targets["ulna"] - 1.0) < 0.3
    hand = box([20, 10, 10], [5, 0, -130])
    group = {k: m.copy().apply_translation([0, 0, -8.0]) for k, m in {**pair, "hand": hand}.items()}  # 8 mm down
    seated, report = limbs.seat_elbow(group, "radius", "ulna", humerus, targets)
    assert np.allclose(report["translation_mm"], [0, 0, 8.0], atol=1.0)
    for key in ("radius", "ulna"):
        assert abs(report["after"][key]["gap_mm"] - targets[key]) < 0.5
        assert report["before"][key]["gap_mm"] > targets[key] + 3
    assert report["passed"]
    shift = np.array(report["translation_mm"])
    for key, mesh in group.items():  # the whole group moves, as one
        assert np.allclose(seated[key].vertices, mesh.vertices + shift, atol=1e-3)  # (the report rounds to 1 um)


def test_elbow_gate_can_fail():
    humerus, pair = _elbow_model()
    targets = limbs.elbow_targets(humerus, pair["radius"], pair["ulna"], scale=1.0)
    group = {k: m.copy().apply_translation([0, 0, -30.0]) for k, m in pair.items()}  # beyond the 15 mm seat
    _, report = limbs.seat_elbow(group, "radius", "ulna", humerus, targets)
    assert not report["passed"] and np.linalg.norm(report["translation_mm"]) <= joints.SEAT_MAX_MM + 1e-6
    inside = {k: m.copy().apply_translation([0, 0, 4.0]) for k, m in pair.items()}  # the ulna 3 mm into the humerus
    gaps = limbs.elbow_gaps(humerus, inside)
    assert gaps["ulna"]["depth_mm"] > limbs.ELBOW_DEPTH_MM
    assert not limbs.elbow_gate(gaps, targets)["passed"]


# --- the arm's bones -----------------------------------------------------------------------------------------------


def test_arm_parts_and_tree():
    parts = limbs.arm_parts()
    assert len(parts) == 58
    for side in ("left", "right"):
        mine = {k: p for k, p in parts.items() if p["side"] == side}
        kinds = [p["kind"] for p in mine.values()]
        assert sorted(kinds.count(k) for k in set(kinds)) == sorted([2, 8, 5, 14])
        order, parents = limbs.arm_tree(mine)
        assert sorted(order) == sorted(mine)
        roots = [k for k in order if parents[k] is None]
        assert sorted(mine[k]["name"].split()[-1] for k in roots) == ["radius", "ulna"]
        for k in order:  # every parent is on the same side and fitted first
            if parents[k] is not None:
                assert parents[k] in mine and order.index(parents[k]) < order.index(k), mine[k]["name"]


def test_write_outputs_keeps_only_passing_bones(tmp_path):
    (tmp_path / "FJ9999.ply").write_text("from an earlier run")
    meshes = {"FJ0001": box([10, 10, 10], [0, 0, 0]), "FJ0002": box([10, 10, 10], [20, 0, 0])}
    report = {"bones": {"FJ0001": {"passed": True}, "FJ0002": {"passed": False}}, "failed": ["FJ0002"]}
    limbs.write_outputs(tmp_path, meshes, report)
    assert sorted(p.name for p in tmp_path.glob("*.ply")) == ["FJ0001.ply"]
    assert json.loads((tmp_path / "limbs.json").read_text())["failed"] == ["FJ0002"]
    back = trimesh.load(tmp_path / "FJ0001.ply", process=False)
    assert np.allclose(back.vertices, meshes["FJ0001"].vertices)
