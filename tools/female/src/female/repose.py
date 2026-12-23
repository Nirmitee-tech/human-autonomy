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

The shoulder girdle (a clavicle with its scapula) is such a segment too, turned about the sternoclavicular joint by its
clavicle's axes; the arm hangs from it. The turn lays the scapula over her ribcage where his lies over his, so it may
end inside a rib, and her scapula may sit off her clavicle's acromial end: the scapula (with the arm) is then seated on
the clavicle's end and turned off the ribs about the acromioclavicular joint, and the girdle moved if its clavicle is
out of its junction with the manubrium (`Clear`, `joints.seat_clear`).
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field

import numpy as np
import trimesh
from scipy.spatial.transform import Rotation

from female.frames import _apply, icp, kabsch
from female.joints import (
    CLEAR_MAX_MM,
    CLEAR_TURN_MAX_DEG,
    DEPTH_MM,
    SignedDistance,
    _points,
    bone_end,
    contact_centre,
    joint_gaps,
    joint_targets,
    junction_limit,
    seat_clear,
    seat_joint,
)
from female.limbs import ORDINALS, _role
from female.warp import _describe, _sample

CENTRE_DENSITY = 1.0  # surface samples per mm^2 when finding a joint's contact zone
BAND_MM = 10.0  # a joint's contact zone: the ball's surface within this of its nearest approach to the socket
ROOT_SAMPLES = 4000  # surface points per bone for the root and bend fits
SEAT_DEPTH_MM = DEPTH_MM - 0.1  # a seat bound by the joint gate's depth (1 mm) aims this deep at most: the gaps
# it reports are measured more finely than it searches, by about 0.05 mm
LEVEL_CAP_DEG = 6.0  # a bend's share over this at a spinal level is recorded and warned of (and applied in full)
FIRST_WORDS = tuple(o.capitalize() for o in ORDINALS)  # `limbs.ORDINALS` as a name begins ("First thoracic...")
ROOT_NAMES = ("Right hip bone", "Left hip bone", "Sacrum")  # her coccyx rides with them (he has none to fit it to)
LUMBAR = FIRST_WORDS[:6]  # her lumbar vertebrae (she has six)
CERVICAL = ("Atlas", "Axis", *(f"{o} cervical vertebra" for o in FIRST_WORDS[2:7]))


@dataclass(frozen=True)
class Joint:
    """A joint: the bones whose rounded surface it turns about (`ball`: a femoral head, the humerus's condyles, the
    talus's dome) and the bones that meet them (`socket`)."""

    ball: tuple[str, ...]
    socket: tuple[str, ...]


@dataclass(frozen=True)
class Seat:
    """A joint seated again after its segment's turn (`joints.seat_joint`): `pairs`, name -> (a bone of the segment,
    the bone it meets), her keys; `male_pairs`, the same pairs in his bones (his meshes of each); his gaps there,
    times `scale` (the segment's size over his), are the targets. With `both`, the gaps are measured both ways
    (`joints.joint_gaps`), for a joint whose socket is a hollow shell (her hip bone). With `depth_limit`, no target
    is deeper than that (his femoral head sits 1.2 mm into his hip bone; hers may sit at most 1 mm into hers)."""

    pairs: Mapping[str, tuple[str, str]]
    male_pairs: Mapping[str, tuple[tuple[str, ...], tuple[str, ...]]]
    scale: float = 1.0
    both: bool = False
    depth_limit: float | None = None


