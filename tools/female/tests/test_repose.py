from dataclasses import replace

import numpy as np
import pytest
import trimesh
from scipy.spatial.transform import Rotation
from shapes import pose

from female import joints, repose
from female.frames import _apply, kabsch
from female.limbs import ORDINALS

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


def test_skeleton_chains_cover_the_skeleton():
    """The female skeleton's chains: the root on the pelvis; the thorax bent over her six lumbar levels and the head
    over her seven cervical ones; six segments a side (the shoulder girdle, clavicle and scapula, about the
    sternoclavicular joint, kept off that side's ribs; the humerus hanging from it; the forearm with all 29 hand bones,
    seated again at the elbow; the femur at the hip, both ways, and the leg at the knee; the foot with all 27 of its
    parts); every bone moved by one of them at most, all 270 accounted for; 21 joints a side."""
    from female import export

    rows = export.load_bones()
    by_id = {r.file_id: r for r in rows}
    by_name = {r.name: r.file_id for r in rows}
    chains = repose.skeleton_chains(rows, arm_scale=0.95)
    assert sorted(by_id[k].name for k in chains.root) == sorted(repose.ROOT_NAMES)
    assert all(by_id[k].male_ids == v for k, v in chains.root.items())
    thorax, head = chains.bends
    assert [by_id[lv.bones[0]].name for lv in thorax.levels] == [
        f"{o} lumbar vertebra" for o in ("Sixth", "Fifth", "Fourth", "Third", "Second", "First")
    ]
    assert all(len(lv.centre) == 1 and "disk" in by_id[lv.centre[0]].name.lower() for lv in thorax.levels)
    assert sorted(by_id[k].name for k in thorax.fit) == sorted(
        [
            f"{o} thoracic vertebra"
            for o in (
                "First",
                "Second",
                "Third",
                "Fourth",
                "Fifth",
                "Sixth",
                "Seventh",
                "Eighth",
                "Ninth",
                "Tenth",
                "Eleventh",
                "Twelfth",
            )
        ]
        + ["Body of sternum", "Manubrium"]
    )
    assert [by_id[lv.bones[0]].name for lv in head.levels] == [
        f"{o} cervical vertebra" for o in ("Seventh", "Sixth", "Fifth", "Fourth", "Third")
    ] + ["Axis", "Atlas"]
    assert head.levels[-1].centre == (by_name["Atlas"], by_name["Axis"])
    assert len(head.fit) == 22 and {by_id[k].region for k in head.carried} == {"Skull", "Teeth", "Neck"}
    assert len(head.carried) == 51 and len(thorax.carried) == 192
    assert set(head.carried) <= set(thorax.carried)
    sizes = {s.name: len(s.bones) for s in chains.segments}
    assert sizes == {
        f"{seg} {side}": n
        for side in ("left", "right")
        for seg, n in (("femur", 2), ("leg", 2), ("foot", 27), ("shoulder girdle", 2), ("humerus", 1), ("forearm", 29))
    }
    moved = [k for s in chains.segments for k in s.bones]
    assert len(moved) == len(set(moved)) == 126
    lumbar = [k for lv in thorax.levels for k in lv.bones]
    assert len(lumbar) == 12 and not set(lumbar) & set(thorax.carried)
    every = set(chains.root) | {by_name["Coccyx"]} | set(lumbar) | set(thorax.carried) | set(moved)
    assert len(every) == 270
    for s in chains.segments:
        assert all(by_id[k].side == s.name.split()[-1] for k in s.bones), s.name
        assert s.seat is not None or s.name.startswith(("humerus", "foot", "shoulder girdle"))
        assert (s.clear is not None) == s.name.startswith("shoulder girdle"), s.name
    girdle = next(s for s in chains.segments if s.name == "shoulder girdle left")
    assert girdle.joint == "sternoclavicular left" and girdle.parent is None
    assert girdle.bones == (by_name["Left clavicle"], by_name["Left scapula"])
    assert girdle.axis == (by_name["Left clavicle"],) and girdle.male_axis == ("FJ3237",)
    assert girdle.clear.bone == by_name["Left scapula"]
    assert sorted(by_id[k].name for k in girdle.clear.fixed) == sorted(f"Left {o} rib" for o in ORDINALS)
    assert girdle.clear.keep == {"sternoclavicular": (by_name["Left clavicle"], by_name["Manubrium"])}
    assert girdle.clear.male_keep == {"sternoclavicular": (("FJ3237",), by_id[by_name["Manubrium"]].male_ids)}
    assert girdle.clear.joint == {"acromioclavicular": (by_name["Left clavicle"], by_name["Left scapula"])}
    assert girdle.clear.male_joint == {"acromioclavicular": (("FJ3237",), ("FJ3279",))}
    humerus = next(s for s in chains.segments if s.name == "humerus left")
    assert humerus.parent == "shoulder girdle left"
    sc = chains.joints["sternoclavicular left"]
    assert sc.ball == (by_name["Left clavicle"],) and sc.socket == (by_name["Manubrium"],)
    assert chains.male_joints["sternoclavicular left"].ball == ("FJ3237",)
    forearm = next(s for s in chains.segments if s.name == "forearm left")
    assert forearm.seat.scale == 0.95 and set(forearm.seat.pairs) == {"radius", "ulna"}
    assert forearm.seat.male_pairs["ulna"] == (("FJ3286",), ("FJ3262",))
    leg = next(s for s in chains.segments if s.name == "leg left")  # her own tibia and femur: his gap, unscaled
    assert leg.seat.scale == 1.0 and leg.seat.pairs == {"tibia": (by_name["Left tibia"], by_name["Left femur"])}
    assert leg.seat.male_pairs == {"tibia": (("FJ3282",), ("FJ3259",))}
    femur = next(s for s in chains.segments if s.name == "femur left")  # seated at the hip, gaps both ways
    assert femur.seat.both and femur.seat.scale == 1.0 and femur.seat.depth_limit == repose.SEAT_DEPTH_MM
    assert femur.seat.pairs == {"hip": (by_name["Left femur"], by_name["Left hip bone"])}
    assert femur.seat.male_pairs == {"hip": (("FJ3259",), ("FJ3288",))}
    assert not leg.seat.both and not forearm.seat.both
    assert len(chains.joints) == len(chains.male_joints) == 42
    elbow = chains.male_joints["elbow left"]
    assert elbow.ball == ("FJ3262",) and elbow.socket == ("FJ3277", "FJ3286")


