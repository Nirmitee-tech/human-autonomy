import json

import nibabel as nib
import numpy as np
import pytest
import trimesh
from scipy.spatial.transform import Rotation
from shapes import box

from female import joints, legs
from female.ctbones import surface
from female.frames import _apply

# --- her leg's bone ---------------------------------------------------------------------------------------------------


def test_leg_bone_mask_keeps_one_leg_whole():
    """Each leg keeps its bone, foot pieces 3 mm off its leg included, its marrow filled; not a wire beside it, nor
    the other leg (whose foot comes 4 mm from it)."""
    shape, affine = _grid([-60, -10, -70], [60, 10, 0])
    W = _voxels(shape, affine).reshape(*shape, 3)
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


# --- the stitch: series 371 moved into the 370 frame ----------------------------------------------------------------

SIDES = {"right": 1.0, "left": -1.0}
SPACING = (0.9375, 0.9375, 1.0)


def _segment(q, a, b, r0, r1=None):
    """Which points `q` lie within the rod from `a` (radius r0) to `b` (radius r1, default r0), tapering between."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    t = np.clip((q - a) @ (b - a) / ((b - a) @ (b - a)), 0, 1)
    r = r0 + ((r0 if r1 is None else r1) - r0) * t
    return np.linalg.norm(q - (a + t[:, None] * (b - a)), axis=1) <= r


FOOT = np.array([0.0, 4.0, -200.0])  # the femur's lower end (its shaft's axis there), from its top, unturned


def _femur(q, sg):
    """A femur-like bone (in its own frame: top of its shaft at 0, the patient's `sg` side +x laterally): a head
    and neck medially, a trochanter, a bowed shaft with a ridge behind it, two condyles."""
    q = q * [sg, 1, 1]  # the left one is the right one's mirror
    t = np.linspace(0, 1, 9)  # the shaft: a gentle bow, forwards and in, from its top to FOOT
    bow = np.stack([-6 * np.sin(np.pi * t), 4 * t + 6 * np.sin(np.pi * t), -200 * t], 1)
    inside = np.zeros(len(q), bool)
    for n in range(8):
        inside |= _segment(q, bow[n], bow[n + 1], 9.5 - 0.5 * t[n], 9.5 - 0.5 * t[n + 1])
    inside |= _segment(q, [0, 0, -4], [-20, 2, 12], 6.0) | (np.linalg.norm(q - [-20, 2, 12], axis=1) <= 10)
    inside |= np.linalg.norm(q - [9, -4, 4], axis=1) <= 7
    inside |= _segment(q, [-2, -8, -50], [-6, -3, -150], 3.0)  # the ridge
    for dx in (-10.0, 10.0):
        inside |= np.linalg.norm(q - (FOOT + [dx, -3, -3]), axis=1) <= 10.5
    return inside


def _tibia(q, sg):
    q = q * [sg, 1, 1]
    top = FOOT + [0, -2, -31]  # 5 mm below the condyles (her knee's cartilage)
    return _segment(q, top, top + [3, 0, -70], 13.0, 9.0)


def _leg_at(world, sg):
    """Which RAS points `world` (370 frame) lie in the femur, and which in the tibia, of the leg of side `sg`, its
    femur's top at (60 sg, 0, 0)."""
    q = world - [60.0 * sg, 0, 0]
    return _femur(q, sg), _tibia(q, sg)


def _grid(lo, hi):
    """A CT-like axis-aligned grid (x and y run backwards) covering the RAS box lo..hi: its shape and affine."""
    lo, hi = np.asarray(lo, float), np.asarray(hi, float)
    affine = np.diag([-SPACING[0], -SPACING[1], -SPACING[2], 1.0])
    affine[:3, 3] = [hi[0], hi[1], hi[2]]
    shape = tuple(np.floor((hi - lo) / SPACING).astype(int) + 1)
    return shape, affine


def _voxels(shape, affine):
    return nib.affines.apply_affine(affine, np.argwhere(np.ones(shape, bool)))


def _series(truth, top_371, legs_moved=None):
    """Synthetic series: 370 holds both legs from their tops down to S = -120; 371, in its own frame, which `truth`
    (a 4x4) maps into the 370 frame, holds them from its first slice (at S = `top_371` of the 370 frame, at x = 0)
    down (`legs_moved`: side -> a 4x4 by which that leg alone moved before 371 was taken). Returns the femur masks
    of 370 and its affine, the leg masks of 371 and its affine, and the whole femurs as meshes (370 frame)."""
    shape370, a370 = _grid([-100, -40, -120], [100, 40, 30])
    w370 = _voxels(shape370, a370)
    femur370 = {s: _leg_at(w370, sg)[0].reshape(shape370) for s, sg in SIDES.items()}
    inv = np.linalg.inv(truth)
    corners = _apply(np.array([[x, y, z] for x in (-110, 110) for y in (-50, 50) for z in (0, -330)], float), inv)
    lo, hi = corners.min(0), corners.max(0)
    hi[2] = _apply(np.array([[0.0, 0, top_371]]), inv)[0, 2]
    shape371, a371 = _grid(lo, hi)
    w371 = _apply(_voxels(shape371, a371), truth)
    leg371 = {}
    for s, sg in SIDES.items():
        w = w371 if s not in (legs_moved or {}) else _apply(w371, np.linalg.inv(legs_moved[s]))
        femur, tibia = _leg_at(w, sg)
        leg371[s] = (femur | tibia).reshape(shape371)
    femurs = {}
    for s, sg in SIDES.items():
        shape, fine = _grid([60 * sg - 35, -25, -225], [60 * sg + 35, 25, 30])
        fine = fine @ np.diag([0.75 / SPACING[0], 0.75 / SPACING[1], 0.75 / SPACING[2], 1.0])
        shape = tuple(int(n * sp / 0.75) for n, sp in zip(shape, SPACING))
        femurs[s] = surface(_leg_at(_voxels(shape, fine), sg)[0].reshape(shape), fine)
    return femur370, a370, leg371, a371, femurs


def _off(T, truth, mesh):
    """The largest distance (mm) between where `T` and `truth` (371 -> 370) put the femur's points (`mesh`, in the
    370 frame) from series 371."""
    p = _apply(mesh.vertices, np.linalg.inv(truth))  # the femur in series 371's frame
    return float(np.linalg.norm(_apply(p, T) - mesh.vertices, axis=1).max())


def _shift(xyz, rotvec_deg=(0.0, 0.0, 0.0)):
    T = np.eye(4)
    T[:3, :3] = Rotation.from_rotvec(np.deg2rad(rotvec_deg)).as_matrix()
    T[:3, 3] = xyz
    return T


@pytest.mark.slow
def test_stitch_recovers_offset():
    """The brief's case: the two series overlap by 20 mm, and series 371 is series 370 shifted by (3, -2, 940) mm."""
    truth = _shift([-3.0, 2.0, -940.0])  # 371 -> 370
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-100.0)
    T, report = legs.stitch_371(femur370, a370, leg371, a371, femurs)
    for side in SIDES:
        assert _off(T[side], truth, femurs[side]) < 0.5, (side, report["sides"][side])
    assert report["mode"] == "joint" and report["passed"]