@dataclass(frozen=True)
class Clear:
    """A turned segment kept off bones it must not enter and at its joint (`joints.seat_clear`, `_clear`).

    - `bone` (her key: the scapula) may reach at most DEPTH_MM inside any of `fixed` (her ribs).
    - Each junction of `keep` (name -> (a bone of the segment, the bone outside it that it meets), her keys;
      `male_keep`, the same in his bones) must stay within the junction gate: its gap (forward) at most
      `joints.junction_limit` of his gap there, and no point more than DEPTH_MM inside the other, both ways.
    - So must `joint` (at most one: name -> (the bone that stays, `bone`, which moves with all below it), both of the
      segment; `male_joint`, his), its gap measured from the end of the bone that stays (`joints.bone_end`: the
      clavicle's acromial end, its lateral END_MM).

    If one is not, in turn, each only if still needed: `bone` and all below it are seated on the joint (translated, at
    most CLEAR_MAX_MM, toward his gap there); then turned about the joint, at most CLEAR_TURN_MAX_DEG, the least turn
    that takes it out of the fixed bones; then the segment and its descendants are moved, at most CLEAR_MAX_MM, the
    least that brings every one within. Each aims `joints.CLEAR_MARGIN_MM` inside each limit."""

    bone: str
    fixed: tuple[str, ...]
    keep: Mapping[str, tuple[str, str]]
    male_keep: Mapping[str, tuple[tuple[str, ...], tuple[str, ...]]]
    joint: Mapping[str, tuple[str, str]] = field(default_factory=dict)
    male_joint: Mapping[str, tuple[tuple[str, ...], tuple[str, ...]]] = field(default_factory=dict)


@dataclass(frozen=True)
class Segment:
    """A part of a limb turned as one rigid body about its proximal `joint`: her `bones` (its children's not
    included), the ones of them that set its axes (`axis`) and his counterparts of those (`male_axis`); `parent`, the
    segment it hangs from (None: the trunk); `seat`, its joint seated again after the turn (None: not); `clear`, kept
    off bones after the turn and seat (None: not); `roll`, the bones that set the turn about the axis in place of the
    axis bones' own cross-section, and his (`male_roll`): for an axis bone too round to tell (a clavicle)."""

    name: str
    joint: str
    bones: tuple[str, ...]
    axis: tuple[str, ...]
    male_axis: tuple[str, ...]
    parent: str | None = None
    seat: Seat | None = None
    clear: Clear | None = None
    roll: tuple[str, ...] = ()
    male_roll: tuple[str, ...] = ()


@dataclass(frozen=True)
class Level:
    """A level of the spine: its `bones` (a vertebra and the disc under it), and what it turns about: the centroid of
    the one bone `centre` names (the disc), or, given two, where they meet (`joints.contact_centre`: the atlas, which
    has no disc, on the axis)."""

    bones: tuple[str, ...]
    centre: tuple[str, ...]


@dataclass(frozen=True)
class Bend:
    """A bend of the spine: the rotation that best lays her `fit` bones (her key -> his keys) on his, spread equally
    over `levels` (bottom to top). Each level turns its bones, the levels above and `carried` (what rides on the
    top level: a thorax and all it carries, a head)."""

    name: str
    levels: tuple[Level, ...]
    carried: tuple[str, ...]
    fit: Mapping[str, tuple[str, ...]]


@dataclass(frozen=True)
class Chains:
    """What `repose` turns: the root's bones (her key -> his keys), the joints in her bones (`joints`) and the same
    joints in his (`male_joints`, by the same names), the segments (a parent before its children) and the bends of
    the spine (`bends`, in order: each may carry the next)."""

    root: Mapping[str, tuple[str, ...]]
    joints: Mapping[str, Joint]
    male_joints: Mapping[str, Joint]
    segments: tuple[Segment, ...]
    bends: tuple[Bend, ...] = ()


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
    her: Sequence[trimesh.Trimesh],
    her_joint: np.ndarray,
    his: Sequence[trimesh.Trimesh],
    his_joint: np.ndarray,
    roll: tuple[Sequence[trimesh.Trimesh], Sequence[trimesh.Trimesh]] | None = None,
) -> tuple[np.ndarray, dict]:
    """The rotation (3x3) that lays her segment's principal axis along his (`principal_frame`, each pointing away from
    its own joint) and then turns it about that axis so that her secondary axis lies closest to his. A secondary axis's
    sign is set by the surface's skew: hers is flipped (with her third axis) if her skews along the two disagree with
    his. Given `roll` (bones of hers that ride on the segment, and his), the turn about the axis is instead the one that
    brings those nearest the way his lie (`rigid_fit`'s rotation, its part about the axis). Returns the rotation and a
    report."""
    a, b = principal_frame(her, her_joint), principal_frame(his, his_joint)
    flipped = bool(a["skew"] @ b["skew"] < 0)
    if flipped:
        a["frame"][:, 1:] *= -1
        a["skew"] = -a["skew"]
    R = b["frame"] @ a["frame"].T
    rolled = None
    if roll is not None:
        fit, _ = rigid_fit({"roll": trimesh.util.concatenate(list(roll[0]))}, {"roll": list(roll[1])})
        x, y, z, w = Rotation.from_matrix(fit[:3, :3] @ R.T).as_quat()
        axis = b["frame"][:, 0]
        by = Rotation.from_rotvec(2 * np.arctan2(axis @ [x, y, z], w) * axis)
        R = by.as_matrix() @ R
        rolled = round(float(np.rad2deg(by.as_rotvec() @ axis)), 2)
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
    if rolled is not None:
        report["rolled_deg"] = rolled  # from where the axis bones' cross-section would have put it
    return R, report


