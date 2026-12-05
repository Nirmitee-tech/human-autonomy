import json

import nibabel as nib
import numpy as np
import pytest
import trimesh
from scipy.spatial.transform import Rotation
from shapes import box, ct_grid, pose, voxel_centres

from female import joints, legs
from female.ctbones import surface
from female.frames import _apply

# --- her leg's bone ---------------------------------------------------------------------------------------------------


def test_leg_bone_mask_keeps_one_leg_whole():
    """Each leg keeps its bone, foot pieces 3 mm off its leg included, its marrow filled; not a wire beside it, nor
    the other leg (whose foot comes 4 mm from it)."""
    shape, affine = ct_grid([-60, -10, -70], [60, 10, 0])
    W = voxel_centres(shape, affine).reshape(*shape, 3)
    X, Y, Z = W[..., 0], W[..., 1], W[..., 2]

    def inside(x, y, z):
        return (x[0] <= X) & (X <= x[1]) & (y[0] <= Y) & (Y <= y[1]) & (z[0] <= Z) & (Z <= z[1])

    ct = np.full(shape, -1000, np.int16)
    right = inside((15, 35), (-6, 6), (-55, 0)) | inside((4, 12), (-4, 4), (-60, -50))  # leg; foot 3 mm from it
    left = inside((-35, -15), (-6, 6), (-55, 0)) | inside((-12, -2), (-4, 4), (-68, -58))
    for piece in (right, left):
        ct[piece] = 1200
    ct[inside((19, 31), (-3, 3), (-50, -5))] = 0  # the right leg's marrow (fat)
    ct[inside((36, 50), (0, 0), (-30, -30))] = 900  # a wire, one voxel thin, beside the right leg
    for side, want in (("right", right), ("left", left)):
        mask = legs.leg_bone_mask(ct, affine, side)
        assert (mask == want).all(), (side, int((mask & ~want).sum()), int((want & ~mask).sum()))


# --- the foot: one rigid, scaled copy of the male foot ---------------------------------------------------------------

# (centre, radii) of each bone of a small foot (template frame, mm, the leg along +z above it)
FOOT_BONES = {
    "tibia": ((0.0, 0.0, 60.0), (12.0, 11.0, 50.0)),
    "fibula": ((20.0, -4.0, 55.0), (5.0, 5.0, 50.0)),
    "talus": ((0.0, 4.0, -2.0), (13.0, 16.0, 8.5)),
    "calcaneus": ((2.0, -18.0, -22.0), (12.0, 22.0, 10.0)),
    "metatarsal": ((-4.0, 36.0, -24.0), (6.0, 22.0, 5.0)),
    "phalanx": ((-6.0, 66.0, -27.0), (5.0, 9.0, 4.0)),
}
FOOT_KEYS = ["talus", "calcaneus", "metatarsal", "phalanx"]


def _ellipsoid(centre, radii):
    m = trimesh.creation.icosphere(subdivisions=3)
    m.vertices = m.vertices * radii + centre
    return m


def _foot_template():
    """The foot's bones and the leg above it as meshes; each bone a squashed ellipsoid with a bump, so the group's
    pose is fully determined."""
    out = {}
    for k, (c, r) in FOOT_BONES.items():
        m = _ellipsoid(c, r)
        bump = _ellipsoid(np.asarray(c) + [0.8 * r[0], 0.3 * r[1], 0.5 * r[2]], np.asarray(r) * 0.35)
        out[k] = trimesh.util.concatenate([m, bump]) if k in ("tibia", "talus", "calcaneus") else m
    return out


