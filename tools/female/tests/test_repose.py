from dataclasses import replace

import numpy as np
import pytest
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


def test_skeleton_chains_cover_the_skeleton():
    """The female skeleton's chains: the root on the pelvis; the thorax bent over her six lumbar levels and the head
    over her seven cervical ones; five segments a side (the forearm with all 29 hand bones, seated again at the elbow;
    the femur at the hip, both ways, and the leg at the knee; the foot with all 27 of its parts); every bone moved by one of them at most, all 270 accounted for; 20 joints a
    side."""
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
        for seg, n in (("femur", 2), ("leg", 2), ("foot", 27), ("humerus", 1), ("forearm", 29))
    }
    moved = [k for s in chains.segments for k in s.bones]
    assert len(moved) == len(set(moved)) == 122
    lumbar = [k for lv in thorax.levels for k in lv.bones]
    assert len(lumbar) == 12 and not set(lumbar) & set(thorax.carried)
    every = set(chains.root) | {by_name["Coccyx"]} | set(lumbar) | set(thorax.carried) | set(moved)
    assert len(every) == 270
    for s in chains.segments:
        assert all(by_id[k].side == s.name.split()[1] for k in s.bones), s.name
        assert s.seat is not None or s.name.startswith(("humerus", "foot"))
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
    assert len(chains.joints) == len(chains.male_joints) == 40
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