# --- the root --------------------------------------------------------------------------------------------------------


def rigid_fit(
    her: Mapping[str, trimesh.Trimesh], his: Mapping[str, Sequence[trimesh.Trimesh]]
) -> tuple[np.ndarray, float]:
    """The rigid transform (4x4, no scale) fitting her bones (`her`: key -> mesh) onto his (`his`: the same keys -> his
    meshes of that bone): started from the bones' centroids paired (`frames.kabsch`; with fewer than three bones, from
    their centroid alone), refined by ICP of their surfaces (`frames.icp`, ROOT_SAMPLES points per bone). Returns it and
    the RMS (mm)."""
    keys = sorted(her)
    his_bone = {k: trimesh.util.concatenate(list(his[k])) for k in keys}
    a = np.array([her[k].centroid for k in keys])
    b = np.array([his_bone[k].centroid for k in keys])
    if len(keys) >= 3:
        init = kabsch(a, b)
    else:
        init = np.eye(4)
        init[:3, 3] = b.mean(0) - a.mean(0)
    src = np.vstack([_sample(her[k], ROOT_SAMPLES, seed=i) for i, k in enumerate(keys)])
    dst = np.vstack([_sample(his_bone[k], ROOT_SAMPLES, seed=i) for i, k in enumerate(keys)])
    return icp(src, dst, init)


def root_fit(
    her: Mapping[str, trimesh.Trimesh], his: Mapping[str, Sequence[trimesh.Trimesh]]
) -> tuple[np.ndarray, float]:
    """The root: `rigid_fit` of her root bones onto his (at least three bones)."""
    if len(her) < 3:
        raise ValueError("the root needs at least three bones")
    return rigid_fit(her, his)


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


def _bend(
    bones: Mapping[str, trimesh.Trimesh],
    male_bones: Mapping[str, trimesh.Trimesh],
    bend: Bend,
    current: dict[str, np.ndarray],
) -> dict:
    """Apply a bend to `current` (each bone's transform so far, updated in place): the rotation of the rigid fit of
    her `bend.fit` bones (as they are now) onto his, its angle shared equally by the levels (a share over
    LEVEL_CAP_DEG is applied in full and recorded as `capped`); each level, bottom to top, turned about its centre (as
    it is by then). Returns the angles."""
    T, rms = rigid_fit(
        {k: _moved(bones[k], current[k]) for k in bend.fit},
        {k: [male_bones[i] for i in v] for k, v in bend.fit.items()},
    )
    rotvec = Rotation.from_matrix(T[:3, :3]).as_rotvec()
    total = float(np.rad2deg(np.linalg.norm(rotvec)))
    share = total / len(bend.levels)
    axis = rotvec / (np.linalg.norm(rotvec) or 1.0)
    R = Rotation.from_rotvec(np.deg2rad(share) * axis).as_matrix()
    levels = []
    for i, level in enumerate(bend.levels):
        parts = [_moved(bones[k], current[k]) for k in level.centre]
        centre = parts[0].centroid if len(parts) == 1 else contact_centre(*parts)
        turn = _about(centre, R)
        for k in {k for lv in bend.levels[i:] for k in lv.bones} | set(bend.carried):
            current[k] = turn @ current[k]
        levels.append({"bones": list(level.bones), "centre_mm": np.round(centre, 2).tolist()})
    return {
        "fit_rms_mm": round(rms, 3),
        "turn_deg": round(total, 3),
        "axis": np.round(axis, 4).tolist(),
        "required_per_level_deg": round(share, 3),
        "per_level_deg": round(share, 3),
        "cap_deg": LEVEL_CAP_DEG,
        "capped": bool(share > LEVEL_CAP_DEG),  # over the cap: applied in full, reported
        "levels": levels,
    }