# --- the trunk: bends spread over the spine's levels ----------------------------------------------------------------

LUMBAR, NECK = 3, 2  # levels of the synthetic spine


def _slab(lo, hi, size=(40.0, 30.0)):
    return trimesh.creation.box(bounds=[[-size[0] / 2, -size[1] / 2, lo], [size[0] / 2, size[1] / 2, hi]])


def _spine_male():
    """His trunk, upright along +z: a pelvis (two hip bones and a sacrum), LUMBAR levels (a disc under each vertebra),
    a thorax (a cage and a sternum in front of it), NECK levels and a head (a skull and a nose)."""
    b = {
        "hip_r": trimesh.creation.box(bounds=[[40, -40, -80], [120, 40, 0]]),
        "hip_l": trimesh.creation.box(bounds=[[-120, -40, -80], [-40, 40, 0]]),
        "sacrum": _slab(-60, 0),
    }
    z = 0.0
    for i in range(LUMBAR):
        b[f"disc{i}"], b[f"lumbar{i}"] = _slab(z, z + 8), _slab(z + 8, z + 30)
        z += 30
    b["cage"] = trimesh.creation.box(bounds=[[-110, -60, z], [110, 80, z + 220]])
    b["sternum"] = trimesh.creation.box(bounds=[[-15, 80, z + 60], [15, 95, z + 200]])
    z += 220
    for i in range(NECK):
        b[f"neckdisc{i}"], b[f"neck{i}"] = _slab(z, z + 6, (25, 20)), _slab(z + 6, z + 25, (25, 20))
        z += 25
    b["skull"] = trimesh.creation.box(bounds=[[-70, -90, z], [70, 90, z + 180]])
    b["nose"] = trimesh.creation.box(bounds=[[-10, 90, z + 40], [10, 110, z + 80]])
    return {f"m_{k}": m for k, m in b.items()}


def _spine_chains():
    lumbar = tuple(repose.Level((f"lumbar{i}", f"disc{i}"), (f"disc{i}",)) for i in range(LUMBAR))
    neck = tuple(repose.Level((f"neck{i}", f"neckdisc{i}"), (f"neckdisc{i}",)) for i in range(NECK))
    upper = tuple(k for i in range(NECK) for k in (f"neck{i}", f"neckdisc{i}"))
    return repose.Chains(
        root={k: (f"m_{k}",) for k in ("hip_r", "hip_l", "sacrum")},
        joints={},
        male_joints={},
        segments=(),
        bends=(
            repose.Bend(
                "thorax",
                lumbar,
                ("cage", "sternum", *upper, "skull", "nose"),
                {"cage": ("m_cage",), "sternum": ("m_sternum",)},
            ),
            repose.Bend("head", neck, ("skull", "nose"), {"skull": ("m_skull",), "nose": ("m_nose",)}),
        ),
    )


