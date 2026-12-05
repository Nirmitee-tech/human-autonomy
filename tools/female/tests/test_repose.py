import numpy as np
import trimesh
from scipy.spatial.transform import Rotation
from shapes import pose

from female import joints, repose
from female.frames import _apply, kabsch

# A right arm hanging from a trunk (RAS mm). Each long bone runs along -z from its proximal ball's centre to its distal
# ball's centre: a shaft with a ball at each end, the balls 2 mm apart at the elbow; a knob on each shaft sets its twist.
SHOULDER = np.array([170.0, 0.0, 450.0])  # the humerus's head (its proximal ball's centre)
HUMERUS_MM, FOREARM_MM, BALL_MM, SHAFT_MM, GAP_MM = 280.0, 240.0, 12.0, 6.0, 2.0
ELBOW = SHOULDER - [0, 0, HUMERUS_MM]  # the humerus's distal ball's centre
FOREARM_GROUP = ("forearm", "carpal", "finger")


def _long_bone(top, length, knob):
    """One closed surface of revolution (a ball, the shaft, a ball) and a knob on the shaft in direction `knob`."""
    meet = np.arcsin(SHAFT_MM / BALL_MM)  # where the shaft leaves a ball, from its pole
    a = np.linspace(np.pi - meet, 0, 40)
    b = np.linspace(np.pi, meet, 40)
    profile = np.vstack(
        [np.c_[BALL_MM * np.sin(b), BALL_MM * np.cos(b) - length], np.c_[BALL_MM * np.sin(a), BALL_MM * np.cos(a)]]
    )
    bone = trimesh.creation.revolve(profile, sections=64).apply_translation(top)
    bump = trimesh.creation.icosphere(subdivisions=2, radius=5.0)
    bump.apply_translation(top + (SHAFT_MM + 1.0) * np.asarray(knob, float) - [0, 0, 0.35 * length])
    return trimesh.util.concatenate([bone, bump])


def _male():
    """His trunk (three root bones and a scapula) and his right arm, hanging straight."""
    forearm_top = ELBOW - [0, 0, 2 * BALL_MM + GAP_MM]
    hand = forearm_top - [0, 0, FOREARM_MM]
    bones = {
        "pelvis": trimesh.creation.box([200, 120, 100]),
        "sacrum": trimesh.creation.box([60, 40, 80]).apply_translation([0, 50, -20]),
        "spine": trimesh.creation.box([40, 40, 380]).apply_translation([0, 30, 260]),
        "scapula": trimesh.creation.icosphere(subdivisions=4, radius=15.0).apply_translation(  # above and medial
            SHOULDER + (BALL_MM + 15.0 + GAP_MM) * np.array([-1.0, 0, 1.0]) / np.sqrt(2)
        ),
        "humerus": _long_bone(SHOULDER, HUMERUS_MM, [0, 1, 0]),
        "forearm": _long_bone(forearm_top, FOREARM_MM, [1, 0, 0]),
        "carpal": trimesh.creation.box([30, 14, 18]).apply_translation(hand - [0, 0, BALL_MM + 12]),
        "finger": trimesh.creation.box([8, 10, 50]).apply_translation(hand - [-6, 3, BALL_MM + 50]),
    }
    return {f"m_{k}": m for k, m in bones.items()}


def _chains():
    trunk = ("pelvis", "sacrum", "spine")
    return repose.Chains(
        root={k: (f"m_{k}",) for k in trunk},
        joints={
            "shoulder": repose.Joint(ball=("humerus",), socket=("scapula",)),
            "elbow": repose.Joint(ball=("humerus",), socket=("forearm",)),
        },
        male_joints={
            "shoulder": repose.Joint(ball=("m_humerus",), socket=("m_scapula",)),
            "elbow": repose.Joint(ball=("m_humerus",), socket=("m_forearm",)),
        },
        segments=(
            repose.Segment("humerus", "shoulder", bones=("humerus",), axis=("humerus",), male_axis=("m_humerus",)),
            repose.Segment(
                "forearm", "elbow", bones=FOREARM_GROUP, axis=("forearm",), male_axis=("m_forearm",), parent="humerus"
            ),
        ),
    )


def _turn_about(centre, rotvec_deg):
    T = pose([0, 0, 0], rotvec_deg)
    T[:3, 3] = centre - T[:3, :3] @ centre
    return T


def _female(forearm_scale=1.0):
    """Her bones: his, with the forearm group (`forearm_scale` times his, about the elbow) flexed 60 degrees, the arm
    abducted 30 degrees and the humerus turned 20 degrees about its own axis, and the whole body moved."""
    her = {k[2:]: m.copy() for k, m in _male().items()}
    grow = np.diag([forearm_scale] * 3 + [1.0])
    grow[:3, 3] = (1 - forearm_scale) * ELBOW
    flex = _turn_about(ELBOW, [-60.0, 0, 0]) @ grow
    arm = _turn_about(SHOULDER, [0, 30.0, 0]) @ _turn_about(SHOULDER, [0, 0, 20.0])
    body = pose([30.0, -40.0, 500.0], [5.0, -8.0, 12.0])
    for k in FOREARM_GROUP:
        her[k].apply_transform(flex)
    for k in ("humerus", *FOREARM_GROUP):
        her[k].apply_transform(arm)
    for m in her.values():
        m.apply_transform(body)
    return her, body


