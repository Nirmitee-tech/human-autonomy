"""Carry HuBMAP's female skin onto the exported skeleton, bone by bone.

The skin was modelled on the Visible Human Female's cryosections: arms spread, trunk leaning, feet pointing. Each patch
of it follows the nearest bone from there to the standing pose, the maps blend across the joints, and where a bone
would still touch the skin the skin is eased outwards. HuBMAP has no arm bones, so hers are laid along the centre
lines of the skin's arms and fingers by their lengths. HuBMAP's feet have their toes in one block, so below the ankle
the skin is his (BodyParts3D), scaled with the foot bones, which are his too.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from pathlib import Path

import nibabel as nib
import numpy as np
import trimesh
from scipy import ndimage
from scipy.sparse import coo_matrix, csr_matrix, diags, identity
from scipy.sparse.csgraph import dijkstra
from scipy.sparse.linalg import cg
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation
from skimage import measure

from female import export
from female.frames import _apply, kabsch

NODE = "VH_F_skin"
SKIN_HU = -300.0  # between air and skin
HEAD_MM = 190.0  # the head's height above the chin, in the skin's frame
FINGERS = ("thumb", "index finger", "middle finger", "ring finger", "little finger")
# How near its wrist (in the skin's frame, mm: +x her left, +y up, +z forward) each arm is entered.
WRISTS = {"left": np.array([359.0, 99.0, -40.0]), "right": np.array([-367.0, 105.0, -42.0])}
OUTWARD = {"left": 1.0, "right": -1.0}  # her lateral side along the skin's x
FOREARM_STEPS = 8  # the forearm's twist is spread over this many pieces
LINE = {"arm": 22.0, "forearm": 22.0, "hand": 8.0}  # mm from a centre line to the bone surface it stands for
# How far (mm along the skin) the map of one bone runs into the next one's.
BLEND = {"finger": 5.0, "hand": 14.0, "foot": 14.0, "forearm": 28.0, "leg": 28.0, "arm": 45.0, "body": 45.0}
MARGIN = 2.5  # mm of tissue the skin keeps over every bone
GAP = 1.5  # mm between a hand and the thigh beside it
ANKLE_CUT = 22.0  # mm above the ankle joint, where her leg meets his foot
ANKLE_BLEND = 45.0  # mm below the cut over which his foot takes her ankle's shape
MIN_DEPTH = 1.0  # mm: the export fails below this
PUSH_ROUNDS = 15
MAX_TRIANGLES = 120_000
FOOT_TRIANGLES = 16_000
# Bones that slide under the skin: they push it out, but do not carry it.
SLIDING = ("scapula", "clavicle")
CARPALS = ("capitate", "hamate", "lunate", "pisiform", "scaphoid", "trapezi", "trapezoid", "triquetral")
BODY, ELBOW, LOWER_ARM = 0, 1, 2  # the skin's parts; the elbow's belongs to both sides of it


class SkinError(RuntimeError):
    pass


# --- rigid maps ----------------------------------------------------------------------------------------------------


def _unit(v: np.ndarray) -> np.ndarray:
    return np.asarray(v, float) / np.linalg.norm(v)


def turn(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """The smallest rotation taking direction `a` to direction `b`."""
    a, b = _unit(a), _unit(b)
    v, c = np.cross(a, b), float(a @ b)
    if c < -1 + 1e-9:
        raise ValueError("opposite directions have no smallest rotation")
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K / (1 + c)


def about(R: np.ndarray, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """The rigid map with rotation `R` that takes point `a` to point `b`."""
    T = np.eye(4)
    T[:3, :3], T[:3, 3] = R, np.asarray(b) - R @ np.asarray(a)
    return T


# --- the skin as a graph -------------------------------------------------------------------------------------------


def edge_graph(mesh: trimesh.Trimesh) -> csr_matrix:
    e, length = mesh.edges_unique, mesh.edges_unique_length
    return coo_matrix((length, (e[:, 0], e[:, 1])), (len(mesh.vertices),) * 2).tocsr()


def diffuse(mesh: trimesh.Trimesh, values: np.ndarray, reach: np.ndarray) -> np.ndarray:
    """`values` (one row per vertex) smoothed along the surface over `reach` mm (per vertex). Constants stay."""
    e, length = mesh.edges_unique, np.maximum(mesh.edges_unique_length, 1e-6)
    w = (np.minimum(reach[e[:, 0]], reach[e[:, 1]]) / length) ** 2 / 1.5
    w = np.minimum(w, w.max(initial=0) if len(w) < 100 else np.percentile(w, 99))  # no slivers
    n = len(mesh.vertices)
    W = coo_matrix((np.r_[w, w], (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n)).tocsr()
    degree = np.asarray(W.sum(1)).ravel()
    A = (identity(n) + diags(degree) - W).tocsr()
    pre = diags(1 / (1 + degree))
    out = np.empty_like(values, float)
    for k in range(values.shape[1]):
        mean = values[:, k].mean()
        x, failed = cg(A, values[:, k] - mean, x0=values[:, k] - mean, rtol=1e-8, atol=1e-8, M=pre, maxiter=3000)
        if failed:
            raise SkinError("the skin's maps could not be blended")
        out[:, k] = x + mean
    return out


# --- her arms, from the skin ---------------------------------------------------------------------------------------


def _section_centre(mesh: trimesh.Trimesh, at: np.ndarray, along: np.ndarray) -> np.ndarray:
    section = mesh.section(plane_origin=at, plane_normal=along)
    loops = [] if section is None else [q for q in section.discrete if len(q) > 8]
    if not loops:
        raise SkinError(f"the skin has no section at {np.round(at)}")
    return min((q.mean(0) for q in loops), key=lambda c: np.linalg.norm(c - at))


def arm_line(mesh: trimesh.Trimesh, wrist: np.ndarray, outward: float, step: float = 8.0) -> np.ndarray:
    """The arm's centre line from the wrist up to where it joins the trunk."""
    up = _unit([-outward * 0.5, 0.85, 0.0])
    line = [_section_centre(mesh, wrist, up)]
    for _ in range(60):
        at = line[-1] + up * step
        centre = _section_centre(mesh, at, up)
        if np.linalg.norm(centre - at) > step:  # the section has run into the trunk
            break
        line.append(centre)
        if len(line) > 5:
            up = _unit(0.7 * up + 0.3 * _unit(line[-1] - line[-5]))
    return np.array(line)