def _bent(bones, levels, carried, rotvec_deg):
    """Bend a spine: each level, bottom to top, turned `rotvec_deg` about its disc's centre, carrying all above."""
    out = {k: m.copy() for k, m in bones.items()}
    for i, (vertebra, disc) in enumerate(levels):
        turn = _turn_about(out[disc].centroid, rotvec_deg)
        for k in [b for lv in levels[i:] for b in lv] + list(carried):
            out[k].apply_transform(turn)
    return out


def _spine_female(per_level_lumbar, per_level_neck):
    her = {k[2:]: m for k, m in _spine_male().items()}
    upper = [k for i in range(NECK) for k in (f"neck{i}", f"neckdisc{i}")]
    her = _bent(
        her,
        [(f"lumbar{i}", f"disc{i}") for i in range(LUMBAR)],
        ["cage", "sternum", *upper, "skull", "nose"],
        per_level_lumbar,
    )
    her = _bent(her, [(f"neck{i}", f"neckdisc{i}") for i in range(NECK)], ["skull", "nose"], per_level_neck)
    body = pose([20.0, -30.0, 400.0], [4.0, 6.0, -10.0])
    for m in her.values():
        m.apply_transform(body)
    return her


def test_bends_spread_the_trunks_turn_over_its_levels():
    """Her trunk bent forward 4 degrees at each lumbar level and her head 5 degrees sideways at each neck level, her
    body moved: re-posed, every bone lies on his, each level turned back its own share, the angles recorded."""
    male = _spine_male()
    her = _spine_female([4.0, 0, 0], [0, 5.0, 0])
    log = {}
    out = repose.repose(her, male, _spine_chains(), log)
    for k, m in out.items():
        assert np.abs(m.vertices - male[f"m_{k}"].vertices).max() < 0.05, k
    thorax, head = log["bends"]["thorax"], log["bends"]["head"]
    assert abs(thorax["turn_deg"] - 4.0 * LUMBAR) < 0.05 and abs(thorax["per_level_deg"] - 4.0) < 0.02
    assert abs(head["turn_deg"] - 5.0 * NECK) < 0.05 and abs(head["per_level_deg"] - 5.0) < 0.02
    assert not thorax["capped"] and len(thorax["levels"]) == LUMBAR


def test_a_bend_over_its_cap_is_applied_in_full_and_recorded():
    """A bend over the cap (6 degrees a level) is not clipped: it is applied in full, every bone ends on his, and it is
    recorded as over the cap."""
    male = _spine_male()
    her = _spine_female([9.0, 0, 0], [0, 0, 0])  # 9 degrees a level: over the 6 degree cap
    log = {}
    out = repose.repose(her, male, _spine_chains(), log)
    thorax = log["bends"]["thorax"]
    assert thorax["capped"] and thorax["cap_deg"] == repose.LEVEL_CAP_DEG
    assert abs(thorax["required_per_level_deg"] - 9.0) < 0.05 and abs(thorax["per_level_deg"] - 9.0) < 0.05
    for k, m in out.items():
        assert np.abs(m.vertices - male[f"m_{k}"].vertices).max() < 0.05, k
    assert not log["bends"]["head"]["capped"]


@pytest.mark.slow
def test_elbow_is_seated_again_after_its_turn():
    """Her forearm group sits 4 mm farther from her humerus than his does: after its turn, it is seated back to his
    gap (`joints.seat_joint`), the seat recorded."""
    male = _male()
    her, body = _female()
    away = np.eye(4)
    away[:3, 3] = (
        _apply(np.array([[0, 0, -4.0]]), body @ _turn_about(SHOULDER, [0, 30.0, 0]))[0]
        - _apply(np.zeros((1, 3)), body @ _turn_about(SHOULDER, [0, 30.0, 0]))[0]
    )
    for k in FOREARM_GROUP:  # along the humerus, away from it (the forearm hangs off its end, flexed)
        her[k].apply_transform(away)
    chains = _chains()
    seat = repose.Seat({"forearm": ("forearm", "humerus")}, {"forearm": (("m_forearm",), ("m_humerus",))}, scale=1.0)
    segments = (chains.segments[0], replace(chains.segments[1], seat=seat))
    log = {}
    out = repose.repose(her, male, replace(chains, segments=segments), log)
    report = log["segments"]["forearm"]["seat"]
    assert report["before"]["forearm"]["gap_mm"] > GAP_MM + 2.0
    assert abs(report["after"]["forearm"]["gap_mm"] - GAP_MM) < 0.3 and report["passed"]
    assert abs(_arm_gaps(out)["elbow"]["gap_mm"] - GAP_MM) < 0.3


