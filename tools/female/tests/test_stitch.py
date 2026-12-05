import numpy as np
import pytest
from shapes import ct_grid, pose, voxel_centres

from female import stitch
from female.ctbones import surface
from female.frames import _apply

# --- the stitch: series 371 moved into the 370 frame ----------------------------------------------------------------

SIDES = {"right": 1.0, "left": -1.0}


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


def _series(truth, top_371, legs_moved=None):
    """Synthetic series: 370 holds both legs from their tops down to S = -120; 371, in its own frame, which `truth`
    (a 4x4) maps into the 370 frame, holds them from its first slice (at S = `top_371` of the 370 frame, at x = 0)
    down (`legs_moved`: side -> a 4x4 by which that leg alone moved before 371 was taken). Returns the femur masks
    of 370 and its affine, the leg masks of 371 and its affine, and the whole femurs as meshes (370 frame)."""
    shape370, a370 = ct_grid([-100, -40, -120], [100, 40, 30])
    w370 = voxel_centres(shape370, a370)
    femur370 = {s: _leg_at(w370, sg)[0].reshape(shape370) for s, sg in SIDES.items()}
    inv = np.linalg.inv(truth)
    corners = _apply(np.array([[x, y, z] for x in (-110, 110) for y in (-50, 50) for z in (0, -330)], float), inv)
    lo, hi = corners.min(0), corners.max(0)
    hi[2] = _apply(np.array([[0.0, 0, top_371]]), inv)[0, 2]
    shape371, a371 = ct_grid(lo, hi)
    w371 = _apply(voxel_centres(shape371, a371), truth)
    leg371 = {}
    for s, sg in SIDES.items():
        w = w371 if s not in (legs_moved or {}) else _apply(w371, np.linalg.inv(legs_moved[s]))
        femur, tibia = _leg_at(w, sg)
        leg371[s] = (femur | tibia).reshape(shape371)
    femurs = {}
    for s, sg in SIDES.items():
        shape, fine = ct_grid([60 * sg - 35, -25, -225], [60 * sg + 35, 25, 30], spacing=(0.75, 0.75, 0.75))
        femurs[s] = surface(_leg_at(voxel_centres(shape, fine), sg)[0].reshape(shape), fine)
    return femur370, a370, leg371, a371, femurs


def _off(T, truth, mesh):
    """The largest distance (mm) between where `T` and `truth` (371 -> 370) put the femur's points (`mesh`, in the
    370 frame) from series 371."""
    p = _apply(mesh.vertices, np.linalg.inv(truth))  # the femur in series 371's frame
    return float(np.linalg.norm(_apply(p, T) - mesh.vertices, axis=1).max())


@pytest.mark.slow
def test_stitch_recovers_offset():
    """The brief's case: the two series overlap by 20 mm, and series 371 is series 370 shifted by (3, -2, 940) mm.
    Recovered; the cut gate, which expects the series to meet (as hers do), reports the 20 mm overlap."""
    truth = pose([-3.0, 2.0, -940.0])  # 371 -> 370
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-100.0)
    T, report = stitch.stitch_371(femur370, a370, leg371, a371, femurs)
    assert report["mode"] == "joint"
    for side in SIDES:
        res = report["sides"][side]
        assert _off(T[side], truth, femurs[side]) < 0.5, (side, res)
        assert res["gates_passed"]["junction"] and res["gates_passed"]["bridge"], res
        assert -21.0 < res["cut_gap_mm"] < -19.0 and not res["gates_passed"]["cut_gap"]


@pytest.mark.slow
def test_stitch_bridges_series_that_do_not_overlap():
    """As the real series: 371 starts where 370 ends, and is also turned a little. The femurs bridge the cut."""
    truth = pose([-3.0, 2.0, -940.0], [1.0, -1.5, 0.5])
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-121.0)
    T, report = stitch.stitch_371(femur370, a370, leg371, a371, femurs)
    for side in SIDES:
        assert _off(T[side], truth, femurs[side]) < 0.5, (side, report["sides"][side])
        assert report["sides"][side]["junction"]["rms_mm"] < stitch.STITCH_GATE_MM