def along(line: np.ndarray, at: np.ndarray | float) -> np.ndarray:
    """Points at the arc lengths `at` along a polyline."""
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    return np.stack([np.interp(at, s, line[:, k]) for k in range(3)], axis=-1)


def fingertips(V: np.ndarray, graph: csr_matrix, wrist: np.ndarray, outward: float) -> list[int]:
    """The five fingertips (vertex indices), thumb first, then index to little: the skin's furthest points from the
    wrist, each within its own 16 mm."""
    near = np.linalg.norm(V - wrist, axis=1)
    distance = dijkstra(graph, directed=False, indices=np.argsort(near)[:40], min_only=True)
    ahead = (V - wrist) @ _unit([outward * 0.5, -0.85, 0.0]) > 20
    hand = np.flatnonzero((distance < 260) & (near < 230) & ahead)
    tree = cKDTree(V[hand])
    tips = [i for i in hand if distance[i] > 60 and distance[i] >= distance[hand[tree.query_ball_point(V[i], 16)]].max()]
    if len(tips) != 5:
        raise SkinError(f"found {len(tips)} fingertips, not five")
    thumb = max(tips, key=lambda i: V[i, 1])
    return [thumb, *sorted((i for i in tips if i != thumb), key=lambda i: -outward * V[i, 0])]


def finger_joints(V: np.ndarray, graph: csr_matrix, tip: int, lengths: Sequence[float], free: float) -> np.ndarray:
    """A finger's joints, knuckle to bone tip, laid along its centre line from the tip by the bones' `lengths` (knuckle
    first). The centre line is followed for `free` mm, then run straight on into the palm."""
    d = dijkstra(graph, directed=False, indices=tip, limit=free + 10)
    line = np.array([V[(d > b - 2.5) & (d <= b + 2.5)].mean(0) for b in np.arange(6.0, free, 4.0)])
    line = np.vstack([V[tip] + 0.45 * (line[0] - V[tip]), line, line[-1] + 80 * _unit(line[-1] - line[-4])])
    return along(line, np.r_[0, np.cumsum(lengths[::-1])])[::-1]


# --- which bone carries what ---------------------------------------------------------------------------------------

Carrier = tuple[str, np.ndarray, np.ndarray, float]  # kind, its points in the skin's frame, map, mm from the bone