@pytest.mark.slow
def test_stitch_bridges_series_that_do_not_overlap():
    """As the real series: 371 starts where 370 ends, and is also turned a little. The femurs bridge the cut."""
    truth = _shift([-3.0, 2.0, -940.0], [1.0, -1.5, 0.5])
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-121.0)
    T, report = legs.stitch_371(femur370, a370, leg371, a371, femurs)
    for side in SIDES:
        assert _off(T[side], truth, femurs[side]) < 0.5, (side, report["sides"][side])
        assert report["sides"][side]["junction"]["rms_mm"] < legs.STITCH_GATE_MM


@pytest.mark.slow
def test_stitch_goes_per_leg_when_one_leg_moved():
    truth = _shift([-3.0, 2.0, -940.0])
    moved = _shift([4.0, -4.0, 0.0], [0.0, 3.0, 0.0])  # her right leg alone moved between the scans
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-110.0, legs_moved={"right": moved})
    T, report = legs.stitch_371(femur370, a370, leg371, a371, femurs)
    assert report["mode"] == "per leg"
    assert _off(T["left"], truth, femurs["left"]) < 0.5
    assert _off(T["right"], np.linalg.inv(moved) @ truth, femurs["right"]) < 0.5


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
    shape, affine = _grid(every.min(0) - 6, every.max(0) + 6)
    world = _apply(_voxels(shape, affine), np.linalg.inv(pose))
    mask = np.zeros(len(world), bool)
    for k in FOOT_KEYS:
        c, r = FOOT_BONES[k]
        mask |= (((world - c) / r) ** 2).sum(1) <= 1
        if k in ("talus", "calcaneus"):
            c2, r2 = np.asarray(c) + [0.8 * r[0], 0.3 * r[1], 0.5 * r[2]], np.asarray(r) * 0.35
            mask |= (((world - c2) / r2) ** 2).sum(1) <= 1
    return mask.reshape(shape), affine


@pytest.mark.slow
def test_foot_is_one_rigid_scaled_copy_placed_by_talus_and_calcaneus():
    template = _foot_template()
    scale = 0.9
    her_leg = _shift([-140.0, 20.0, -1500.0], [0.0, 0.0, 12.0]) @ np.diag([scale, scale, scale, 1.0])
    ankle = _apply(np.array([[0.0, 0, 8.0]]), her_leg)[0]
    across = Rotation.from_rotvec([0, 0, np.deg2rad(12.0)]).apply([1.0, 0, 0])  # her ankle's axis
    pointed = _shift([0, 0, 0], 35.0 * across)  # her foot turned 35 degrees about it from his
    pointed[:3, 3] = ankle - pointed[:3, :3] @ ankle
    truth = pointed @ her_leg
    mask, affine = _foot_ct(truth, template)
    her_tibia = trimesh.Trimesh(_apply(template["tibia"].vertices, her_leg), template["tibia"].faces)
    starts = legs.foot_starts(template["tibia"], template["talus"], her_tibia, scale)
    foot = {k: template[k] for k in FOOT_KEYS}
    placed, report = legs.fit_foot(foot, "talus", "calcaneus", mask, affine, starts, scale)
    assert report["passed"] and abs(report["scale"] - scale) < 1e-9
    assert abs(report["free_scale"] - scale) < 0.02  # her rear foot's own size, measured
    for k in FOOT_KEYS:  # every bone where the truth puts it: one rigid copy, only scaled
        assert np.abs(placed[k].vertices - _apply(template[k].vertices, truth)).max() < 1.0, k
        assert np.array_equal(placed[k].faces, template[k].faces)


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
