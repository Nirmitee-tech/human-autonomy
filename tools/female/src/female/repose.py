"""Re-posing: her bones turned, joint by joint, into the male's standing pose, so that switching sex does not make the
body jump (design spec §9.8).

Her bones lie as she lay in the CT (RAS mm); the male's BodyParts3D bones (`warp.load_bp3d`, RAS mm too) stand. Every
bone first takes one rigid transform, the root (`root_fit`): her pelvis and lumbar spine fitted onto his, on the bones
both have. Each limb is then walked from the trunk outwards (`Chains.segments`, a parent before its children). A
segment (one bone, or a rigid group: a forearm with its hand, a foot) is turned about its proximal joint's centre
(`joint_centres`) so that its principal axis lies along his, and then about that axis so that its secondary axis lies
closest to his (`segment_turn`). Its children carry its turn before they get their own. Bones in no segment (the trunk,
the skull) keep the root alone.

A rigid group that is a scaled copy of his own group (`female.limbs`, `female.legs`) has his axes exactly, turned and
scaled, so after its turn it lies in his arrangement and orientation.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass

import numpy as np
import trimesh

from female.frames import _apply, icp, kabsch
from female.joints import SignedDistance, _points
from female.limbs import _role
from female.warp import _describe, _sample

CENTRE_DENSITY = 1.0  # surface samples per mm^2 when finding a joint's contact zone
BAND_MM = 10.0  # a joint's contact zone: the ball's surface within this of its nearest approach to the socket
ROOT_SAMPLES = 4000  # surface points per bone for the root fit
ORDINALS = ("First", "Second", "Third", "Fourth", "Fifth")
ROOT_NAMES = ("Right hip bone", "Left hip bone", "Sacrum", *(f"{o} lumbar vertebra" for o in ORDINALS))


@dataclass(frozen=True)
class Joint:
    """A joint: the bones whose rounded surface it turns about (`ball`: a femoral head, the humerus's condyles, the
    talus's dome) and the bones that meet them (`socket`)."""

    ball: tuple[str, ...]
    socket: tuple[str, ...]


@dataclass(frozen=True)
class Segment:
    """A part of a limb turned as one rigid body about its proximal `joint`: her `bones` (its children's not
    included), the ones of them that set its axes (`axis`) and his counterparts of those (`male_axis`); `parent`, the
    segment it hangs from (None: the trunk)."""

    name: str
    joint: str
    bones: tuple[str, ...]
    axis: tuple[str, ...]
    male_axis: tuple[str, ...]
    parent: str | None = None


@dataclass(frozen=True)
class Chains:
    """What `repose` turns: the root's bones (her key -> his keys), the joints in her bones (`joints`) and the same
    joints in his (`male_joints`, by the same names), and the segments, a parent before its children."""

    root: Mapping[str, tuple[str, ...]]
    joints: Mapping[str, Joint]
    male_joints: Mapping[str, Joint]
    segments: tuple[Segment, ...]


# --- joints ----------------------------------------------------------------------------------------------------------


def sphere_fit(points: np.ndarray) -> tuple[np.ndarray, float]:
    """Least-squares sphere through `points` (algebraic): its centre and radius."""
    p = np.asarray(points, float)
    x = np.linalg.lstsq(np.c_[2 * p, np.ones(len(p))], (p**2).sum(1), rcond=None)[0]
    return x[:3], float(np.sqrt(x[3] + x[:3] @ x[:3]))


def joint_centre(ball: Sequence[trimesh.Trimesh], socket: Sequence[trimesh.Trimesh]) -> tuple[np.ndarray, float]:
    """A joint's centre: the sphere fitted to the ball's surface where it meets the socket (its points within BAND_MM
    of its nearest approach: `joints.SignedDistance`). For a ball joint it is the head's centre; for a hinge, a point
    on its axis (the humerus's condyles, the talus's dome). Returns the centre and the sphere's radius."""
    sd = SignedDistance(trimesh.util.concatenate(list(socket)), CENTRE_DENSITY)
    points = np.vstack([_points(m, CENTRE_DENSITY) for m in ball])
    s = sd(points)
    return sphere_fit(points[s <= s.min() + BAND_MM])


def _centres(bones: Mapping[str, trimesh.Trimesh], joints: Mapping[str, Joint]) -> dict[str, tuple[np.ndarray, float]]:
    return {name: joint_centre([bones[k] for k in j.ball], [bones[k] for k in j.socket]) for name, j in joints.items()}


def joint_centres(bones: Mapping[str, trimesh.Trimesh], joints: Mapping[str, Joint]) -> dict[str, np.ndarray]:
    """The centre (`joint_centre`) of each of `joints` (name -> Joint, keys of `bones`)."""
    return {name: c for name, (c, _) in _centres(bones, joints).items()}


# --- axes ------------------------------------------------------------------------------------------------------------


def _moments(meshes: Sequence[trimesh.Trimesh]) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """The surface's centroid and second moments (exact, over its triangles), and each triangle's centroid and area."""
    tris = np.vstack([m.triangles for m in meshes])
    area = np.linalg.norm(np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0]), axis=1) / 2
    mid = tris.mean(1)
    mean = (area[:, None] * mid).sum(0) / area.sum()
    v = tris - mean
    s = v.sum(1)
    # over a triangle with corners a, b, c: integral of x x^T dA = A/12 (sum of v v^T over corners + (a+b+c)(a+b+c)^T)
    second = (np.einsum("f,fij,fik->jk", area, v, v) + np.einsum("f,fj,fk->jk", area, s, s)) / (12 * area.sum())
    return mean, second, mid, area