def arm_carriers(
    mesh: trimesh.Trimesh,
    graph: csr_matrix,
    side: str,
    joints: Mapping[str, np.ndarray],
    humerus: np.ndarray,
    tips: Sequence[np.ndarray],
    trunk: np.ndarray,
) -> list[Carrier]:
    """One arm's carriers. `joints` are the posed joint centres, `humerus` and `tips` (thumb first) the posed bone and
    distal phalanges, `trunk` the upper chest's map: the upper arm swings from it without turning about itself."""
    V, out = np.asarray(mesh.vertices), []
    at = {k.removesuffix(f" {side}"): v for k, v in joints.items() if k.endswith(side)}
    wrist = WRISTS[side]
    chains = {}
    for f, tip in enumerate(tips, 1):
        chain = [at[f"mcp{f}"], *([at["ip1"]] if f == 1 else [at[f"pip{f}"], at[f"dip{f}"]])]
        end = tip[np.argmax((tip - chain[-1]) @ _unit(tip.mean(0) - chain[-1]))]
        chains[f] = np.array([*chain, end])
    hers = {}
    for f, tip in enumerate(fingertips(V, graph, wrist, OUTWARD[side]), 1):
        lengths = np.linalg.norm(np.diff(chains[f], axis=0), axis=1)
        hers[f] = finger_joints(V, graph, tip, lengths, {1: 44.0, 5: 36.0}.get(f, 50.0))
    # The palm: the four knuckles and the wrist.
    line = arm_line(mesh, wrist, OUTWARD[side])
    # The wrist joint lies on the arm's line, a hand's length from the middle knuckle.
    s = np.linspace(-40, 60, 201)[:, None]
    near = np.where(s < 0, line[0] + s * _unit(line[3] - line[0]), along(line, np.maximum(s[:, 0], 0)))
    reach = np.linalg.norm(near - hers[3][0], axis=1)
    hinge = near[np.argmin(np.abs(reach - np.linalg.norm(at["mcp3"] - at["wrist"])))]
    line = np.vstack([hinge, line[(line - hinge) @ (line[3] - line[0]) > 0]])
    knuckles = range(2, 6)
    palm = kabsch(
        np.vstack([*(hers[f][0] for f in knuckles), hinge]), np.vstack([*(at[f"mcp{f}"] for f in knuckles), at["wrist"]])
    )
    wrist_in = _apply(at["wrist"], np.linalg.inv(palm))
    elbow_in = along(line, float(np.linalg.norm(at["elbow"] - at["wrist"])))
    upper = line[np.linalg.norm(line - elbow_in, axis=1) > 25]
    upper = upper[(upper - elbow_in) @ (line[-1] - elbow_in) > 0]
    axis_in, axis = _unit(upper[-1] - upper[0]), _unit(at["shoulder"] - at["elbow"])
    arm = about(turn(trunk[:3, :3] @ axis_in, axis) @ trunk[:3, :3], elbow_in, at["elbow"])
    out.append(("arm", _apply(humerus, np.linalg.inv(arm)), arm, 0.0))
    shaft = at["elbow"] + np.linspace(0, 0.6, 40)[:, None] * (at["shoulder"] - at["elbow"])
    out.append(("arm", _apply(shaft, np.linalg.inv(arm)), arm, LINE["arm"]))
    # The forearm turns with the upper arm at the elbow and with the hand at the wrist.
    span_in, span = wrist_in - elbow_in, at["wrist"] - at["elbow"]
    first = turn(arm[:3, :3] @ span_in, span) @ arm[:3, :3]
    last = turn(palm[:3, :3] @ span_in, span) @ palm[:3, :3]
    twist = Rotation.from_matrix(last @ first.T).as_rotvec()
    for i in range(FOREARM_STEPS):
        ts = np.linspace(i, i + 1, 12)[:, None] / FOREARM_STEPS
        t = (i + 0.5) / FOREARM_STEPS
        R = Rotation.from_rotvec(twist * t).as_matrix() @ first
        T = about(R, elbow_in + t * span_in, at["elbow"] + t * span)
        out.append(("forearm", elbow_in + ts * span_in, T, LINE["forearm"]))
    for f in range(1, 6):
        # The metacarpals fan out from the wrist; the thumb's own turns at its base.
        root_in = wrist_in + (hers[f][0] - wrist_in) * (0.3 if f == 1 else 0.05)
        root = _apply(root_in, palm)
        chain_in, chain = np.vstack([root_in, hers[f]]), np.vstack([root, chains[f]])
        for i in range(len(chain) - 1):
            a, b, pa, pb = chain_in[i], chain_in[i + 1], chain[i], chain[i + 1]
            R = turn(palm[:3, :3] @ (b - a), pb - pa) @ palm[:3, :3]
            points = a + np.linspace(0.02, 1, 16)[:, None] * (b - a)
            T = about(R, (a + b) / 2, (pa + pb) / 2)
            out.append(("hand" if i == 0 else "finger", points, T, LINE["hand"] if i == 0 else 0.0))
    return out


def fit_foot(skin: np.ndarray, guide: np.ndarray, ankle: np.ndarray, start: np.ndarray) -> tuple[np.ndarray, float]:
    """The rigid map (from `start`, the shin's) laying the foot's `skin` on the `guide` below the ankle, and its rms."""
    tree, best = cKDTree(guide), None
    for pitch in (-30, -15, 0, 15, 30):
        T = about(Rotation.from_euler("x", pitch, degrees=True).as_matrix(), ankle, ankle) @ start
        for _ in range(80):
            q = _apply(skin, T)
            q = q[q[:, 2] < ankle[2] + 10]
            d, i = tree.query(q)
            keep = d < np.percentile(d, 90)
            T = kabsch(q[keep], guide[i[keep]]) @ T
        rms = float(np.sqrt((d[keep] ** 2).mean()))
        if best is None or rms < best[1]:
            best = (T, rms)
    return best