def _reseat(
    bones: Mapping[str, trimesh.Trimesh],
    male_bones: Mapping[str, trimesh.Trimesh],
    seat: Seat,
    moved: Collection[str],
    current: dict[str, np.ndarray],
) -> dict:
    """Seat a turned segment again (`joints.seat_joint`): the translation of `moved` (its bones and its descendants')
    that brings each of `seat.pairs` to his gap times `seat.scale` (`joints.joint_targets`; `seat.both` ways or one),
    applied to `current` in place. Returns the seat's report."""

    def his(keys: tuple[str, ...]) -> trimesh.Trimesh:
        return trimesh.util.concatenate([male_bones[k] for k in keys])

    male = joint_targets({n: (his(a), his(b)) for n, (a, b) in seat.male_pairs.items()}, seat.scale, seat.both)
    floor = -np.inf if seat.depth_limit is None else -seat.depth_limit
    targets = {n: max(t, floor) for n, t in male.items()}
    group = {k: _moved(bones[k], current[k]) for k in moved}
    fixed = {k: _moved(bones[k], current[k]) for _, k in seat.pairs.values()}
    _, report = seat_joint(group, {n: (a, fixed[b]) for n, (a, b) in seat.pairs.items()}, targets, both=seat.both)
    shift = np.eye(4)
    shift[:3, 3] = report["translation_mm"]
    for k in moved:
        current[k] = shift @ current[k]
    return {"male_targets_mm": male, **report}