@pytest.mark.slow
def test_a_seat_carries_the_segments_below_it():
    """A knee's seat moves the foot hanging below the leg too. Here the forearm, 4 mm too far from the humerus, is
    seated, and the hand (a segment of its own, turned about the wrist after) moves with it: everything below the
    seat ends shifted by its translation from where it ends without the seat, and the elbow's gap is his."""
    male = _male()
    her, body = _female()
    arm = body @ _turn_about(SHOULDER, [0, 30.0, 0])
    away = np.eye(4)
    away[:3, 3] = _apply(np.array([[0, 0, -4.0]]), arm)[0] - _apply(np.zeros((1, 3)), arm)[0]
    for k in FOREARM_GROUP:
        her[k].apply_transform(away)
    chains = _chains()
    seat = repose.Seat({"forearm": ("forearm", "humerus")}, {"forearm": (("m_forearm",), ("m_humerus",))}, scale=1.0)
    hand = repose.Segment(
        "hand",
        "wrist",
        bones=("carpal", "finger"),
        axis=("carpal", "finger"),
        male_axis=("m_carpal", "m_finger"),
        parent="forearm",
    )
    chains = replace(
        chains,
        joints={**chains.joints, "wrist": repose.Joint(ball=("forearm",), socket=("carpal",))},
        male_joints={**chains.male_joints, "wrist": repose.Joint(ball=("m_forearm",), socket=("m_carpal",))},
    )
    unseated = replace(chains, segments=(chains.segments[0], replace(chains.segments[1], bones=("forearm",)), hand))
    seated = replace(
        chains, segments=(chains.segments[0], replace(chains.segments[1], bones=("forearm",), seat=seat), hand)
    )
    log = {}
    a, b = repose.repose(her, male, unseated), repose.repose(her, male, seated, log)
    report = log["segments"]["forearm"]["seat"]
    t = np.array(report["translation_mm"])
    assert report["moved_mm"] > 1.0 and abs(report["after"]["forearm"]["gap_mm"] - GAP_MM) < 0.3
    for k in ("forearm", "carpal", "finger"):
        assert np.allclose(b[k].vertices - a[k].vertices, t, atol=1e-6), k
    assert np.allclose(b["humerus"].vertices, a["humerus"].vertices)


# --- the shoulder girdle: the clavicle and scapula turned about the sternoclavicular joint ---------------------------

CLAVICLE_MM, ELEVATION_DEG, SCAPULA_MM = 130.0, 11.0, 15.0
SCAPULA = SHOULDER + (BALL_MM + SCAPULA_MM + GAP_MM) * np.array([-1.0, 0, 1.0]) / np.sqrt(2)  # his scapula's centre
AC = SCAPULA + [0, 0, SCAPULA_MM + GAP_MM + BALL_MM]  # his clavicle's lateral ball's centre, GAP_MM above the scapula
LATERAL = np.array([np.cos(np.deg2rad(ELEVATION_DEG)), 0, np.sin(np.deg2rad(ELEVATION_DEG))])  # out and up
SC = AC - CLAVICLE_MM * LATERAL  # his clavicle's medial ball's centre: the sternoclavicular joint
GIRDLE = ("clavicle", "scapula", "humerus", *FOREARM_GROUP)