def carry(mesh: trimesh.Trimesh, carriers: Sequence[Carrier]) -> tuple[np.ndarray, np.ndarray]:
    """The skin's vertices, each carried by its nearest bone and the maps blended along the skin; and which one."""
    V = np.asarray(mesh.vertices)
    best, owner = np.full(len(V), np.inf), np.zeros(len(V), int)
    for far in sorted({c[3] for c in carriers}):
        group = [i for i, c in enumerate(carriers) if c[3] == far]
        d, j = cKDTree(np.vstack([carriers[i][1] for i in group])).query(V, workers=-1)
        nearer = d - far < best
        best[nearer] = (d - far)[nearer]
        owner[nearer] = np.repeat(group, [len(carriers[i][1]) for i in group])[j[nearer]]
    maps = np.array([c[2][:3].ravel() for c in carriers])
    reach = np.array([BLEND[c[0]] for c in carriers])
    blended = diffuse(mesh, maps[owner], reach[owner]).reshape(-1, 3, 4)
    return np.einsum("nij,nj->ni", blended, np.c_[V, np.ones(len(V))]), owner


# --- keeping the bones inside --------------------------------------------------------------------------------------


def winding(points: np.ndarray, triangles: np.ndarray) -> np.ndarray:
    """How often a closed surface wraps each point: 1 inside, 0 outside, 2 where it overlaps itself."""
    out = np.empty(len(points))
    for i in range(0, len(points), 32):
        a = triangles[None] - points[i : i + 32, None, None]
        size = np.linalg.norm(a, axis=-1)
        A, B, C = a[:, :, 0], a[:, :, 1], a[:, :, 2]
        top = (A * np.cross(B, C)).sum(-1)
        low = size.prod(-1) + (A * B).sum(-1) * size[..., 2] + (B * C).sum(-1) * size[..., 0] + (C * A).sum(-1) * size[..., 1]
        out[i : i + 32] = np.arctan2(top, low).sum(1) / (2 * np.pi)
    return out


def depth(mesh: trimesh.Trimesh, points: np.ndarray, samples: int = 500_000) -> tuple[np.ndarray, np.ndarray]:
    """How deep (mm) each point lies under the skin, negative outside, and the skin's nearest face. The side comes from
    the nearest face; a point over 3 mm away that it calls outside is asked again of the whole surface."""
    where, face = trimesh.sample.sample_surface(mesh, samples, seed=1)
    d, i = cKDTree(where).query(points, workers=-1)
    face = face[i]
    outside = ((points - where[i]) * mesh.face_normals[face]).sum(1) > 0
    doubt = np.flatnonzero(outside & (d > 3))
    if len(doubt):
        coarse = mesh.simplify_quadric_decimation(face_count=20_000) if len(mesh.faces) > 20_000 else mesh
        outside[doubt] = winding(points[doubt], np.asarray(coarse.triangles)) < 0.5
    return np.where(outside, -d, d), face


def push_reach(name: str) -> float:
    """How wide (mm) the skin eases out over a bone that comes too near it."""
    n = name.lower()
    if any(w in n for w in SLIDING):
        return 35.0
    if "phalanx" in n:
        return 6.0
    if any(w in n for w in ("metacarpal", "metatarsal", "nasal")):
        return 9.0
    return 16.0


def is_lower_arm(name: str) -> bool:
    n = name.lower()
    return any(w in n for w in ("radius", "ulna", "metacarpal", "carp", "finger", "thumb", *CARPALS))


def by_part(
    mesh: trimesh.Trimesh, part: np.ndarray, bones: Mapping[str, np.ndarray], samples: int = 400_000
) -> tuple[np.ndarray, np.ndarray]:
    """`depth` of every bone's points (in the bones' order), a hand's and forearm's under their own skin only and the
    others' under the rest: a hand beside a thigh is not in it."""
    lower = np.concatenate([np.full(len(p), is_lower_arm(n)) for n, p in bones.items()])
    points = np.vstack(list(bones.values()))
    d, face = np.empty(len(points)), np.empty(len(points), int)
    of = part[mesh.faces].max(1)
    for which, faces in ((lower, np.flatnonzero(of >= ELBOW)), (~lower, np.flatnonzero(of <= ELBOW))):
        if which.any():
            own = trimesh.Trimesh(mesh.vertices, mesh.faces[faces], process=False)
            d[which], f = depth(own, points[which], samples)
            face[which] = faces[f]
    return d, face


def _shift(
    mesh: trimesh.Trimesh, spots: np.ndarray, need: np.ndarray, wide: np.ndarray, sign: float, free: np.ndarray
) -> trimesh.Trimesh:
    """Moves the skin along its normals by `need` at the vertices `spots`, fading over `wide` mm around each; only the
    vertices that are `free` move."""
    V, lift = np.asarray(mesh.vertices), np.zeros(len(mesh.vertices))
    tree = cKDTree(V)
    facing = np.asarray(mesh.vertex_normals)
    for spot, amount, sigma in zip(spots, need, wide):
        around = np.array(tree.query_ball_point(V[spot], 3 * sigma))
        around = around[facing[around] @ facing[spot] > 0]  # not the other side of a finger, or the next one
        fall = np.exp(-((V[around] - V[spot]) ** 2).sum(1) / (2 * sigma**2))
        lift[around] = np.maximum(lift[around], amount * fall)
    normals = diffuse(mesh, facing, np.full(len(V), 6.0))
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-9)
    lift = np.maximum(diffuse(mesh, lift[:, None], np.full(len(V), 3.0))[:, 0], 0)
    return trimesh.Trimesh(V + sign * (lift * free)[:, None] * normals, mesh.faces, process=False)