def _clear(
    bones: Mapping[str, trimesh.Trimesh],
    male_bones: Mapping[str, trimesh.Trimesh],
    clear: Clear,
    moved: Collection[str],
    current: dict[str, np.ndarray],
) -> dict:
    """Keep a turned segment off bones and at its joints (`Clear`), applied to `current` in place. Measure its bone's
    depth in each fixed bone (one way), each kept junction's gaps and its joint's (both ways; the joint's from the end
    of the bone that stays, `joints.bone_end`, as the export's junction gate measures it), as they are. If one is past
    its limit (`needed`), in turn, each only if still needed:

    - the seat: if the joint is out of its gate, the bone and all below it (`moved` but the bone that stays) are
      translated, at most CLEAR_MAX_MM, toward his gap there, its depth in the fixed bones held at most DEPTH_MM;
    - the turn: if the bone is in a fixed bone, it and all below it are turned about the joint (`joints.contact_centre`
      of the end and the bone: the acromioclavicular joint itself), at most CLEAR_TURN_MAX_DEG, the least turn that
      takes the bone out with the joint within its gate;
    - the move: `moved` (the segment's bones and its descendants') is translated, at most CLEAR_MAX_MM, the least that
      brings every one within.

    The fixed bones are firm in the seat, the joint in the turn, the kept junctions in the move (`joints.FIRM_WEIGHT`):
    where not every limit can hold, those do, and the rest are left out (the export's gates then fail). Each search is
    `joints.seat_clear`. Returns the report: the limits, the gaps before and after, the seat and the turn (None if not
    tried), the move (zero if not needed) and whether every limit holds after (`passed`)."""

    def his(keys: tuple[str, ...]) -> trimesh.Trimesh:
        return trimesh.util.concatenate([male_bones[k] for k in keys])

    def ends(meshes: Mapping[str, trimesh.Trimesh], pairs: Mapping) -> dict[str, tuple]:
        """The joint's pairs: (the end of the bone that stays, the bone that moves)."""
        return {n: (bone_end(meshes[a], meshes[b]), meshes[b]) for n, (a, b) in pairs.items()}

    his_joint = {n: (his(a), his(b)) for n, (a, b) in clear.male_joint.items()}
    male = joint_gaps({n: (his(a), his(b)) for n, (a, b) in clear.male_keep.items()}, both=True)
    male |= joint_gaps({n: (bone_end(a, b), b) for n, (a, b) in his_joint.items()}, both=True)
    limits = {n: junction_limit(g["forward_gap_mm"]) for n, g in male.items()}
    fixed = {k: _moved(bones[k], current[k]) for k in clear.fixed}
    kept = {n: _moved(bones[b], current[b]) for n, (_, b) in clear.keep.items()}

    def posed() -> dict[str, trimesh.Trimesh]:
        return {k: _moved(bones[k], current[k]) for k in moved}

    def measure(group: Mapping[str, trimesh.Trimesh]) -> dict[str, dict]:
        out = joint_gaps({k: (group[clear.bone], f) for k, f in fixed.items()})
        out |= joint_gaps({n: (group[a], kept[n]) for n, (a, _) in clear.keep.items()}, both=True)
        return out | joint_gaps(ends(group, clear.joint), both=True)

    def holds(gaps: Mapping[str, dict], names: Collection[str]) -> bool:
        return all(gaps[n]["depth_mm"] <= DEPTH_MM for n in names) and all(
            gaps[n]["forward_gap_mm"] <= limits[n] for n in names if n in limits
        )

    def near(gaps: Mapping[str, dict], reach: float) -> dict[str, tuple[str, trimesh.Trimesh]]:
        # the search keeps the bone out of the fixed bones as one (one farther than the motion can reach cannot be
        # entered, and is left out); they are judged one by one after
        meshes = [fixed[k] for k in clear.fixed if gaps[k]["gap_mm"] < reach]
        return {"fixed": (clear.bone, trimesh.util.concatenate(meshes))} if meshes else {}

    def search(seat: dict) -> dict:
        return {k: seat[k] for k in ("bounds_mm", "targets_mm", "within")}

    group = posed()
    gaps = before = measure(group)
    report = {
        "bone": clear.bone,
        "male_gaps": male,
        "limits_mm": limits,
        "depth_limit_mm": DEPTH_MM,
        "needed": not holds(before, before),
        "before": before,
        "seat": None,
        "turn": None,
        "translation_mm": [0.0, 0.0, 0.0],
        "moved_mm": 0.0,
        "limit_mm": CLEAR_MAX_MM,
    }
    if not report["needed"]:
        return report | {"after": before, "passed": True}
    joint = next(iter(clear.joint.items()), None)
    if joint is not None and not holds(gaps, [joint[0]]):
        name, (stays, bone) = joint
        keys = [k for k in moved if k != stays]
        pairs = near(gaps, CLEAR_MAX_MM) | {name: (bone, bone_end(group[stays], group[bone]))}
        bounds = {k: (-DEPTH_MM, np.inf) for k in pairs if k != name}
        targets = {name: male[name]["forward_gap_mm"]}
        _, seat = seat_clear(
            {k: group[k] for k in keys}, pairs, bounds, (name,), CLEAR_MAX_MM, firm=tuple(bounds), targets=targets
        )
        shift = np.eye(4)
        shift[:3, 3] = seat["translation_mm"]
        for k in keys:
            current[k] = shift @ current[k]
        report["seat"] = {
            "joint": name,
            **{k: seat[k] for k in ("translation_mm", "moved_mm", "limit_mm")},
            "search": search(seat),
        }
        group = posed()
        gaps = report["after_seat"] = measure(group)
    if joint is not None and any(gaps[k]["depth_mm"] > DEPTH_MM for k in clear.fixed):
        name, (stays, bone) = joint
        keys = [k for k in moved if k != stays]
        end_mesh = bone_end(group[stays], group[bone])
        pivot = contact_centre(end_mesh, group[bone])
        reach = float(np.linalg.norm(group[bone].vertices - pivot, axis=1).max()) * np.deg2rad(CLEAR_TURN_MAX_DEG)
        pairs = near(gaps, reach) | {name: (bone, end_mesh)}
        bounds = {k: (-DEPTH_MM, np.inf) for k in pairs if k != name} | {name: (-DEPTH_MM, limits[name])}
        _, seat = seat_clear({k: group[k] for k in keys}, pairs, bounds, (name,), CLEAR_TURN_MAX_DEG, pivot, (name,))
        turn = _about(pivot, Rotation.from_rotvec(np.deg2rad(seat["rotation_deg"])).as_matrix())
        for k in keys:
            current[k] = turn @ current[k]
        report["turn"] = {
            "joint": name,
            **{k: seat[k] for k in ("pivot_mm", "rotation_deg", "turned_deg", "limit_deg")},
            "search": search(seat),
        }
        group = posed()
        gaps = report["after_turn"] = measure(group)
    if not holds(gaps, gaps):
        keep = {n: (a, kept[n]) for n, (a, _) in clear.keep.items()}
        pairs = near(gaps, CLEAR_MAX_MM) | keep
        bounds = {k: (-DEPTH_MM, np.inf) for k in pairs if k not in keep} | {n: (-DEPTH_MM, limits[n]) for n in keep}
        _, seat = seat_clear(group, pairs, bounds, tuple(keep), CLEAR_MAX_MM, firm=tuple(keep))
        shift = np.eye(4)
        shift[:3, 3] = seat["translation_mm"]
        for k in moved:
            current[k] = shift @ current[k]
        report |= {k: seat[k] for k in ("translation_mm", "moved_mm", "limit_mm")}
        report["search"] = search(seat)
        gaps = measure(posed())
    return report | {"after": gaps, "passed": holds(gaps, gaps)}