def _girdle_male(rib_depth=None, lateral=False):
    """His trunk and right arm (`_male`), with a manubrium and a clavicle: a long bone (`_long_bone`) from its medial
    ball, GAP_MM from the manubrium, out to its lateral ball, GAP_MM above the scapula, rising ELEVATION_DEG, its knob
    (forward) setting its twist. Given `rib_depth`, a rib in front of his scapula (or, `lateral`, a thick one beside
    it, on its lateral side), the scapula that deep in it."""
    clavicle = _long_bone(np.zeros(3), CLAVICLE_MM, [0, 1, 0])  # along -z, turned about y onto LATERAL
    clavicle.apply_transform(pose(SC, [0, -(90.0 + ELEVATION_DEG), 0]))
    face = SC[0] - BALL_MM - GAP_MM  # the manubrium's lateral face
    manubrium = trimesh.creation.box(bounds=[[face - 30, -15, SC[2] - 35], [face, 15, SC[2] + 15]])
    bones = {**_male(), "m_clavicle": clavicle, "m_manubrium": manubrium.subdivide_to_size(max_edge=3, max_iter=10)}
    if rib_depth is not None and lateral:
        inner = SCAPULA[0] + SCAPULA_MM - rib_depth  # the rib's medial face
        rib = trimesh.creation.box(
            bounds=[[inner, SCAPULA[1] - 30, SCAPULA[2] - 10], [inner + 30, SCAPULA[1] + 30, SCAPULA[2] + 10]]
        )
        bones["m_rib"] = rib.subdivide_to_size(max_edge=3, max_iter=10)
    elif rib_depth is not None:
        back = SCAPULA[1] + SCAPULA_MM - rib_depth  # the rib's back face
        rib = trimesh.creation.box(
            bounds=[[SCAPULA[0] - 30, back, SCAPULA[2] - 10], [SCAPULA[0] + 30, back + 10, SCAPULA[2] + 10]]
        )
        bones["m_rib"] = rib.subdivide_to_size(max_edge=3, max_iter=10)
    return bones


def _girdle_female(rib_depth=None, elevate_deg=16.0, lateral=False, ac_open=0.0):
    """Her bones: his, the girdle (clavicle, scapula and the arm) raised `elevate_deg` about the sternoclavicular
    joint, the arm abducted 30 degrees and the humerus turned 20 about its own axis, the forearm flexed 60, and her
    whole body moved. A rib (`rib_depth`, `lateral`) is a trunk bone: it stays. With `ac_open`, her scapula (and the
    arm hanging from it) sits that much farther below her clavicle's acromial end than his."""
    her = {k[2:]: m.copy() for k, m in _girdle_male(rib_depth, lateral).items()}
    flex = _turn_about(ELBOW, [-60.0, 0, 0])
    arm = _turn_about(SHOULDER, [0, 30.0, 0]) @ _turn_about(SHOULDER, [0, 0, 20.0])
    down = pose([0, 0, -ac_open])
    up = _turn_about(SC, [0, -elevate_deg, 0])  # about -y: the lateral end rises
    body = pose([30.0, -40.0, 500.0], [5.0, -8.0, 12.0])
    for k in FOREARM_GROUP:
        her[k].apply_transform(flex)
    for k in ("humerus", *FOREARM_GROUP):
        her[k].apply_transform(arm)
    for k in ("scapula", "humerus", *FOREARM_GROUP):
        her[k].apply_transform(down)
    for k in GIRDLE:
        her[k].apply_transform(up)
    for m in her.values():
        m.apply_transform(body)
    return her


def _girdle_chains(clear=False, turn=False, ribs=("rib",)):
    """`_chains`, with the shoulder girdle (clavicle and scapula) turned about the sternoclavicular joint, its axes
    from the clavicle, and the humerus hanging from it; with `clear`, the scapula kept off the rib, the
    sternoclavicular junction kept; with `turn` too, the scapula (and the arm) kept at the acromioclavicular joint:
    seated on it, and turned about it off the rib."""
    base = _chains()
    ac = {"acromioclavicular": ("clavicle", "scapula")} if turn else {}
    male_ac = {"acromioclavicular": (("m_clavicle",), ("m_scapula",))} if turn else {}
    girdle = repose.Segment(
        "girdle",
        "sternoclavicular",
        bones=("clavicle", "scapula"),
        axis=("clavicle",),
        male_axis=("m_clavicle",),
        clear=repose.Clear(
            "scapula",
            ribs,
            {"sternoclavicular": ("clavicle", "manubrium")},
            {"sternoclavicular": (("m_clavicle",), ("m_manubrium",))},
            joint=ac,
            male_joint=male_ac,
        )
        if clear
        else None,
    )
    return replace(
        base,
        joints={**base.joints, "sternoclavicular": repose.Joint(ball=("clavicle",), socket=("manubrium",))},
        male_joints={
            **base.male_joints,
            "sternoclavicular": repose.Joint(ball=("m_clavicle",), socket=("m_manubrium",)),
        },
        segments=(girdle, replace(base.segments[0], parent="girdle"), base.segments[1]),
    )