def principal_frame(meshes: Sequence[trimesh.Trimesh], joint: np.ndarray) -> dict:
    """The principal axes of a segment's surface: `frame` (columns e1, e2, e3: e1 the long axis, pointing away from
    `joint`; e3 = e1 x e2), the spread along each (`sd_mm`), and the surface's skewness along e2 and e3 (`skew`)."""
    mean, second, mid, area = _moments(meshes)
    w, V = np.linalg.eigh(second)
    w, V = w[::-1], V[:, ::-1]
    e1 = V[:, 0] if (mean - joint) @ V[:, 0] >= 0 else -V[:, 0]
    frame = np.c_[e1, V[:, 1], np.cross(e1, V[:, 1])]
    t = (mid - mean) @ frame[:, 1:]
    skew = (area[:, None] * t**3).sum(0) / area.sum() / w[1:] ** 1.5
    return {"centroid": mean, "frame": frame, "sd_mm": np.sqrt(np.maximum(w, 0)), "skew": skew}


def segment_turn(
    her: Sequence[trimesh.Trimesh], her_joint: np.ndarray, his: Sequence[trimesh.Trimesh], his_joint: np.ndarray
) -> tuple[np.ndarray, dict]:
    """The rotation (3x3) that lays her segment's principal axis along his (`principal_frame`, each pointing away from
    its own joint) and then turns it about that axis so that her secondary axis lies closest to his. A secondary axis's
    sign is set by the surface's skew: hers is flipped (with her third axis) if her skews along the two disagree with
    his. Returns the rotation and a report."""
    a, b = principal_frame(her, her_joint), principal_frame(his, his_joint)
    flipped = bool(a["skew"] @ b["skew"] < 0)
    if flipped:
        a["frame"][:, 1:] *= -1
        a["skew"] = -a["skew"]
    R = b["frame"] @ a["frame"].T
    cos = np.clip(a["frame"][:, 0] @ b["frame"][:, 0], -1.0, 1.0)
    report = {
        "turn_deg": round(float(np.rad2deg(np.arccos(np.clip((np.trace(R) - 1) / 2, -1.0, 1.0)))), 2),
        "axis_off_deg": round(float(np.rad2deg(np.arccos(cos))), 2),
        "her_sd_mm": np.round(a["sd_mm"], 2).tolist(),
        "his_sd_mm": np.round(b["sd_mm"], 2).tolist(),
        "her_skew": np.round(a["skew"], 3).tolist(),
        "his_skew": np.round(b["skew"], 3).tolist(),
        "secondary_flipped": flipped,
    }
    return R, report


# --- the root --------------------------------------------------------------------------------------------------------