def repose(
    bones: Mapping[str, trimesh.Trimesh],
    male_bones: Mapping[str, trimesh.Trimesh],
    chains: Chains,
    log: dict | None = None,
) -> dict[str, trimesh.Trimesh]:
    """Her `bones` (key -> mesh, RAS mm) in the male's pose: the root (`root_fit`) for every bone, then each bend of
    the spine (`Bend`), then each segment of `chains` turned about its joint (`segment_turn`), carrying its
    descendants, and seated again if it says so (`Seat`). `male_bones` are his (keys as `chains` names them, the same
    frame). Returns new meshes (same keys, faces and vertex order). Given a `log`, fills it with the root, each bend's
    angles, each segment's turn and seat, and each joint's centre in her CT pose, after re-posing and in his."""
    T0, rms = root_fit(
        {k: bones[k] for k in chains.root}, {k: [male_bones[i] for i in v] for k, v in chains.root.items()}
    )
    current = {k: T0 for k in bones}  # each bone's transform so far
    bends = {b.name: _bend(bones, male_bones, b, current) for b in chains.bends}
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
        roll = ([_moved(bones[k], T) for k in seg.roll], [male_bones[k] for k in seg.male_roll]) if seg.roll else None
        R, report = segment_turn(her, centre, [male_bones[k] for k in seg.male_axis], his_centres[seg.joint][0], roll)
        turn = _about(centre, R)
        for k in carried[seg.name]:
            current[k] = turn @ current[k]
        turns[seg.name] = {"joint": seg.joint, "centre_mm": np.round(centre, 2).tolist(), **report}
        if seg.seat is not None:
            turns[seg.name]["seat"] = _reseat(bones, male_bones, seg.seat, carried[seg.name], current)
        if seg.clear is not None:
            turns[seg.name]["clear"] = _clear(bones, male_bones, seg.clear, carried[seg.name], current)
    out = {k: _moved(m, current[k]) for k, m in bones.items()}
    if log is not None:
        after = _centres(out, chains.joints)
        log["root"] = {"rms_mm": round(rms, 3), "bones": sorted(chains.root), **_describe(T0)}
        log["bends"] = bends
        log["transforms"] = {k: T.tolist() for k, T in current.items()}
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