def _girdle_gaps(bones, prefix=""):
    p = lambda k: bones[f"{prefix}{k}"]  # noqa: E731
    return joints.joint_gaps(
        {
            "shoulder": (p("humerus"), p("scapula")),
            "sternoclavicular": (p("clavicle"), p("manubrium")),
            "acromioclavicular": (p("clavicle"), p("scapula")),
        }
    )


def test_the_shoulder_girdle_turns_about_the_sternoclavicular_joint():
    """Her clavicle raised 16 degrees about the sternoclavicular joint, her scapula and arm with it (the arm then
    abducted, twisted and flexed, her body moved): re-posed, the girdle turns back as one about that joint, so her
    clavicle's axis lies within 1 degree of his, and the humerus, hanging from it, follows: the shoulder's gap (and the
    sternoclavicular's and acromioclavicular's) is unchanged within 0.5 mm, and every bone lies on his."""
    male = _girdle_male()
    her = _girdle_female()
    log = {}
    out = repose.repose(her, male, _girdle_chains(), log)
    assert _angle(_axis(out["clavicle"]), _axis(male["m_clavicle"])) < 1.0
    assert abs(log["segments"]["girdle"]["turn_deg"] - 16.0) < 0.5
    before, after = _girdle_gaps(her), _girdle_gaps(out)
    for j in ("shoulder", "sternoclavicular", "acromioclavicular"):
        assert abs(after[j]["gap_mm"] - before[j]["gap_mm"]) < 0.5, (j, before[j], after[j])
    for k, m in out.items():
        assert np.abs(m.vertices - male[f"m_{k}"].vertices).max() < 0.5, k
    assert log["joints"]["sternoclavicular"]["to_male_mm"] < 0.5 and log["joints"]["shoulder"]["to_male_mm"] < 0.5
    assert set(log["segments"]) == {"girdle", "humerus", "forearm"} and "clear" not in log["segments"]["girdle"]


@pytest.mark.slow
def test_a_girdle_turned_into_a_rib_is_moved_off_it():
    """His scapula reaches 3 mm into a rib in front of it; hers, raised with her clavicle, is clear of it. Turned back
    to his pose, her scapula is in the rib, so the girdle (with the arm) is moved off it, the least way that brings it
    to 0.9 mm deep at most (about 2.1 mm backwards, recorded), and its sternoclavicular junction stays within its
    limit (his gap plus 2 mm). The humerus follows: its shoulder gap is unchanged."""
    male = _girdle_male(rib_depth=3.0)
    her = _girdle_female(rib_depth=3.0)
    log = {}
    out = repose.repose(her, male, _girdle_chains(clear=True), log)
    clear = log["segments"]["girdle"]["clear"]
    assert clear["needed"] and abs(clear["before"]["rib"]["depth_mm"] - 3.0) < 0.3
    assert clear["after"]["rib"]["depth_mm"] <= 1.0 and clear["passed"]
    t = np.array(clear["translation_mm"])
    assert 1.8 < clear["moved_mm"] <= repose.CLEAR_MAX_MM and t[1] < -1.8, t
    sc = clear["after"]["sternoclavicular"]
    assert sc["depth_mm"] <= 1.0 and sc["forward_gap_mm"] <= clear["limits_mm"]["sternoclavicular"]
    assert abs(clear["limits_mm"]["sternoclavicular"] - (GAP_MM + 2.0)) < 0.3
    for k in GIRDLE:  # each where his is, moved by the translation
        assert np.abs(out[k].vertices - t - male[f"m_{k}"].vertices).max() < 0.5, k
    assert joints.depth_inside([out["scapula"]], [out["rib"]]) <= 1.0
    assert abs(_girdle_gaps(out)["shoulder"]["gap_mm"] - _girdle_gaps(her)["shoulder"]["gap_mm"]) < 0.5