def _seated_parts():
    """The ankle: a tibia and fibula fixed above a talus, with known gaps, and the rest of the foot."""
    tibia = trimesh.creation.cylinder(radius=10, height=100, sections=48).apply_translation([0, 0, 60.0])
    fibula = trimesh.creation.cylinder(radius=4, height=90, sections=32).apply_translation([19.0, 0, 50.0])
    talus = box([24, 30, 16], [0.0, 0, 0.0])  # its top 2 mm below the tibia, its side 3 mm from the fibula
    calcaneus = box([24, 40, 18], [0.0, -10.0, -19.0])
    return {"tibia": tibia, "fibula": fibula}, {"talus": talus, "calcaneus": calcaneus}


def _ankle_pairs(fixed, talus="talus"):
    return {"tibia": (talus, fixed["tibia"]), "fibula": (talus, fixed["fibula"])}


@pytest.mark.slow
def test_ankle_seating_closes_a_displaced_foot_to_its_gaps():
    fixed, foot = _seated_parts()
    targets = joints.joint_targets({k: (foot[t], m) for k, (t, m) in _ankle_pairs(fixed).items()}, scale=1.0)
    assert abs(targets["tibia"] - 2.0) < 0.3 and abs(targets["fibula"] - 3.0) < 0.3
    moved = {k: m.copy().apply_translation([-3.0, 2.0, -7.0]) for k, m in foot.items()}  # dropped and pushed aside
    seated, report = joints.seat_joint(moved, _ankle_pairs(fixed), targets, guard=list(moved))
    for key in ("tibia", "fibula"):
        assert abs(report["after"][key]["gap_mm"] - targets[key]) < 0.5
    assert report["before"]["tibia"]["gap_mm"] > targets["tibia"] + 5
    assert report["passed"] and report["gate"]["group_depth_mm"] <= joints.DEPTH_MM
    shift = np.array(report["translation_mm"])
    for key, mesh in moved.items():  # the whole foot moves, as one
        assert np.allclose(seated[key].vertices, mesh.vertices + shift, atol=1e-3)


@pytest.mark.slow
def test_ankle_gate_can_fail():
    fixed, foot = _seated_parts()
    targets = joints.joint_targets({k: (foot[t], m) for k, (t, m) in _ankle_pairs(fixed).items()}, scale=1.0)
    far = {k: m.copy().apply_translation([0, 0, -30.0]) for k, m in foot.items()}  # beyond the 15 mm seat
    _, report = joints.seat_joint(far, _ankle_pairs(fixed), targets, guard=list(far))
    assert not report["passed"] and report["moved_mm"] <= joints.SEAT_MAX_MM + 1e-6
    # the talus's gaps are right, but another foot bone reaches 3 mm into the fibula
    spur = dict(foot, calcaneus=box([10, 10, 30], [18.0, 0, -5.0]))
    _, report = joints.seat_joint(spur, _ankle_pairs(fixed), targets, guard=list(spur))
    assert report["gate"]["group_depth_mm"] > joints.DEPTH_MM and not report["passed"]
    _, report = joints.seat_joint(spur, _ankle_pairs(fixed), targets)  # unguarded, only the talus is judged
    assert report["passed"]


def _foot_ct(pose, template):
    """A CT-like mask of the foot's bones (not the leg's) placed by `pose` (template -> CT), and its affine."""
    every = np.vstack([_apply(template[k].vertices, pose) for k in FOOT_KEYS])
    shape, affine = ct_grid(every.min(0) - 6, every.max(0) + 6)
    world = _apply(voxel_centres(shape, affine), np.linalg.inv(pose))
    mask = np.zeros(len(world), bool)
    for k in FOOT_KEYS:
        c, r = FOOT_BONES[k]
        mask |= (((world - c) / r) ** 2).sum(1) <= 1
        if k in ("talus", "calcaneus"):
            c2, r2 = np.asarray(c) + [0.8 * r[0], 0.3 * r[1], 0.5 * r[2]], np.asarray(r) * 0.35
            mask |= (((world - c2) / r2) ** 2).sum(1) <= 1
    return mask.reshape(shape), affine