def skeleton_chains(rows: Collection, arm_scale: float = 1.0) -> Chains:
    """The chains of the female skeleton (`export.load_bones` rows: her keys are file IDs, his BodyParts3D file IDs).

    - Root: her hip bones and sacrum onto his (her coccyx rides with them).
    - The thorax (T1-T12 and their discs, the ribs, costal cartilages, sternum, manubrium, clavicles and scapulae,
      and all it carries: the neck, the head and the arms) bent over her six lumbar levels, each vertebra with the
      disc under it turned about that disc's centroid, to lay her T1-T12, sternum and manubrium on his.
    - The head (skull bones, teeth, hyoid) bent over her seven cervical levels (the atlas, which has no disc, about
      where it meets the axis), to lay her skull bones on his.
    - Per side, from the trunk outwards:
      - the femur (with the patella, which rides on its trochlea) about the hip, then seated again there (`Seat`, its
        gaps both ways, targeting his gap down to SEAT_DEPTH_MM: his head
        sits 1.2 mm into his hip bone), everything below it moving with it;
      - the tibia with the fibula about the knee, then seated again there (`Seat`: his tibia's gap to his femur; her
        own bones, unscaled), the foot moving with them;
      - the foot (all its bones, one rigid copy of his) about the ankle, its axes from all of it;
      - the shoulder girdle (the clavicle and scapula) about the sternoclavicular joint, its axis from the clavicle and its roll from the scapula,
        then kept off that side's ribs and at its joints (`Clear`: the scapula seated on the clavicle's acromial end if
        the acromioclavicular junction is out of its gate, turned off the ribs about that joint if it is more than
        DEPTH_MM inside one, and the girdle moved if the clavicle's junction with the manubrium is out of its gate), the
        arm moving with it;
      - the humerus about the shoulder;
      - the forearm and hand (one rigid copy of his, `arm_scale` his size) about the elbow, its axes from the radius
        and ulna, then seated again at the elbow (`Seat`: his radius's and ulna's gaps to his humerus, times
        `arm_scale`).
    - Joints: those (the sternoclavicular: the clavicle on the manubrium), and (for the record) the wrist, each
      metacarpophalangeal and each interphalangeal joint.
    """
    by_name = {r.name: r for r in rows}

    def her(names: Collection[str]) -> tuple[str, ...]:
        return tuple(by_name[n].file_id for n in names)

    def his(names: Collection[str]) -> tuple[str, ...]:
        return tuple(i for n in names for i in by_name[n].male_ids)

    def disc(vertebra: str) -> str:
        return f"Intervertebral disk of {vertebra[0].lower()}{vertebra[1:]}"

    joints, male_joints, segments = {}, {}, []

    def joint(name: str, ball: Sequence[str], socket: Sequence[str]) -> None:
        joints[name] = Joint(her(ball), her(socket))
        male_joints[name] = Joint(his(ball), his(socket))

    arms = []
    for side in ("left", "right"):
        S = side.capitalize()
        femur, tibia, fibula, humerus = (f"{S} {b}" for b in ("femur", "tibia", "fibula", "humerus"))
        radius, ulna = f"{S} radius", f"{S} ulna"
        joint(f"hip {side}", [femur], [f"{S} hip bone"])
        joint(f"knee {side}", [femur], [tibia])
        joint(f"ankle {side}", [f"{S} talus"], [tibia, fibula])
        clavicle, scapula = f"{S} clavicle", f"{S} scapula"
        joint(f"sternoclavicular {side}", [clavicle], ["Manubrium"])
        joint(f"shoulder {side}", [humerus], [scapula])
        joint(f"elbow {side}", [humerus], [radius, ulna])
        arm = sorted(
            r.name
            for r in rows
            if r.source == "template" and r.region == "Upper limb" and r.side == side and r.name != humerus
        )
        arms += [humerus, *arm]
        role = {_role(n)[1]: n for n in arm}
        joint(f"wrist {side}", [role["scaphoid"], role["lunate"], role["triquetral"]], [radius])
        for d in range(1, 6):
            joint(f"mcp{d} {side}", [role[str(d)]], [role[f"proximal {d}"]])
        joint(f"ip1 {side}", [role["proximal 1"]], [role["distal 1"]])
        for d in range(2, 6):
            joint(f"pip{d} {side}", [role[f"proximal {d}"]], [role[f"middle {d}"]])
            joint(f"dip{d} {side}", [role[f"middle {d}"]], [role[f"distal {d}"]])
        foot = sorted(r.name for r in rows if r.source == "template" and r.region == "Lower limb" and r.side == side)
        seat = Seat(
            {
                "radius": (by_name[radius].file_id, by_name[humerus].file_id),
                "ulna": (by_name[ulna].file_id, by_name[humerus].file_id),
            },
            {"radius": (his([radius]), his([humerus])), "ulna": (his([ulna]), his([humerus]))},
            arm_scale,
        )
        segments += [
            Segment(
                f"femur {side}",
                f"hip {side}",
                her([femur, f"{S} patella"]),
                her([femur]),
                his([femur]),
                seat=Seat(
                    {"hip": (by_name[femur].file_id, by_name[f"{S} hip bone"].file_id)},
                    {"hip": (his([femur]), his([f"{S} hip bone"]))},
                    both=True,
                    depth_limit=SEAT_DEPTH_MM,
                ),
            ),
            Segment(
                f"leg {side}",
                f"knee {side}",
                her([tibia, fibula]),
                her([tibia, fibula]),
                his([tibia, fibula]),
                f"femur {side}",
                Seat(
                    {"tibia": (by_name[tibia].file_id, by_name[femur].file_id)}, {"tibia": (his([tibia]), his([femur]))}
                ),
            ),
            Segment(f"foot {side}", f"ankle {side}", her(foot), her(foot), his(foot), f"leg {side}"),
            Segment(
                f"shoulder girdle {side}",
                f"sternoclavicular {side}",
                her([clavicle, scapula]),
                her([clavicle]),
                his([clavicle]),
                roll=her([scapula]),
                male_roll=his([scapula]),
                clear=Clear(
                    by_name[scapula].file_id,
                    her([f"{S} {o} rib" for o in ORDINALS]),
                    {"sternoclavicular": (by_name[clavicle].file_id, by_name["Manubrium"].file_id)},
                    {"sternoclavicular": (his([clavicle]), his(["Manubrium"]))},
                    joint={"acromioclavicular": (by_name[clavicle].file_id, by_name[scapula].file_id)},
                    male_joint={"acromioclavicular": (his([clavicle]), his([scapula]))},
                ),
            ),
            Segment(
                f"humerus {side}",
                f"shoulder {side}",
                her([humerus]),
                her([humerus]),
                his([humerus]),
                f"shoulder girdle {side}",
            ),
            Segment(
                f"forearm {side}",
                f"elbow {side}",
                her(arm),
                her([radius, ulna]),
                his([radius, ulna]),
                f"humerus {side}",
                seat,
            ),
        ]
    thoracic = [f"{o} thoracic vertebra" for o in FIRST_WORDS]
    cage = [r.name for r in rows if r.region in ("Thoracic cage", "Pectoral girdle")]
    head = [r.name for r in rows if r.region in ("Skull", "Teeth", "Neck")]
    neck = [n for v in CERVICAL for n in (v, disc(v)) if n in by_name]
    lumbar = tuple(Level(her([v, disc(v)]), her([disc(v)])) for v in (f"{o} lumbar vertebra" for o in reversed(LUMBAR)))
    cervical = tuple(
        Level(her([v, disc(v)]), her([disc(v)])) if disc(v) in by_name else Level(her([v]), her([v, "Axis"]))
        for v in reversed(CERVICAL)
    )
    thorax = [*thoracic, *(disc(v) for v in thoracic), *cage]
    fit = {
        "thorax": [*thoracic, "Body of sternum", "Manubrium"],
        "head": [n for n in head if by_name[n].region == "Skull"],
    }
    fit_map = {k: {by_name[n].file_id: by_name[n].male_ids for n in names} for k, names in fit.items()}
    bends = (
        Bend("thorax", lumbar, her([*thorax, *neck, *head, *arms]), fit_map["thorax"]),
        Bend("head", cervical, her(head), fit_map["head"]),
    )
    root = {by_name[n].file_id: by_name[n].male_ids for n in ROOT_NAMES}
    return Chains(root=root, joints=joints, male_joints=male_joints, segments=tuple(segments), bends=bends)