@pytest.mark.slow
def test_a_scapula_turned_into_a_rib_is_turned_off_it_about_the_acromioclavicular_joint():
    """His scapula reaches 3 mm into a rib in front of it; the girdle's turn takes hers there too. With the AC turn,
    the scapula (and the arm hanging from it) is turned about the acromioclavicular joint (where the clavicle's
    acromial end meets the scapula, GAP_MM below its lateral ball), the least turn that leaves it at most 1 mm in the
    rib: about 8 degrees, about x, within the cap, recorded. The AC gap is about kept (a turn about the joint), no
    seat is needed (the AC is in its gate), the girdle needs no move (its sternoclavicular junction is in its gate),
    and the humerus follows: its shoulder gap is unchanged."""
    male = _girdle_male(rib_depth=3.0)
    her = _girdle_female(rib_depth=3.0)
    log = {}
    out = repose.repose(her, male, _girdle_chains(clear=True, turn=True), log)
    clear = log["segments"]["girdle"]["clear"]
    turn = clear["turn"]
    assert clear["needed"] and clear["passed"] and clear["after"]["rib"]["depth_mm"] <= 1.0
    assert turn["joint"] == "acromioclavicular" and turn["limit_deg"] == repose.CLEAR_TURN_MAX_DEG
    assert (
        3.0 < turn["turned_deg"] <= repose.CLEAR_TURN_MAX_DEG
        and abs(turn["rotation_deg"][0]) > 0.9 * turn["turned_deg"]
    )
    pivot = np.array(turn["pivot_mm"])  # the joint: between the clavicle's acromial end and the scapula
    assert np.linalg.norm(pivot - (AC - [0, 0, BALL_MM + GAP_MM / 2])) < 2.0
    assert clear["moved_mm"] == 0.0 and clear["seat"] is None
    ac = clear["after"]["acromioclavicular"]
    assert abs(ac["forward_gap_mm"] - GAP_MM) < 0.3 and ac["forward_gap_mm"] <= clear["limits_mm"]["acromioclavicular"]
    R = Rotation.from_rotvec(np.deg2rad(turn["rotation_deg"])).as_matrix()
    assert np.abs(out["scapula"].vertices - (pivot + (male["m_scapula"].vertices - pivot) @ R.T)).max() < 0.5
    assert np.abs(out["clavicle"].vertices - male["m_clavicle"].vertices).max() < 0.5
    assert abs(_girdle_gaps(out)["shoulder"]["gap_mm"] - _girdle_gaps(her)["shoulder"]["gap_mm"]) < 0.5
    assert _angle(_axis(out["humerus"]), _axis(male["m_humerus"])) < 2.0


@pytest.mark.slow
def test_a_scapula_the_capped_turn_and_move_cannot_clear_fails_the_gate():
    """His scapula reaches 10 mm into a thick rib on its lateral side. The AC turn is capped (CLEAR_TURN_MAX_DEG:
    about 5 mm at the scapula's centre) and the move after it may not push the clavicle more than 1 mm into the
    manubrium (about 2.8 mm medially), so the scapula stays in the rib: the clear is recorded as failed, its turn at
    most the cap, the sternoclavicular junction still within its gate (it holds firm), and the scapula more than 1 mm
    in the rib, as the export's gate would judge it."""
    male = _girdle_male(rib_depth=10.0, lateral=True)
    her = _girdle_female(rib_depth=10.0, lateral=True)
    log = {}
    out = repose.repose(her, male, _girdle_chains(clear=True, turn=True), log)
    clear = log["segments"]["girdle"]["clear"]
    assert clear["needed"] and not clear["passed"]
    assert 0.0 < clear["turn"]["turned_deg"] <= repose.CLEAR_TURN_MAX_DEG + 1e-9
    assert clear["moved_mm"] <= repose.CLEAR_MAX_MM
    assert clear["after"]["sternoclavicular"]["depth_mm"] <= 1.0
    assert joints.depth_inside([out["scapula"]], [out["rib"]]) > joints.DEPTH_MM


@pytest.mark.slow
def test_a_scapula_off_the_clavicles_acromial_end_is_seated_on_it():
    """Her scapula (with the arm) sits 6 mm farther below her clavicle's acromial end than his: the AC gap is 8 mm, out
    of its gate (his 2 mm plus 2). After the girdle's turn it is seated on the clavicle: translated, within the bound
    (CLEAR_MAX_MM), toward his gap, about 6 mm up, recorded. Every bone then lies on his and the humerus follows."""
    male = _girdle_male()
    her = _girdle_female(ac_open=6.0)
    log = {}
    out = repose.repose(her, male, _girdle_chains(clear=True, turn=True, ribs=()), log)
    clear = log["segments"]["girdle"]["clear"]
    seat = clear["seat"]
    assert clear["needed"] and clear["passed"] and clear["turn"] is None
    assert abs(clear["before"]["acromioclavicular"]["forward_gap_mm"] - (GAP_MM + 6.0)) < 0.3
    assert seat["joint"] == "acromioclavicular" and 5.0 < seat["moved_mm"] <= repose.CLEAR_MAX_MM
    assert seat["limit_mm"] == repose.CLEAR_MAX_MM and seat["translation_mm"][2] > 5.0
    ac = clear["after"]["acromioclavicular"]
    assert abs(ac["forward_gap_mm"] - GAP_MM) < 0.3
    for k, m in out.items():
        assert np.abs(m.vertices - male[f"m_{k}"].vertices).max() < 0.5, k
    assert abs(_girdle_gaps(out)["shoulder"]["gap_mm"] - _girdle_gaps(her)["shoulder"]["gap_mm"]) < 0.5