@pytest.mark.slow
def test_stitch_goes_per_leg_when_one_leg_moved():
    truth = pose([-3.0, 2.0, -940.0])
    moved = pose([4.0, -4.0, 0.0], [0.0, 3.0, 0.0])  # her right leg alone moved between the scans
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-110.0, legs_moved={"right": moved})
    T, report = stitch.stitch_371(femur370, a370, leg371, a371, femurs)
    assert report["mode"] == "per leg"
    assert _off(T["left"], truth, femurs["left"]) < 0.5
    assert _off(T["right"], np.linalg.inv(moved) @ truth, femurs["right"]) < 0.5
    sides = report["sides"]
    assert sides["right"]["joint_vs_own"]["knee_mm"] > 3.0 and sides["left"]["joint_vs_own"]["knee_mm"] > 1.0


@pytest.mark.slow
def test_stitch_gate_sees_371_slid_along_the_shaft():
    """Along her shaft a femur fits about as well a few mm up or down: the gap or overlap the stitch leaves between
    the series' cut slices gives a slide away. 371 slid 5 mm down her shafts (a gap), or 5 mm up them (an overlap),
    judged as it is, fails."""
    truth = pose([-3.0, 2.0, -940.0], [1.0, -1.5, 0.5])
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-121.0)
    _, report = stitch.stitch_371(femur370, a370, leg371, a371, femurs, fixed={s: truth for s in SIDES})
    assert report["mode"] == "fixed" and report["passed"], report["sides"]
    for side in SIDES:
        assert -1.0 < report["sides"][side]["cut_gap_mm"] < stitch.CUT_GAP_MM  # the next slice, give or take the tilt
    slid = pose([0.0, 0.0, -5.0]) @ truth
    _, report = stitch.stitch_371(femur370, a370, leg371, a371, femurs, fixed={s: slid for s in SIDES})
    assert not report["passed"]
    for side in SIDES:
        res = report["sides"][side]
        assert not res["gates_passed"]["cut_gap"] and res["cut_gap_mm"] > stitch.CUT_GAP_MM, res
        assert res["gates_passed"]["junction"]  # across the shaft it still looks right
    up = pose([0.0, 0.0, 5.0]) @ truth
    _, report = stitch.stitch_371(femur370, a370, leg371, a371, femurs, fixed={s: up for s in SIDES})
    assert not report["passed"]
    overlaps = [v for v in report["sides"].values() if v["cut_gap_mm"] < -stitch.CUT_GAP_MM]
    assert overlaps and all(not v["gates_passed"]["cut_gap"] for v in overlaps), report["sides"]


@pytest.mark.slow
def test_stitch_gate_fails_with_a_femur_that_is_not_hers():
    """A bridging femur 3% longer than hers (from its top): the stitch slides 371 down to fit its knee, and the gap
    it leaves at the cut fails the gate."""
    truth = pose([-3.0, 2.0, -940.0], [1.0, -1.5, 0.5])
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-121.0)
    longer = {}
    for side, sg in SIDES.items():
        top = np.array([60.0 * sg, 0, 0])
        longer[side] = femurs[side].copy()
        longer[side].vertices = top + 1.03 * (femurs[side].vertices - top)
    _, report = stitch.stitch_371(femur370, a370, leg371, a371, longer)
    assert not report["passed"]
    assert all(v["cut_gap_mm"] > stitch.CUT_GAP_MM for v in report["sides"].values()), report["sides"]


@pytest.mark.slow
def test_bridge_gate_can_fail():
    """The bridging femur placed 3 mm off her bone in 371 fails the bridge gate alone."""
    truth = pose([-3.0, 2.0, -940.0])
    femur370, a370, leg371, a371, femurs = _series(truth, top_371=-121.0)
    leg = stitch._Leg(femur370["right"], a370, leg371["right"], a371, femurs["right"], 0)
    assert stitch._residuals(leg, truth, np.eye(4))["passed"]
    res = stitch._residuals(leg, truth, pose([3.0, 0.0, 0.0]))
    assert res["gates_passed"] == {"junction": True, "bridge": False, "cut_gap": True}, res
    assert res["bridge_rms_mm"] > stitch.BRIDGE_GATE_MM and not res["passed"]