def root_fit(
    her: Mapping[str, trimesh.Trimesh], his: Mapping[str, Sequence[trimesh.Trimesh]]
) -> tuple[np.ndarray, float]:
    """The rigid transform (4x4, no scale) fitting her root bones (`her`: key -> mesh) onto his (`his`: the same keys
    -> his meshes of that bone): started from the bones' centroids paired (`frames.kabsch`), refined by ICP of their
    surfaces (`frames.icp`, ROOT_SAMPLES points per bone). Returns it and the RMS (mm)."""
    keys = sorted(her)
    if len(keys) < 3:
        raise ValueError("the root needs at least three bones")
    his_bone = {k: trimesh.util.concatenate(list(his[k])) for k in keys}
    init = kabsch(np.array([her[k].centroid for k in keys]), np.array([his_bone[k].centroid for k in keys]))
    src = np.vstack([_sample(her[k], ROOT_SAMPLES, seed=i) for i, k in enumerate(keys)])
    dst = np.vstack([_sample(his_bone[k], ROOT_SAMPLES, seed=i) for i, k in enumerate(keys)])
    return icp(src, dst, init)


# --- the walk --------------------------------------------------------------------------------------------------------


def _moved(mesh: trimesh.Trimesh, T: np.ndarray) -> trimesh.Trimesh:
    return trimesh.Trimesh(_apply(mesh.vertices, T), mesh.faces.copy(), process=False)


def _about(centre: np.ndarray, R: np.ndarray) -> np.ndarray:
    T = np.eye(4)
    T[:3, :3] = R
    T[:3, 3] = centre - R @ centre
    return T


def _carried(segments: Sequence[Segment]) -> dict[str, list[str]]:
    """Each segment's bones and its descendants' (what its turn moves)."""
    names = [s.name for s in segments]
    for i, s in enumerate(segments):
        if s.parent is not None and s.parent not in names[:i]:
            raise ValueError(f"segment {s.name!r}: its parent {s.parent!r} must come before it")
    out = {s.name: list(s.bones) for s in segments}
    for s in reversed(segments):
        if s.parent is not None:
            out[s.parent] += out[s.name]
    return out


def repose(
    bones: Mapping[str, trimesh.Trimesh],
    male_bones: Mapping[str, trimesh.Trimesh],
    chains: Chains,
    log: dict | None = None,
) -> dict[str, trimesh.Trimesh]:
    """Her `bones` (key -> mesh, RAS mm) in the male's pose: the root (`root_fit`) for every bone, then each segment
    of `chains` turned about its joint (`segment_turn`), carrying its descendants. `male_bones` are his (keys as
    `chains` names them, the same frame). Returns new meshes (same keys, faces and vertex order). Given a `log`, fills
    it with the root, each segment's turn, and each joint's centre in her CT pose, after re-posing and in his."""
    T0, rms = root_fit(
        {k: bones[k] for k in chains.root}, {k: [male_bones[i] for i in v] for k, v in chains.root.items()}
    )
    current = {k: T0 for k in bones}  # each bone's transform so far
    centres = _centres(bones, chains.joints)
    his_centres = _centres(male_bones, chains.male_joints)
    carried = _carried(chains.segments)
    turns = {}
    for seg in chains.segments:
        T = current[seg.bones[0]]
        joint = chains.joints[seg.joint]
        if any(not np.array_equal(current[k], T) for k in (*seg.bones, *joint.ball, *joint.socket)):
            raise ValueError(f"segment {seg.name!r}: its bones and its joint's have moved apart before its turn")
        centre = _apply(centres[seg.joint][0][None], T)[0]
        her = [_moved(bones[k], T) for k in seg.axis]
        R, report = segment_turn(her, centre, [male_bones[k] for k in seg.male_axis], his_centres[seg.joint][0])
        turn = _about(centre, R)
        for k in carried[seg.name]:
            current[k] = turn @ current[k]
        turns[seg.name] = {"joint": seg.joint, "centre_mm": np.round(centre, 2).tolist(), **report}
    out = {k: _moved(m, current[k]) for k, m in bones.items()}
    if log is not None:
        after = _centres(out, chains.joints)
        log["root"] = {"rms_mm": round(rms, 3), "bones": sorted(chains.root), **_describe(T0)}
        log["segments"] = turns
        log["joints"] = {
            name: {
                "ct_mm": np.round(centres[name][0], 2).tolist(),
                "reposed_mm": np.round(after[name][0], 2).tolist(),
                "male_mm": np.round(his_centres[name][0], 2).tolist(),
                "to_male_mm": round(float(np.linalg.norm(after[name][0] - his_centres[name][0])), 2),
                "radius_mm": round(after[name][1], 2),
                "male_radius_mm": round(his_centres[name][1], 2),
            }
            for name in chains.joints
        }
    return out