def ease_out(mesh: trimesh.Trimesh, part: np.ndarray, bones: Mapping[str, np.ndarray]) -> trimesh.Trimesh:
    """Moves the skin outwards, smoothly, until every bone has MARGIN of tissue over it."""
    first = by_part(mesh, part, bones)[0]
    ends = np.cumsum([len(p) for p in bones.values()])
    near = {n: p[d < 20] for (n, p), d in zip(bones.items(), np.split(first, ends[:-1]))}
    near = {n: p for n, p in near.items() if len(p)}
    reach = np.repeat([push_reach(n) for n in near], [len(p) for p in near.values()])
    for _ in range(PUSH_ROUNDS):
        d, face = by_part(mesh, part, near, 250_000)
        short = np.flatnonzero(d < MARGIN)
        if not len(short):
            break
        order = short[np.argsort(d[short])]  # the worst shortfall at each vertex it falls on
        spots, at = np.unique(mesh.faces[face[order]][:, 0], return_index=True)
        mesh = _shift(mesh, spots, MARGIN + 0.3 - d[order][at], reach[order][at], 1.0, np.ones(len(part)))
    return mesh


def overlap(mesh: trimesh.Trimesh, part: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The body's vertices nearer than GAP to a hand or forearm or inside it, and by how much (mm)."""
    lower = part[mesh.faces].min(1) == LOWER_ARM
    arm = trimesh.Trimesh(mesh.vertices, mesh.faces[lower], process=False)
    where, face = trimesh.sample.sample_surface(arm, 150_000, seed=2)
    body = np.flatnonzero(part == BODY)
    V = np.asarray(mesh.vertices)[body]
    d, i = cKDTree(where).query(V, distance_upper_bound=30)
    hit = np.flatnonzero(np.isfinite(d))
    need = GAP - ((V[hit] - where[i[hit]]) * arm.face_normals[face[i[hit]]]).sum(1)
    # Beside the arm rather than in it, the nearest sample can lie round an edge: then the distance itself counts.
    need = np.where((need > GAP) | (d[hit] < GAP), need, 0)
    return body[hit[need > 0]], need[need > 0]


def ease_apart(mesh: trimesh.Trimesh, part: np.ndarray) -> trimesh.Trimesh:
    """Presses the body's skin in, smoothly, where a hand or forearm would run into it."""
    for _ in range(PUSH_ROUNDS):
        spots, need = overlap(mesh, part)
        if not len(spots):
            break
        mesh = _shift(mesh, spots, need + 0.2, np.full(len(spots), 22.0), -1.0, part == BODY)
    return mesh


# --- her feet ------------------------------------------------------------------------------------------------------


def outer(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    """The outside of a skin modelled as a thin shell: the faces with nothing beyond them along their normal, in the
    piece that reaches furthest."""
    pieces = mesh.split(only_watertight=False)
    return max(pieces, key=lambda p: float(np.prod(p.extents)) * (1 if p.volume > 0 else 0.5))


def zip_loops(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Triangles between two closed loops of points running the same way round, as indices into `a` then `b`."""
    start = int(np.argmin(np.linalg.norm(b - a[0], axis=1)))
    i = j = 0
    n, m = len(a), len(b)
    out = []
    while i < n or j < m:
        p, q = a[i % n], b[(start + j) % m]
        step_a = np.linalg.norm(a[(i + 1) % n] - q) if i < n else np.inf
        step_b = np.linalg.norm(b[(start + j + 1) % m] - p) if j < m else np.inf
        if step_a <= step_b:
            out.append((i % n, (i + 1) % n, n + (start + j) % m))
            i += 1
        else:
            out.append((i % n, n + (start + j + 1) % m, n + (start + j) % m))
            j += 1
    return np.array(out)


def rim(mesh: trimesh.Trimesh) -> np.ndarray:
    """An open mesh's one boundary loop, as vertex indices in its faces' order."""
    edges = mesh.edges[trimesh.grouping.group_rows(mesh.edges_sorted, require_count=1)]
    after = dict(edges.tolist())
    if len(after) != len(edges):
        raise SkinError("the cut's rim crosses itself")
    loop = [int(edges[0, 0])]
    while after[loop[-1]] != loop[0]:
        loop.append(after[loop[-1]])
    if len(loop) != len(edges):
        raise SkinError("the cut has more than one rim")
    return np.array(loop)


def ahead_of(mesh: trimesh.Trimesh, normal: np.ndarray, origin: np.ndarray) -> trimesh.Trimesh:
    """The part of a surface on the normal's side of a plane, open along the cut."""
    V, F, _ = trimesh.intersections.slice_faces_plane(np.asarray(mesh.vertices), np.asarray(mesh.faces), normal, origin)
    out = trimesh.Trimesh(V, F, process=False)
    out.merge_vertices(digits_vertex=5)
    out.update_faces(out.nondegenerate_faces())
    out.remove_unreferenced_vertices()
    return out


def give_foot(mesh: trimesh.Trimesh, his: trimesh.Trimesh, ankle: np.ndarray) -> trimesh.Trimesh:
    """Her skin with `his` foot's, which lies on her foot bones, below a level cut ANKLE_CUT above the `ankle` joint.
    His ankle eases into her shape over ANKLE_BLEND below the cut, so hers stays as it is."""
    up = np.array([0, 0, 1.0])
    origin = ankle + ANKLE_CUT * up
    legs = np.linalg.norm(mesh.triangles_center[:, :2] - ankle[:2], axis=1) < 90
    legs &= np.abs(mesh.triangles_center[:, 2] - origin[2]) < 70
    hers = mesh.submesh([legs], append=True, repair=False)
    where, face = trimesh.sample.sample_surface(hers, 200_000, seed=3)
    samples, facing = cKDTree(where), hers.face_normals[face]
    # His ankle's triangles are up to 2 cm wide: too coarse to bend.
    for _ in range(2):
        his = trimesh.Trimesh(*trimesh.remesh.subdivide(his.vertices, his.faces), process=False)
    his.merge_vertices()
    V = np.array(his.vertices)
    weight = np.clip(1 + (V[:, 2] - origin[2]) / ANKLE_BLEND, 0, 1)
    weight = weight**2 * (3 - 2 * weight)
    for reach in (20.0, 20.0, 15.0, 10.0, 6.0, 4.0, 3.0):
        i = samples.query(V)[1]
        match = (trimesh.Trimesh(V, his.faces, process=False).vertex_normals * facing[i]).sum(1) > 0.5
        match &= V[:, 2] > origin[2] - 6  # her leg alone: below it his heel would be drawn to hers
        pull = np.c_[np.where(match[:, None], where[i] - V, 0), match]
        pull = diffuse(his, pull, np.full(len(V), reach))
        V = V + weight[:, None] * pull[:, :3] / np.maximum(pull[:, 3:], 1e-3)
    soft = np.minimum(1, 2 * weight)[:, None]
    V = V + soft * (diffuse(his, V, np.full(len(V), 5.0)) - V)
    foot = export.decimate(trimesh.Trimesh(V, his.faces, process=False), FOOT_TRIANGLES)
    foot = ahead_of(foot, -up, origin)
    foot = max(foot.split(only_watertight=False), key=lambda p: p.area)
    # Everything of hers in this foot's column goes below the cut; the other foot and the body stay.
    column = np.sign(mesh.triangles_center[:, 0]) == np.sign(ankle[0])
    column &= mesh.vertices[mesh.faces][:, :, 2].min(1) < origin[2]
    column &= np.linalg.norm(mesh.triangles_center[:, :2] - ankle[:2], axis=1) < 260
    leg = ahead_of(mesh.submesh([column], append=True, repair=False), up, origin)
    kept = trimesh.util.concatenate([mesh.submesh([~column], append=True, repair=False), leg])
    kept.merge_vertices(digits_vertex=5)
    a, b = rim(kept), rim(foot)[::-1]
    index = np.r_[a, len(kept.vertices) + b]
    band = index[zip_loops(kept.vertices[a], foot.vertices[b])][:, ::-1]
    out = trimesh.Trimesh(
        np.vstack([kept.vertices, foot.vertices]),
        np.vstack([kept.faces, foot.faces + len(kept.vertices), band]),
        process=False,
    )
    if not out.is_watertight or not out.is_winding_consistent:
        raise SkinError("the ankle's seam is not closed")
    seam = np.clip(1 - np.abs(out.vertices[:, 2] - origin[2]) / 10, 0, 1)
    seam *= np.linalg.norm(out.vertices[:, :2] - ankle[:2], axis=1) < 90
    smooth = diffuse(out, np.asarray(out.vertices), np.full(len(out.vertices), 4.0))
    out.vertices = out.vertices + seam[:, None] * (smooth - out.vertices)
    return out


# --- inputs and the run --------------------------------------------------------------------------------------------


def load_skin(glb: Path) -> trimesh.Trimesh:
    """HuBMAP's skin in millimetres, in its own axes, its corners welded: one closed surface."""
    scene = trimesh.load(glb, process=False)
    transform, name = scene.graph[NODE]
    geometry = scene.geometry[name]
    mesh = trimesh.Trimesh(_apply(np.asarray(geometry.vertices), transform) * 1000, geometry.faces, process=False)
    mesh.merge_vertices()
    if not mesh.is_watertight:
        raise SkinError("HuBMAP's skin is not closed")
    return mesh


def head_surface(ct: Path) -> np.ndarray:
    """Points on the head's skin in the CT (RAS mm)."""
    image = nib.load(ct)
    slab = image.slicer[:, :, :260] if image.affine[2, 2] < 0 else image.slicer[:, :, -260:]  # the head's end
    data = np.asarray(slab.dataobj)[::2, ::2, ::2] > SKIN_HU
    labels, _ = ndimage.label(ndimage.binary_opening(data, iterations=2))
    solid = labels == np.argmax(np.bincount(labels.ravel())[1:]) + 1
    solid = np.stack([ndimage.binary_fill_holes(solid[:, :, k]) for k in range(solid.shape[2])], axis=2)
    points = measure.marching_cubes(np.pad(solid, 1).astype(np.float32), 0.5)[0] - 1
    return _apply(points, slab.affine @ np.diag([2, 2, 2, 1.0]))


def fit_head(skin: np.ndarray, target: np.ndarray, start: np.ndarray) -> tuple[np.ndarray, float]:
    """The rigid map laying the skin's head on the CT's, from the neck's, and the median distance left (mm)."""
    head = skin[skin[:, 1] > skin[:, 1].max() - HEAD_MM]
    tree, T = cKDTree(target), start
    for _ in range(60):
        q = _apply(head, T)
        d, i = tree.query(q)
        keep = d < np.percentile(d, 85)
        T = kabsch(q[keep], target[i[keep]]) @ T
    return T, float(np.median(tree.query(_apply(head, T))[0]))


def _region(row: export.BoneRow) -> str:
    """The HuBMAP placement (`female.hubmap`) that holds round a bone."""
    if "cervical" in row.source_key or "axis" in row.source_key:
        return "cervical"
    if row.source_key in ("manubrium", "sternum"):
        return "sternum"
    if "thoracic" in row.source_key or row.region == "Thoracic cage":
        return "thoracic"
    return "pelvis+lumbar"


def run(derived: Path, glb: Path, bp3d: Path, skeleton_report: Path, output: Path) -> dict:
    report = json.loads(skeleton_report.read_text())
    if not report["passed"] or "transforms" not in report["repose"]:
        raise ValueError("run female export first for a passing skeleton with bone transforms")
    rows = export.load_bones()
    pose = {k: np.array(v) for k, v in report["repose"]["transforms"].items()}
    joints = {k: np.array(v["reposed_mm"]) for k, v in report["repose"]["joints"].items()}
    metres = np.diag([0.001, 0.001, 0.001, 1.0])
    placement = json.loads((derived / "hubmap-placed" / "placement.json").read_text())["regions"]
    placed = {k: np.array(v["transform"]) @ metres for k, v in placement.items()}
    legs = json.loads((derived / "legs" / "legs.json").read_text())["bones"]
    bones = {}
    for r in rows:
        mesh = trimesh.load(export.source_path(r, derived), process=False)
        points = trimesh.sample.sample_surface(mesh, int(np.clip(mesh.area / 6, 300, 6000)), seed=0)[0]
        bones[r.name] = _apply(np.asarray(points), pose[r.file_id])
    skin = load_skin(glb)
    V, graph = np.asarray(skin.vertices), edge_graph(skin)

    head, head_mm = fit_head(V, head_surface(derived / "ct" / "vhf-ct-370.nii.gz"), placed["cervical"])
    skull = pose[next(r.file_id for r in rows if r.name == "Occipital bone")]
    carriers: list[Carrier] = []
    for r in rows:
        sliding = any(w in r.name.lower() for w in SLIDING)
        if sliding or (r.region == "Upper limb") or (r.region == "Lower limb" and r.source == "template"):
            continue
        if r.region in export.SKULL_REGIONS:
            T = skull @ head
        elif r.source_key in legs:
            T = pose[r.file_id] @ np.array(legs[r.source_key]["moved"]["transform"]) @ placed[f"femur_{r.source_key[-1]}"]
        else:
            T = pose[r.file_id] @ placed[_region(r)]
        kind = "leg" if r.source_key[:5] in ("tibia", "fibul", "patel") else "body"
        carriers.append((kind, _apply(bones[r.name], np.linalg.inv(T)), T, 0.0))
    chest = pose[next(r.file_id for r in rows if r.source_key == "thoracic_vertebra_4")] @ placed["thoracic"]
    his_skin = export.load_bp3d(["FJ2810"], bp3d)["FJ2810"]
    his_skin.merge_vertices()
    foot_mm, guides = {}, {}
    for side in ("left", "right"):
        tips = [bones[f"Distal phalanx of {side} {f}"] for f in FINGERS]
        carriers += arm_carriers(skin, graph, side, joints, bones[f"{side.capitalize()} humerus"], tips, chest)
        # Her foot bones are his, scaled: his foot's skin on them shows how hers must lie.
        foot = [r for r in rows if r.region == "Lower limb" and r.side == side and r.source == "template"]
        his = export.load_bp3d([i for r in foot for i in r.male_ids], bp3d)
        a = np.vstack([np.vstack([his[i].vertices for i in r.male_ids]).mean(0) for r in foot])
        meshes = {r.name: trimesh.load(export.source_path(r, derived), process=False) for r in foot}
        b = np.vstack([_apply(np.asarray(meshes[r.name].vertices).mean(0), pose[r.file_id]) for r in foot])
        ankle = joints[f"ankle {side}"]
        to_hers = kabsch(a, b, scale=True)
        low = _apply(np.asarray(his_skin.vertices), to_hers)
        low = (low[:, 2] < ankle[2] + 90) & (np.linalg.norm(low[:, :2] - ankle[:2], axis=1) < 260)
        low &= np.sign(his_skin.vertices[:, 0]) == np.sign(ankle[0])
        shell = his_skin.submesh([low[his_skin.faces].all(1)], append=True, repair=False)
        shell.apply_transform(to_hers)
        guides[side] = outer(shell)
        guide = np.asarray(guides[side].vertices)
        guide = guide[guide[:, 2] < ankle[2] + 25]
        shin = f"tibia_{side[0].upper()}"
        tibia = pose[next(r.file_id for r in rows if r.source_key == shin)]
        start = tibia @ np.array(legs[shin]["moved"]["transform"]) @ placed[f"femur_{side[0].upper()}"]
        own = V[(np.sign(V[:, 0]) == OUTWARD[side]) & (V[:, 1] < V[:, 1].min() + 100)]
        T, foot_mm[side] = fit_foot(own, guide, ankle, start)
        carriers.append(("foot", _apply(np.vstack([bones[r.name] for r in foot]), np.linalg.inv(T)), T, 0.0))

    carried, owner = carry(skin, carriers)
    kinds = [c[0] for c in carriers]
    lower = np.array([LOWER_ARM if k in ("hand", "finger") else BODY for k in kinds])
    pieces = np.array([i for i, k in enumerate(kinds) if k == "forearm"]).reshape(2, FOREARM_STEPS)
    lower[pieces] = LOWER_ARM
    lower[pieces[:, :2]] = ELBOW
    of = cKDTree(carried)
    posed = trimesh.Trimesh(carried, skin.faces, process=False)
    for side in ("left", "right"):
        posed = give_foot(posed, guides[side], joints[f"ankle {side}"])
    part = lower[owner][of.query(posed.vertices)[1]]
    before = np.array(posed.vertices)
    posed = ease_apart(ease_out(posed, part, bones), part)
    moved = np.linalg.norm(np.asarray(posed.vertices) - before, axis=1)
    if not posed.is_watertight:
        raise SkinError("the skin opened while the bones were cleared")
    fine = cKDTree(np.asarray(posed.vertices))
    posed = export.decimate(posed, MAX_TRIANGLES)
    part = part[fine.query(posed.vertices)[1]]
    depths = by_part(posed, part, bones)[0]
    ends = np.cumsum([len(p) for p in bones.values()])[:-1]
    depths = {n: round(float(d.min()), 2) for n, d in zip(bones, np.split(depths, ends))}
    shallow = {k: v for k, v in depths.items() if v < MIN_DEPTH}
    touching = overlap(posed, part)[1]
    touching = float(touching.max() - GAP) if len(touching) else 0.0
    change = posed.volume / skin.volume - 1
    result = {
        "head_fit_mm": round(head_mm, 2),
        "foot_fit_rms_mm": {k: round(v, 2) for k, v in foot_mm.items()},
        "eased": {"max_mm": round(float(moved.max()), 2), "over_2mm_share": round(float((moved > 2).mean()), 4)},
        "volume_change": round(float(change), 4),
        "hand_in_body_mm": round(max(touching, 0.0), 2),
        "triangles": len(posed.faces),
        "shallowest_mm": dict(sorted(depths.items(), key=lambda kv: kv[1])[:10]),
        "passed": not shallow and posed.is_watertight and abs(change) < 0.06 and touching < 0.5,
    }
    (derived / "skin").mkdir(exist_ok=True)
    (derived / "skin" / "skin.json").write_text(json.dumps(result, indent=2))
    posed.export(derived / "skin" / "skin.ply")
    if not result["passed"]:
        raise SkinError(f"the skin failed its checks: {json.dumps(result)}")
    posed.apply_transform(np.array(report["posed_ras_to_bp3d"]))
    header = {"File ID": "skin", "Concept ID": "FMA7163", "English name": "Skin"}
    output.parent.mkdir(parents=True, exist_ok=True)
    export._zip(output, {"skeleton.sha256": report["sha256"].encode(), "skin.obj": export.mesh_obj(header, posed)})
    return result