def _axis(mesh):
    v = mesh.vertices - mesh.vertices.mean(0)
    return np.linalg.svd(v, full_matrices=False)[2][0]


def _angle(a, b):
    return np.rad2deg(np.arccos(min(1.0, abs(float(a @ b)))))


def _arm_gaps(bones, prefix=""):
    return joints.joint_gaps(
        {
            "shoulder": (bones[f"{prefix}humerus"], bones[f"{prefix}scapula"]),
            "elbow": (bones[f"{prefix}forearm"], bones[f"{prefix}humerus"]),
        }
    )


def test_joint_centres_are_the_balls_centres():
    her, body = _female()
    centres = repose.joint_centres(her, _chains().joints)
    assert np.linalg.norm(centres["shoulder"] - _apply(SHOULDER[None], body)[0]) < 0.2
    elbow = _apply(ELBOW[None], body @ _turn_about(SHOULDER, [0, 30.0, 0]) @ _turn_about(SHOULDER, [0, 0, 20.0]))[0]
    assert np.linalg.norm(centres["elbow"] - elbow) < 0.2


def test_repose_aligns_segment_directions():
    """Her arm, abducted, twisted and flexed, and her whole body moved: after re-posing, each segment's principal axis
    is within 2 degrees of his, the joint gaps are unchanged within 0.5 mm, and (her bones being his) every bone lies
    on his."""
    male = _male()
    her, _ = _female()
    log = {}
    out = repose.repose(her, male, _chains(), log)
    assert set(out) == set(her)
    for k in ("humerus", "forearm"):
        before = _angle(_axis(her[k]), _axis(male[f"m_{k}"]))
        after = _angle(_axis(out[k]), _axis(male[f"m_{k}"]))
        assert before > 10 and after < 2.0, (k, before, after)
    gaps_before, gaps_after = _arm_gaps(her), _arm_gaps(out)
    for j in ("shoulder", "elbow"):
        assert abs(gaps_after[j]["gap_mm"] - gaps_before[j]["gap_mm"]) < 0.5, (j, gaps_before[j], gaps_after[j])
    for k, m in out.items():
        assert np.abs(m.vertices - male[f"m_{k}"].vertices).max() < 0.5, k
    assert log["root"]["rms_mm"] < 0.5
    assert set(log["segments"]) == {"humerus", "forearm"}
    assert log["joints"]["elbow"]["to_male_mm"] < 0.5


def test_rigid_group_stays_rigid():
    """A forearm group that is a 0.9-scaled copy of his turns as one body: afterwards it is his group, scaled, in his
    orientation, its internal arrangement exactly kept."""
    male = _male()
    her, _ = _female(forearm_scale=0.9)
    out = repose.repose(her, male, _chains())
    ours = np.vstack([out[k].vertices for k in FOREARM_GROUP])
    his = np.vstack([male[f"m_{k}"].vertices for k in FOREARM_GROUP])
    before = np.vstack([her[k].vertices for k in FOREARM_GROUP])
    T = kabsch(his, ours, scale=True)
    assert np.abs(_apply(his, T) - ours).max() < 1e-6
    scale = np.cbrt(np.linalg.det(T[:3, :3]))
    assert abs(scale - 0.9) < 1e-6
    turn = np.rad2deg(np.linalg.norm(Rotation.from_matrix(T[:3, :3] / scale).as_rotvec()))
    assert turn < 0.05, turn
    R = kabsch(before, ours)  # rigid: one rotation and translation carry her group from before to after
    assert np.abs(_apply(before, R) - ours).max() < 1e-6


def test_skeleton_chains_cover_the_limbs():
    """The female skeleton's chains: the root on the pelvis and L1-L5, five segments a side (the forearm with all 29
    hand bones, the foot with all 27 of its parts), each bone in one segment at most, and 20 joints a side."""
    from female import export

    rows = export.load_bones()
    by_id = {r.file_id: r for r in rows}
    chains = repose.skeleton_chains(rows)
    assert sorted(by_id[k].name for k in chains.root) == sorted(repose.ROOT_NAMES)
    assert all(by_id[k].male_ids == v for k, v in chains.root.items())
    sizes = {s.name: len(s.bones) for s in chains.segments}
    assert sizes == {
        f"{seg} {side}": n
        for side in ("left", "right")
        for seg, n in (("femur", 2), ("leg", 2), ("foot", 27), ("humerus", 1), ("forearm", 29))
    }
    moved = [k for s in chains.segments for k in s.bones]
    assert len(moved) == len(set(moved)) == 122
    for s in chains.segments:
        assert all(by_id[k].side == s.name.split()[1] for k in s.bones), s.name
    assert len(chains.joints) == len(chains.male_joints) == 40
    elbow = chains.male_joints["elbow left"]
    assert elbow.ball == ("FJ3262",) and elbow.socket == ("FJ3277", "FJ3286")