def _her_foot(template, scale, size=1.0):
    """Her leg (the template's tibia at `scale`, turned and moved) and her foot under it, turned 35 degrees about her
    ankle's axis from his and `size` times as large as the leg makes it (about the ankle): the foot's 4x4 (template ->
    CT), a CT-like mask of it, and the starts `foot_starts` gives for it."""
    her_leg = pose([-140.0, 20.0, -1500.0], [0.0, 0.0, 12.0]) @ np.diag([scale, scale, scale, 1.0])
    ankle = np.array([0.0, 0, 8.0])
    across = Rotation.from_rotvec([0, 0, np.deg2rad(12.0)]).apply([1.0, 0, 0])  # her ankle's axis
    pointed = pose([0, 0, 0], 35.0 * across)
    at = _apply(ankle[None], her_leg)[0]
    pointed[:3, 3] = at - pointed[:3, :3] @ at
    grown = np.diag([size, size, size, 1.0])
    grown[:3, 3] = (1 - size) * ankle
    truth = pointed @ her_leg @ grown
    mask, affine = _foot_ct(truth, template)
    her_tibia = trimesh.Trimesh(_apply(template["tibia"].vertices, her_leg), template["tibia"].faces)
    return truth, mask, affine, legs.foot_starts(template["tibia"], template["talus"], her_tibia, scale)


@pytest.mark.slow
def test_foot_is_one_rigid_scaled_copy_placed_by_talus_and_calcaneus():
    template = _foot_template()
    scale = 0.9
    truth, mask, affine, starts = _her_foot(template, scale)
    foot = {k: template[k] for k in FOOT_KEYS}
    placed, report = legs.fit_foot(foot, "talus", "calcaneus", mask, affine, starts, scale)
    assert report["passed"] and abs(report["scale"] - scale) < 1e-9 and report["gate_mm"] == legs.FOOT_P95_MM
    assert abs(report["free_scale"] - scale) < 0.02  # her rear foot's own size, measured
    for k in FOOT_KEYS:  # every bone where the truth puts it: one rigid copy, only scaled
        assert np.abs(placed[k].vertices - _apply(template[k].vertices, truth)).max() < 1.0, k
        assert np.array_equal(placed[k].faces, template[k].faces)


@pytest.mark.slow
def test_foot_smaller_than_hers_is_placed_by_her_rear_foot():
    """Her foot 1.15 times the size her tibia gives (as hers is): the pose comes from a free-size fit, the shipped
    copy keeps the scale, rescaled about the pair's middle, and its talus and calcaneus sit where hers are. The rigid
    fit at the smaller size turns it a few degrees within her larger bone (the free-size pose is within 0.2 degrees;
    the export re-poses the foot anyway), well inside the 10-degree steps of the starts."""
    template = _foot_template()
    scale, size = 0.9, 1.15
    truth, mask, affine, starts = _her_foot(template, scale, size)
    foot = {k: template[k] for k in FOOT_KEYS}
    placed, report = legs.fit_foot(foot, "talus", "calcaneus", mask, affine, starts, scale)
    assert abs(report["scale"] - scale) < 1e-9 and abs(report["free_scale"] - scale * size) < 0.03
    pair = ["talus", "calcaneus"]
    middle = np.vstack([placed[k].vertices for k in pair]).mean(0)
    hers = np.vstack([_apply(template[k].vertices, truth) for k in pair]).mean(0)
    assert np.linalg.norm(middle - hers) < 2.0
    T = np.array(report["transform"])
    turn = Rotation.from_matrix(T[:3, :3] / scale @ (truth[:3, :3] / (scale * size)).T).magnitude()
    assert np.rad2deg(turn) < 8.0
    assert report["passed"] and report["p95_mm"] > report["free_scale_bone_to_ct"]["p95"]  # loose, but in place


def _no_foot(template, mask, affine, parts):
    """`place_foot` for the template foot on a leg mask, at 0.9, her tibia and fibula as his."""
    leg = {k: template[k] for k in ("tibia", "fibula")}
    return legs.place_foot(
        {k: template[k] for k in FOOT_KEYS}, parts, mask, affine, leg["tibia"], leg["fibula"], leg["tibia"],
        leg["fibula"], 0.9,
    )