# --- the female skeleton's chains ------------------------------------------------------------------------------------


def skeleton_chains(rows: Collection) -> Chains:
    """The chains of the female skeleton (`export.load_bones` rows: her keys are file IDs, his BodyParts3D file IDs).

    - Root: her hip bones, sacrum and L1-L5 onto his (she also has an L6, which he has not: it is left out).
    - Per side: the femur (with the patella, which rides on its trochlea) about the hip; the tibia with the fibula
      about the knee; the foot (all its bones, one rigid copy of his) about the ankle, its axes from all of it; the
      humerus about the shoulder; the forearm and hand (one rigid copy of his) about the elbow, its axes from the
      radius and ulna.
    - Joints: those, and (for the record) the wrist, each metacarpophalangeal and each interphalangeal joint.
    """
    by_name = {r.name: r for r in rows}

    def her(names: Collection[str]) -> tuple[str, ...]:
        return tuple(by_name[n].file_id for n in names)

    def his(names: Collection[str]) -> tuple[str, ...]:
        return tuple(i for n in names for i in by_name[n].male_ids)

    joints, male_joints, segments = {}, {}, []

    def joint(name: str, ball: Sequence[str], socket: Sequence[str]) -> None:
        joints[name] = Joint(her(ball), her(socket))
        male_joints[name] = Joint(his(ball), his(socket))

    for side in ("left", "right"):
        S = side.capitalize()
        femur, tibia, fibula, humerus = (f"{S} {b}" for b in ("femur", "tibia", "fibula", "humerus"))
        radius, ulna = f"{S} radius", f"{S} ulna"
        joint(f"hip {side}", [femur], [f"{S} hip bone"])
        joint(f"knee {side}", [femur], [tibia])
        joint(f"ankle {side}", [f"{S} talus"], [tibia, fibula])
        joint(f"shoulder {side}", [humerus], [f"{S} scapula"])
        joint(f"elbow {side}", [humerus], [radius, ulna])
        arm = sorted(r.name for r in rows if r.source == "template" and r.region == "Upper limb" and r.side == side)
        role = {_role(n)[1]: n for n in arm}
        joint(f"wrist {side}", [role["scaphoid"], role["lunate"], role["triquetral"]], [radius])
        for d in range(1, 6):
            joint(f"mcp{d} {side}", [role[str(d)]], [role[f"proximal {d}"]])
        joint(f"ip1 {side}", [role["proximal 1"]], [role["distal 1"]])
        for d in range(2, 6):
            joint(f"pip{d} {side}", [role[f"proximal {d}"]], [role[f"middle {d}"]])
            joint(f"dip{d} {side}", [role[f"middle {d}"]], [role[f"distal {d}"]])
        foot = sorted(r.name for r in rows if r.source == "template" and r.region == "Lower limb" and r.side == side)
        segments += [
            Segment(f"femur {side}", f"hip {side}", her([femur, f"{S} patella"]), her([femur]), his([femur])),
            Segment(
                f"leg {side}",
                f"knee {side}",
                her([tibia, fibula]),
                her([tibia, fibula]),
                his([tibia, fibula]),
                f"femur {side}",
            ),
            Segment(f"foot {side}", f"ankle {side}", her(foot), her(foot), his(foot), f"leg {side}"),
            Segment(f"humerus {side}", f"shoulder {side}", her([humerus]), her([humerus]), his([humerus])),
            Segment(
                f"forearm {side}",
                f"elbow {side}",
                her(arm),
                her([radius, ulna]),
                his([radius, ulna]),
                f"humerus {side}",
            ),
        ]
    root = {by_name[n].file_id: by_name[n].male_ids for n in ROOT_NAMES}
    return Chains(root=root, joints=joints, male_joints=male_joints, segments=tuple(segments))