@pytest.mark.slow
def test_a_scapula_too_far_off_the_clavicle_for_the_bound_fails():
    """Her scapula sits 16 mm farther below her clavicle's acromial end than his (an 18 mm AC gap): the seat moves it
    the full bound, 10 mm, and the AC gap stays over its limit. The clear is recorded as failed."""
    male = _girdle_male()
    her = _girdle_female(ac_open=16.0)
    log = {}
    repose.repose(her, male, _girdle_chains(clear=True, turn=True, ribs=()), log)
    clear = log["segments"]["girdle"]["clear"]
    assert clear["needed"] and not clear["passed"]
    assert 0.95 * repose.CLEAR_MAX_MM < clear["seat"]["moved_mm"] <= repose.CLEAR_MAX_MM + 1e-9
    ac = clear["after"]["acromioclavicular"]
    assert ac["forward_gap_mm"] > clear["limits_mm"]["acromioclavicular"]


@pytest.mark.slow
def test_a_seat_with_a_depth_limit_aims_no_deeper():
    """His bones may overlap where hers may not (his femoral head sits 1.2 mm into his hip bone; the gate allows 1
    mm): a seat with a depth limit aims at his gap, but no deeper than the limit."""
    male = _male()
    male["m_peg"] = trimesh.creation.box([10, 10, 10])
    male["m_hole"] = trimesh.creation.box([10, 10, 10]).apply_translation([0, 0, 8.0])  # 2 mm into the peg
    her, _ = _female()
    chains = _chains()
    seat = repose.Seat(
        {"forearm": ("forearm", "humerus")}, {"forearm": (("m_peg",), ("m_hole",))}, depth_limit=repose.SEAT_DEPTH_MM
    )
    log = {}
    repose.repose(
        her, male, replace(chains, segments=(chains.segments[0], replace(chains.segments[1], seat=seat))), log
    )
    report = log["segments"]["forearm"]["seat"]
    assert abs(report["male_targets_mm"]["forearm"] + 2.0) < 0.3
    assert report["gate"]["targets_mm"]["forearm"] == -repose.SEAT_DEPTH_MM
    assert (
        report["after"]["forearm"]["depth_mm"] <= 1.0
        and abs(report["after"]["forearm"]["gap_mm"] + repose.SEAT_DEPTH_MM) < 0.5
    )


# --- a segment's roll ------------------------------------------------------------------------------------------------


def test_a_round_clavicles_roll_is_set_by_the_scapula():
    """Her clavicle is a plain rod: its cross-section says nothing of its roll. A flat plate rides on it, as a scapula
    does. Raised, and rolled 25 degrees about its own length, the girdle's turn lays the plate as his lies when it sets
    the roll, and the report says how far that was from where the cross-section would have put it."""
    rod = trimesh.creation.cylinder(radius=6, height=130, sections=48).subdivide_to_size(6, max_iter=10)
    rod.apply_transform(pose([65.0, 0, 0], [0, 90.0, 0]))
    plate = trimesh.creation.box((60, 12, 110)).subdivide_to_size(6, max_iter=10)
    plate.apply_transform(pose([110.0, 0, -60.0], [0, 0, 20.0]))
    raise_and_roll = pose([4.0, -3.0, 9.0], [0, -16.0, 0]) @ pose([0, 0, 0], [25.0, 0, 0])
    her = [m.copy().apply_transform(raise_and_roll) for m in (rod, plate)]
    joint = raise_and_roll[:3, 3]
    R, report = repose.segment_turn([her[0]], joint, [rod], np.zeros(3), ([her[1]], [plate]))
    assert _angle(R @ raise_and_roll[:3, 0], np.array([1.0, 0, 0])) < 0.5
    left = np.rad2deg(np.arccos((np.trace(R @ raise_and_roll[:3, :3]) - 1) / 2))
    assert left < 3.0  # of 25: a plate's plain faces slide a little on each other in the fit
    _, without = repose.segment_turn([her[0]], joint, [rod], np.zeros(3))
    assert "rolled_deg" in report and "rolled_deg" not in without