def test_a_foot_that_cannot_be_placed_fails_alone():
    template = _foot_template()
    parts = {k: {"name": k} for k in FOOT_KEYS}
    shape, affine = ct_grid([-50, -50, -60], [50, 90, 20])
    seated, report = _no_foot(template, np.zeros(shape, bool), affine, parts)  # no foot bone below her tibia
    assert seated is None and report["checks"] == {"pair": False, "ankle": False}
    assert report["error"].startswith("LegError")
    seated, report = _no_foot(template, np.zeros(shape, bool), affine, {k: v for k, v in parts.items() if k != "talus"})
    assert seated is None and report["error"].startswith("ValueError")
    ok = {"femur": True, "patella": True, "tibia": True, "fibula": True}
    assert legs.side_verdicts(True, ok, report["checks"]) == {**ok, "foot": False}  # the leg still ships


def test_a_run_that_stops_leaves_nothing_of_an_earlier_one(tmp_path):
    for name in ("legs.json", "FJ3385.ply", "femur_L.ply", "legs-left-front.png"):
        (tmp_path / name).write_text("from an earlier run")
    with pytest.raises(FileNotFoundError):
        legs.run(tmp_path / "no-370.nii.gz", tmp_path / "no-seg.nii.gz", tmp_path / "no-371.nii.gz", tmp_path,
                 tmp_path, tmp_path)
    assert sorted(p.name for p in tmp_path.iterdir()) == []


# --- what ships ------------------------------------------------------------------------------------------------------


def test_a_foot_ships_only_with_its_tibia_and_fibula(tmp_path):
    ok = {"femur": True, "patella": True, "tibia": True, "fibula": True}
    assert legs.side_verdicts(True, ok, {"pair": True, "ankle": True}) == {**ok, "foot": True}
    verdict = legs.side_verdicts(True, ok | {"fibula": False}, {"pair": True, "ankle": True})
    assert verdict == {**ok, "fibula": False, "foot": False}
    assert legs.side_verdicts(True, ok, {"pair": True, "ankle": False})["foot"] is False
    assert not any(legs.side_verdicts(False, ok, {"pair": True, "ankle": True}).values())  # no stitch, nothing
    (tmp_path / "FJ9999.ply").write_text("from an earlier run")
    meshes = {"tibia_R": box([10, 10, 10], [0, 0, 0]), "FJ3385": box([10, 10, 10], [0, 0, -50])}
    bones = {"tibia_R": {"passed": True}, "FJ3385": {"passed": verdict["foot"]}}
    legs.write_outputs(tmp_path, meshes, {"bones": bones, "failed": ["FJ3385"]})
    assert sorted(p.name for p in tmp_path.glob("*.ply")) == ["tibia_R.ply"]
    assert json.loads((tmp_path / "legs.json").read_text())["failed"] == ["FJ3385"]


def test_leg_and_foot_parts():
    leg = legs.leg_parts()
    assert sorted(leg) == sorted(f"{b}_{s}" for b in ("femur", "tibia", "fibula", "patella") for s in "LR")
    assert {p["side"] for k, p in leg.items() if k.endswith("_R")} == {"right"}
    feet = legs.foot_parts()
    assert len(feet) == 54
    for side in ("left", "right"):
        mine = {k: p for k, p in feet.items() if p["side"] == side}
        assert len(mine) == 27 and sum(len(p["ids"]) for p in mine.values()) == 28  # the sesamoids: two meshes
        names = [p["name"].lower() for p in mine.values()]
        assert sum("talus" in n for n in names) == 1 and sum("calcaneus" in n for n in names) == 1
    assert feet["FJ3372 FJ3376"]["ids"] == ["FJ3372", "FJ3376"]
