"""The map from one of our adults to the same body at another age.

1. Stand MakeHuman's free adult as ours stands and fit its surface onto our skin: every free point then has a place on it.
2. Stand the free body of the other age the same way, at the right height and head size (growth references).
3. Give each of those places the same place on the younger or older body, plus some of what makes our adult differ from the
   free one (`Target`'s shares): their build is an adult's own. Limb lengths are the other body's, not our adult's.
4. Put one smooth map through those places, our joints, eyes and ears. It carries everything inside too.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as sla
from scipy.spatial import ConvexHull, cKDTree

from . import marks, radial
from .bodies import GENITAL, HAIR, layer
from .bodies import names as names_of
from .pose import SIDES, Posed, Stance, best_turn, between, joints, pose
from .plain import NEUTRAL, plain_skin
from .shapes import BODY_POINTS, Body, hidden, mix


#: From joint, to joint, and the bones between.
LONG_BONES = [
    ("upperarm01", "lowerarm01", "{} humerus"),
    ("lowerarm01", "wrist", "{} (radius|ulna)"),
    ("upperleg01", "knee", "{} femur"),
    ("knee", "foot", "{} (tibia|fibula)"),
]


#: The lips' reach from the middle of the mouth: across, up and in (metres).
LIPS = np.array([0.033, 0.015, 0.035])


@dataclass
class Target:
    """A body to make. Lengths in metres."""

    age: float
    height: float
    head_round: float
    #: How much of our adult's own build stays on each.
    trunk: float = 0.4
    limbs: float = 0.5
    hands: float = 0.8
    face: float = 0.3
    #: A child's: a flat chest, a plain front of the hips, and one trunk and limbs for both sexes.
    plain: bool = False
    #: Size beside the kid's, for the lengths that suit the kid: the plain skin's, and the breastbone's cover.
    size: float = 1.0
    #: The maps' slack: the more a body changes, the more it takes to keep creases from folding.
    slack: float = radial.SLACK
    #: The plain skin's own.
    plain_slack: float = 1e-5
    #: Size of the eyes beside the adult's.
    eyes: float = 0.93
    #: Size of the lips beside what the skin round them gives: the smaller the child, the smaller its mouth in its face.
    lips: float = 1.0
    #: The skin round the lips, eyes and ears that takes up the difference (metres on our adult).
    give: float = 0.007
    lengthen: dict[str, float] = field(default_factory=dict)


def normals(points: np.ndarray, faces: np.ndarray) -> np.ndarray:
    n = np.cross(points[faces[:, 1]] - points[faces[:, 0]], points[faces[:, 2]] - points[faces[:, 0]])
    out = np.zeros_like(points)
    for c in range(3):
        np.add.at(out, faces[:, c], n)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)


def sample(points: np.ndarray, faces: np.ndarray, n: int, seed: int = 0) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Points spread evenly over a surface, its normal at each, and the triangle each is on."""
    a, b, c = (points[faces[:, k]] for k in range(3))
    normal = np.cross(b - a, c - a)
    area = np.linalg.norm(normal, axis=1)
    r = np.random.default_rng(seed)
    k = r.choice(len(faces), n, p=area / area.sum())
    u = r.random((n, 2))
    u[u.sum(1) > 1] = 1 - u[u.sum(1) > 1]
    return a[k] + u[:, :1] * (b[k] - a[k]) + u[:, 1:] * (c[k] - a[k]), normal[k] / area[k, None], k


def spread(points: np.ndarray, n: int) -> np.ndarray:
    """`n` of the points, each as far from the others as can be (indices)."""
    if n >= len(points):
        return np.arange(len(points))
    chosen, far = [0], np.linalg.norm(points - points[0], axis=1)
    for _ in range(n - 1):
        chosen.append(int(far.argmax()))
        far = np.minimum(far, np.linalg.norm(points - points[chosen[-1]], axis=1))
    return np.array(chosen)


def _limb(name: str) -> int:
    """1 trunk, 2 arm or forearm, 3 hand, 4 thigh, 0 the rest."""
    return next((k for k, words in enumerate(("chest|abdomen|back|pelvis|buttock", " arm$|forearm", " hand", "thigh"), 1) if re.search(words, name)), 0)


class Surface:
    """The free mesh's neighbours: smoothing over it, and the size of each place on it."""

    def __init__(self, faces: np.ndarray):
        e = np.vstack([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
        e = np.unique(np.sort(e, 1), axis=0)
        n = BODY_POINTS
        near = sp.coo_matrix((np.ones(2 * len(e)), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n)).tocsr()
        count = np.asarray(near.sum(1)).ravel()
        self.faces, self.laplacian, self.mean = faces, sp.diags(count) - near, sp.diags(1 / np.maximum(count, 1)) @ near

    def smooth(self, values: np.ndarray, rounds: int) -> np.ndarray:
        for _ in range(rounds):
            values = 0.5 * values + 0.5 * (self.mean @ values)
        return values

    def size(self, points: np.ndarray) -> np.ndarray:
        area = np.linalg.norm(np.cross(points[self.faces[:, 1]] - points[self.faces[:, 0]], points[self.faces[:, 2]] - points[self.faces[:, 0]]), axis=1)
        out = np.zeros(BODY_POINTS)
        for c in range(3):
            np.add.at(out, self.faces[:, c], area)
        return np.sqrt(np.maximum(out, 1e-12))


def head_round(points: np.ndarray, above: float) -> float:
    """The head's circumference, a tape pulled round it above the brows."""
    ring = points[points[:, 1] > above][:, [0, 2]]
    ring = ring[ConvexHull(ring).vertices]
    return float(np.linalg.norm(ring - np.roll(ring, -1, 0), axis=1).sum())


@dataclass
class Fitted:
    """The free adult, standing as ours, and its surface laid on our skin."""

    sex: str
    body: Body
    surface: Surface
    stance: Stance
    free: Posed
    on_skin: np.ndarray
    #: How far each point ended from our skin.
    miss: np.ndarray
    #: Free points on the face marks, by name.
    marks: dict[str, int]
    ears: np.ndarray
    #: Our own ears' points, by side.
    ear: dict[str, np.ndarray]
    #: Free points inside the mouth, nose and eye sockets: they have no place on our skin.
    inner: np.ndarray
    centres: dict[str, np.ndarray]
    #: Our skin in front of each eye: the lids and the skin round them.
    lids: dict[str, np.ndarray]
    middle: float


def _surface_marks(sex: str, whose: str, points: np.ndarray, faces: np.ndarray, top: float, seed: int = 1) -> dict[str, np.ndarray]:
    dense, normal, _ = sample(points, faces, 2_000_000, seed)
    keep = dense[:, 1] > top - 0.3
    dense, normal = dense[keep], normal[keep]
    found = {name: marks.on_surface(dense, normal, (x / 1000, top - d / 1000), 2, 1.0) for name, (x, d) in marks.face(sex, whose).items()}
    middle = marks.MIDDLE[sex] / 1000 if whose == "ours" else 0.0
    for name, (z, d) in marks.EARS[sex].get(whose, {}).items():
        for side, sign in (("left", 1.0), ("right", -1.0)):
            half = (dense[:, 0] - middle) * sign > 0.03
            found[f"{side} ear {name}"] = marks.on_surface(dense[half], normal[half], (z / 1000, top - d / 1000), 0, sign, 0.004)
    skull = dense[(dense[:, 1] > top - 0.2)]
    found["back of head"] = skull[skull[:, 2].argmin()]
    cap = dense[(dense[:, 1] > top - 0.1)]
    for side, sign in (("left", 1.0), ("right", -1.0)):
        found[f"{side} of head"] = cap[(cap[:, 0] * sign).argmax()]
    crown = dense[dense[:, 1] > top - 0.0015]
    found["crown"] = np.array([middle, top, crown[:, 2].mean()])
    return found


def _ear_marks(ear: np.ndarray, sign: float) -> dict[str, np.ndarray]:
    """The same marks on a free-standing ear."""
    middle = (ear[:, 1].max() + ear[:, 1].min()) / 2
    band = ear[np.abs(ear[:, 1] - middle) < 0.012]
    outer = band[band[:, 0] * sign > np.median(band[:, 0] * sign)]
    return {"top": ear[ear[:, 1].argmax()], "lobe": ear[ear[:, 1].argmin()], "back": outer[outer[:, 2].argmin()], "front": band[band[:, 2].argmax()]}


def fit_adult(body: Body, sex: str) -> Fitted:
    """Steps 1: MakeHuman's adult standing as ours, then drawn onto our skin with the faces matched mark by mark."""
    skin, skeleton, organs = layer(sex, "skin"), layer(sex, "skeleton"), layer(sex, "organs")
    faces = skin.without(HAIR | GENITAL)
    top = skin.points[np.unique(faces), 1].max()
    hold = _surface_marks(sex, "ours", skin.points, faces, top)
    targets, target_faces = [skin.points], [faces]
    if "FMA52781" in organs.ids:  # his ears are parts of their own, not of his skin
        ear = organs.part == organs.ids.index("FMA52781")
        ear_faces = organs.faces[ear[organs.faces[:, 0]]]
        targets.append(organs.points)
        target_faces.append(ear_faces + len(skin.points))
        for side, sign in (("left", 1.0), ("right", -1.0)):
            hold |= {f"{side} ear {k}": v for k, v in _ear_marks(organs.points[ear & (organs.points[:, 0] * sign > 0)], sign).items()}
    rest = body.shape(sex, {"young": 1.0})
    free_marks = _surface_marks(sex, "free", rest[:BODY_POINTS], body.faces, rest[np.unique(body.faces), 1].max())
    names = [n for n in hold if n in free_marks]
    in_head = np.flatnonzero(body.share(body.under("head")) > 0.5)
    inner = hidden(rest[:BODY_POINTS], body.faces, in_head)
    shows = np.setdiff1d(np.unique(body.faces), np.flatnonzero(inner))
    index = shows[cKDTree(rest[shows]).query(np.array([free_marks[n] for n in names]))[1]]
    face = [i for i, n in enumerate(names) if "ear" not in n and "head" not in n and n != "crown"]
    turn = best_turn(rest[index][face], np.array([hold[names[i]] for i in face]), about=None)
    stance = Stance(joints(skeleton), turn, exact=True)
    grow = np.ptp(skin.points[np.unique(faces), 1]) / np.ptp(rest[:BODY_POINTS, 1])
    roots = [j for j in stance.ours if j.startswith(("upperleg", "upperarm"))]
    rest, free_marks = rest * grow, {n: p * grow for n, p in free_marks.items()}
    move = np.mean([stance.ours[j] - body.joint(rest, j) for j in roots], 0)
    rest, free_marks = rest + move, {n: p + move for n, p in free_marks.items()}
    free = pose(body, rest, stance)

    # Bring the free head onto ours by its marks, then let the whole surface settle onto our skin.
    surface = Surface(body.faces)
    held = {names[k]: int(v) for k, v in enumerate(index)}
    goal = np.array([hold[n] - (free_marks[n] - rest[i]) @ free.turns["head"].T for n, i in held.items()])
    at = np.array(list(held.values()))
    _, first = np.unique(at, return_index=True)
    at, goal = at[first], goal[first]
    onto = radial.fit(free.points[at], goal, 0.02)
    on_head = np.clip(surface.smooth(body.share(body.under("head")), 6), 0, 1)
    x = free.points + on_head[:, None] * (onto(free.points) - free.points)
    dense, dense_n, on = zip(*(sample(p, f, n, k) for k, (p, f, n) in enumerate(zip(targets, target_faces, (600_000, 40_000)))))
    # Which limb each piece of our skin is of: a finger beside the thigh must not be matched to it.
    limb = np.array([_limb(names_of().get(i, i)) for i in skin.ids])[skin.part[faces[on[0], 0]]]
    dense, dense_n, limb = np.vstack(dense), np.vstack(dense_n), np.r_[limb, np.zeros(sum(map(len, on[1:])), int)]
    may = np.ones((BODY_POINTS, 5), bool)
    for kind, starts in enumerate((("root", "spine", "pelvis", "breast"), ("upperarm", "lowerarm"), ("wrist", "metacarpal", "finger"), ("upperleg",))):
        mine = body.share([b for b in body.order if b.startswith(starts)]) > 0.9
        for other in range(4):
            if {kind, other} in ({0, 1}, {0, 2}, {2, 3}, {1, 3}):
                may[mine, other + 1] = False
    tree, row = cKDTree(dense), np.arange(BODY_POINTS)
    near_head = on_head > 0.01  # the jaw must not catch on the shoulder
    for stiff, reach in zip(np.geomspace(300, 1.0, 36), np.geomspace(0.06, 0.012, 36)):
        n = normals(x, body.faces)
        far, i = tree.query(x, k=12, distance_upper_bound=0.08, workers=4)
        ok = far < np.where(near_head, reach, 0.08)[:, None]
        i[~ok] = 0
        ok &= may[row[:, None], limb[i]]
        good = ok & (np.einsum("vkc,vc->vk", dense_n[i], n) > 0.5)
        found = good.any(1) & ~inner
        i = i[row, np.where(found, good.argmax(1), 0)]
        step = dense[i] - x
        step = 0.7 * np.einsum("vc,vc->v", step, dense_n[i])[:, None] * dense_n[i] + 0.3 * step
        w = found.astype(float)
        w[at], step[at] = 20.0, goal - x[at]
        x = x + sla.splu((sp.diags(w + 1e-6) + stiff * surface.laplacian).tocsc()).solve(w[:, None] * step)
    miss = tree.query(x)[0]
    eyes = {side: (organs.of(f"{side} sclera").max(0) + organs.of(f"{side} sclera").min(0)) / 2 for side in ("Left", "Right")}
    front = skin.points[np.unique(faces)]
    lids = {s: front[(np.abs(front[:, 0] - c[0]) < 0.018) & (np.abs(front[:, 1] - c[1]) < 0.009) & (front[:, 2] > c[2])] for s, c in eyes.items()}
    ears, ear_points = np.zeros(BODY_POINTS, bool), {}
    for side in ("left", "right"):
        mine = np.array([rest[held[f"{side} ear {k}"]] for k in ("top", "lobe", "back", "front")])
        lo, hi = mine.min(0) - [0.012, 0.004, 0.004], mine.max(0) + [0.012, 0.004, 0.002]
        ears |= ((rest[:BODY_POINTS] > lo) & (rest[:BODY_POINTS] < hi)).all(1)
        # Ours: his are parts of their own; hers are her skin within a little of the marks, standing off the head.
        four = np.array([hold[f"{side} ear {k}"] for k in ("top", "lobe", "back", "front")])
        sign, own = (1 if side == "left" else -1), "FMA52781" in organs.ids
        p = organs.points[ear] if own else skin.points[np.unique(faces)]
        lo, hi = four.min(0) - [0.004, 0.002, 0.002], four.max(0) + [0.004, 0.002, 0.002]
        m = ((p[:, 1:] > lo[1:]) & (p[:, 1:] < hi[1:])).all(1) & ((p[:, 0] - marks.MIDDLE[sex] / 1000) * sign > 0.03)
        if not own:
            m &= (p[:, 0] * sign > (four[:, 0] * sign).min() - 0.002)
        ear_points[side] = p[m]
    return Fitted(sex, body, surface, stance, free, x, miss, held, ears, ear_points, inner, eyes, lids, marks.MIDDLE[sex] / 1000)


#: How deep a child's breastbone lies under the skin (metres).
OVER_BREASTBONE = 0.007


def _rib_cage(adult: Fitted, warp, goal: np.ndarray, size: float = 1.0) -> tuple[np.ndarray, np.ndarray]:
    """Points of the rib cage and where they go, so that the breastbone lies as near the skin as a child's: an adult's padding
    over it does not come along. The cage deepens evenly from its back, which stays."""
    bones = layer(adult.sex, "skeleton")
    breastbone = bones.of("Manubrium|Body of sternum")
    cage = np.vstack([breastbone, bones.of(".*(rib|costal cartilage)")])
    cage = cage[spread(cage, 350)]
    front, at = warp(breastbone), warp(cage)
    middle = np.abs(goal[:, 0] - front[:, 0].mean()) < 0.02
    levels = np.linspace(front[:, 1].min() + 0.005, front[:, 1].max() - 0.005, 8)

    def foremost(points: np.ndarray) -> np.ndarray:
        return np.array([points[np.argsort(np.abs(points[:, 1] - y))[:12], 2].max() for y in levels])

    short = np.maximum(foremost(goal[middle & (goal[:, 2] > front[:, 2].min())]) - OVER_BREASTBONE * size - foremost(front), 0)
    back = at[:, 2].min()
    out = np.interp(at[:, 1], levels, short) * np.clip((at[:, 2] - back) / (foremost(front).mean() - back), 0, 1)
    return cage, at + np.c_[np.zeros((len(at), 2)), out]


@dataclass
class Reshaped:
    map: radial.Split
    #: After it, for the skin alone.
    skin: radial.Radial | None
    #: The adult's skin places and where each goes.
    on_skin: np.ndarray
    goal: np.ndarray
    scale: float
    head: float

    def __call__(self, points: np.ndarray) -> np.ndarray:
        return self.map(np.asarray(points, float))

    def on_the_skin(self, points: np.ndarray) -> np.ndarray:
        return self.skin(self(points)) if self.skin else self(points)


def reshape(adult: Fitted, want: Target) -> Reshaped:
    """Steps 2 to 4."""
    body, surface, x = adult.body, adult.surface, adult.on_skin
    rest = _child(adult, want.age) if want.plain else body.shape(adult.sex, mix(want.age))
    stance = Stance(dict(adult.stance.ours), adult.stance.head, lengthen=want.lengthen)
    hand = {s: body.share([b for b in body.order if b.endswith(s) and b.startswith(("wrist", "metacarpal", "finger"))]) > 0.5 for s in (".L", ".R")}
    leg = {s: body.share([f"upperleg01{s}", f"upperleg02{s}"]) > 0.5 for s in (".L", ".R")}
    y, yj = adult.free.points, adult.free.joints
    trunk = np.clip(surface.smooth(body.share([b for b in body.order if b.startswith(("root", "spine", "pelvis", "breast", "clavicle", "shoulder"))]), 25), 0, 1)
    limbs = np.clip(surface.smooth(body.share([b for b in body.order if b.startswith(("upperarm", "lowerarm", "upperleg", "lowerleg"))]), 25), 0, 1)
    head = np.clip(surface.smooth(body.share(body.under("head")), 10), 0, 1)
    ends = np.clip(1 - trunk - limbs - head, 0, 1)
    bust = np.clip(1.6 * surface.smooth(body.share(["breast.L", "breast.R"]), 6), 0, 1) if adult.sex == "female" else np.zeros(BODY_POINTS)
    build = surface.smooth(x - y, 6)
    # How the head as a whole sits is his or her stance, not build: it stays.
    sits = (head[:, None] * build).sum(0) / head.sum()
    keep = (want.trunk * trunk + want.limbs * limbs + want.hands * ends + want.face * head) / (trunk + limbs + ends + head)
    keep = (keep * (1 - bust))[:, None]
    if want.plain:  # nor does anything of an adult's build stay round the groin
        skin = layer(adult.sex, "skin")
        far = cKDTree(skin.points[skin.part == skin.ids.index(NEUTRAL)]).query(x)[0]
        keep = keep * np.clip((far - 0.03) / 0.07, 0, 1)[:, None]
    for turn in range(6):
        other = pose(body, rest, stance)
        grow = want.height / np.ptp(other.points[:, 1])
        down = [0, other.points[:, 1].min() * grow, 0]
        k, kj = other.points * grow - down, {b: p * grow - down for b, p in other.joints.items()}
        ratio = surface.smooth(surface.size(k) / surface.size(y), 30)
        goal = k + ratio[:, None] * (head[:, None] * sits + keep * (build - head[:, None] * sits))
        if turn == 5:
            break
        for s in (".L", ".R"):  # swing each arm so that the hand stays as far from the thigh as ours, for the size
            h, g = np.flatnonzero(hand[s]), np.flatnonzero(leg[s])
            gap, near = cKDTree(x[g]).query(x[h])
            close = gap < gap.min() + 0.01
            h, g = h[close], g[near[close]]
            off = (ratio[h, None] * (x[h] - x[g]) - (goal[h] - goal[g])).mean(0) / ratio[h].mean()
            root = stance.ours[f"upperarm01{s}"]
            swing = between(x[h].mean(0) - root, x[h].mean(0) - root + [off[0], 0, off[2]])
            stance.ours |= {j: root + swing @ (p - root) for j, p in stance.ours.items() if j.endswith(s) and j.startswith(("lowerarm", "wrist", "finger"))}

    # The head to its measured size, about the top of the neck.
    neck = kj["head"] + ratio[cKDTree(y).query(yj["head"], 30)[1]].mean() * sits
    factor = 1.0
    for _ in range(6):
        sized = goal + (head * (factor - 1))[:, None] * (goal - neck)
        level = sized[[adult.marks["left brow"], adult.marks["right brow"]], 1].max() + 0.005
        factor *= want.head_round / head_round(sized[(head > 0.9) & ~adult.ears & ~adult.inner], level)
    goal = goal + (head * (factor - 1))[:, None] * (goal - neck)
    size = ratio * (1 + head * (factor - 1))

    # Control points: dense on the face and hands.
    close = (adult.miss < 0.004) & ~adult.inner
    hands = body.share([b for b in body.order if b.startswith(("wrist", "metacarpal", "finger"))]) > 0.5
    feet = body.share([b for b in body.order if b.startswith(("foot", "toe"))]) > 0.5
    face = (head > 0.5) & (y[:, 2] > yj["head"][2]) & ~adult.ears
    busty = bust > 0.05  # hers says nothing of the ribs behind
    groups = [(face, 1300), (hands, 500), (feet, 260), (~(face | adult.ears | hands | feet), 2300)]
    chosen = np.concatenate([(at := np.flatnonzero(g & close & ~busty))[spread(x[at], n)] for g, n in groups])
    near = cKDTree(y)
    inside, inside_goal, inside_at, inside_of = [], [], {}, []
    for j, p in adult.stance.ours.items():
        rig = j.replace("knee", "lowerleg01")
        around = near.query(yj[rig], 60)[1]
        moved = ((1 - keep[around]) * (build - head[:, None] * sits)[around]).mean(0)
        inside_at[j] = len(inside)
        inside.append(p)
        inside_of.append(j)
        inside_goal.append(kj[rig] + size[near.query(yj[rig], 30)[1]].mean() * (p - yj[rig] - moved))
    for side, s in (("Left", "l"), ("Right", "r")):
        c = adult.centres[side]
        lids = [adult.marks[f"{side.lower()} {m}"] for m in ("eye outer", "eye inner", "upper lid", "lower lid")]
        front = goal[lids].mean(0) + size[lids].mean() * (c - x[lids].mean(0))
        # The eye and its lids move as one piece: hers are shut, the free face's are open.
        ball = np.vstack([c + 0.011 * np.array([[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1]]), adult.lids[side][spread(adult.lids[side], 40)]])
        inside += list(ball)
        inside_of += [None] * len(ball)
        inside_goal += list(front + want.eyes * (ball - c))
    for side, ear in adult.ear.items():  # each ear moves as one piece with the side of the head round it, or it would crumple
        far = cKDTree(ear).query(x)[0]
        ring = np.flatnonzero((far > 0.008) & (far < 0.03) & close & ~adult.ears & (head > 0.5))
        some = ear[spread(ear, 60)]
        inside += list(some)
        inside_of += [None] * len(some)
        inside_goal += list(as_one(some, x[ring], goal[ring]))
    # The lips move as one piece too, with the skin round them.
    lips, ring = lips_and_ring(adult, close & (head > 0.5))
    inside += list(lips)
    inside_of += [None] * len(lips)
    inside_goal += list(as_one(lips, x[ring], goal[ring], want.lips))
    bones = layer(adult.sex, "skeleton")
    for side, s in SIDES:  # long bones stay straight: each goes with its own two joints, not with the flesh round it
        for a, c, name in LONG_BONES:
            p, q = adult.stance.ours[f"{a}.{s}"], adult.stance.ours[f"{c}.{s}"]
            pk, qk = (inside_goal[inside_at[f"{j}.{s}"]] for j in (a, c))
            bone = bones.of(name.format(side))
            along = (bone - p) @ (q - p) / ((q - p) @ (q - p))
            bone, along = bone[(along > 0.12) & (along < 0.88)], along[(along > 0.12) & (along < 0.88)]
            some = spread(bone, 40)
            across = bone[some] - p - along[some, None] * (q - p)
            thick = size[near.query(bone[some], 20)[1]].mean(1)
            inside += list(bone[some])
            inside_of += [a] * len(some)
            inside_goal += list(pk + along[some, None] * (qk - pk) + thick[:, None] * (across @ between(q - p, qk - pk).T))
    split, goal, scale = through(adult, inside, inside_goal, inside_of, chosen, goal, lips, want.height, (lambda warp: _rib_cage(adult, warp, goal, want.size)) if want.plain else None, want.slack, want.give)
    plain = plain_skin(adult.sex, split, sample(goal, body.faces, 1_000_000)[:2], want.size, want.plain_slack) if want.plain else None
    return Reshaped(split, plain, x, goal, float(np.median(ratio)), factor)


def through(adult: Fitted, inside: list, inside_goal: list, inside_of: list, chosen: np.ndarray, goal: np.ndarray, lips: np.ndarray, height: float, cage=None, slack: float = radial.SLACK, give: float = 0.007) -> tuple[radial.Split, np.ndarray, float]:
    """Step 4: the maps through the `chosen` skin points and those inside (each with the rig's joint it goes by, if any), scaled
    to `height` and stood on the ground; the goal there; and the scale. `cage`: more control points, from the first map."""
    body, surface, x = adult.body, adult.surface, adult.on_skin
    trunk = np.clip(surface.smooth(body.share([b for b in body.order if b.startswith(("root", "spine", "pelvis", "breast", "clavicle", "shoulder"))]), 25), 0, 1)
    hands = body.share([b for b in body.order if b.startswith(("wrist", "metacarpal", "finger"))]) > 0.5
    clear = np.ones(len(chosen), bool)
    for piece in (*adult.ear.values(), *adult.lids.values(), lips):
        clear &= cKDTree(piece).query(x[chosen])[0] > give
    # Where two parts all but touch, one leads: the arm over the chest.
    is_arm = body.share([b for b in body.order if b.startswith("upperarm")]) > 0.5
    is_trunk = ~is_arm & (trunk > 0.5)
    clear &= ~(is_trunk[chosen] & (cKDTree(x[is_arm]).query(x[chosen])[0] < 0.012))
    chosen = chosen[clear]
    chosen = chosen[_agrees(x[chosen], goal[chosen])]
    source, target = np.vstack([inside, x[chosen]]), np.vstack([inside_goal, goal[chosen]])
    # Fingers beside a thigh slide past it, which one smooth map cannot do: the arms have their own, and the body's map
    # leaves the hands out. Both hold the forearms, where one gives way to the other.
    arm = body.share([b for b in body.order if b.startswith(("upperarm", "lowerarm", "wrist", "metacarpal", "finger"))]) > 0.5
    of_arm = np.zeros(len(source), bool)
    of_hand = np.zeros(len(source), bool)
    of_arm[len(inside):], of_hand[len(inside):] = arm[chosen], hands[chosen]
    of_arm[:len(inside)] = [n is not None and n.startswith(("upperarm", "lowerarm", "wrist", "finger")) for n in inside_of]
    of_hand[:len(inside)] = [n is not None and n.startswith(("wrist", "finger")) for n in inside_of]
    arms = radial.fit(*_apart(source[of_arm], target[of_arm]), slack)
    source, target = source[~of_hand], target[~of_hand]
    trunk_map = radial.fit(*_apart(source, target), slack)
    if cage:
        more, to = cage(trunk_map)
        trunk_map = radial.fit(*_apart(np.vstack([source, more]), np.vstack([target, to])), slack)
    skin = layer(adult.sex, "skin")
    limb = np.array([_limb(names_of().get(i, i)) for i in skin.ids])[skin.part]
    reach = []
    for s, sign in (("L", 1), ("R", -1)):
        mine = skin.points[:, 0] * sign > 0
        reach.append(radial.parting(skin.points[mine & np.isin(limb, (2, 3))], skin.points[mine & ~np.isin(limb, (2, 3))], adult.stance.ours[f"lowerarm01.{s}"], adult.stance.ours[f"wrist.{s}"]))
    split = radial.Split(trunk_map, arms, reach)
    # On the ground, at the height asked for.
    tall = split(skin.points[np.unique(skin.without(HAIR | GENITAL))])[:, 1]
    scale = height / np.ptp(tall)
    down = np.array([0, -scale * tall.min(), 0])
    split, goal = radial.scaled(split, scale, down), goal * scale + down
    return split, goal, scale


def as_one(piece: np.ndarray, source: np.ndarray, target: np.ndarray, size: float = 1.0) -> np.ndarray:
    """`piece` moved, turned and sized as a whole, as `source` round it goes to `target`; and then `size` times as large, about its middle."""
    a, b = source.mean(0), target.mean(0)
    turn, bigger = best_turn(source, target, about=None), np.sqrt(((target - b) ** 2).sum() / ((source - a) ** 2).sum())
    out = (piece - a) @ turn.T * bigger + b
    return out if size == 1 else out.mean(0) + size * (out - out.mean(0))


def lips_and_ring(adult: Fitted, among: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Points of our lips, and which of the free points `among` those given lie round them."""
    ours, middle = layer(adult.sex, "skin").of("Skin of head"), adult.on_skin[adult.marks["mouth"]]
    away = np.linalg.norm((adult.on_skin - middle) / LIPS, axis=1)
    lips = ours[np.linalg.norm((ours - middle) / LIPS, axis=1) < 1]
    return lips[spread(lips, 120)], np.flatnonzero((away > 1.1) & (away < 1.8) & among)


def _child(adult: Fitted, age: float) -> np.ndarray:
    """The free body of a child: the boy's, with her own head for a girl. The free girl has a woman's waist and hips, which
    children do not: Snyder et al. (1977) give the trunk's breadths at these ages for both sexes together."""
    body = adult.body
    boy = body.shape("male", mix(age))
    if adult.sex == "male":
        return boy
    girl = body.shape(adult.sex, mix(age))
    head = np.clip(adult.surface.smooth(body.share(body.under("head")), 10), 0, 1)
    out = boy.copy()
    out += (girl + body.joint(boy, "head") - body.joint(girl, "head") - boy) * np.r_[head, np.zeros(len(boy) - len(head))][:, None]
    return out


def _agrees(source: np.ndarray, target: np.ndarray, limit: float = 1.0) -> np.ndarray:
    """Which points move much as the points round them do: a match that landed on the wrong spot does not."""
    far, near = cKDTree(source).query(source, k=9)
    move = target - source
    off = np.linalg.norm(move[near[:, 1:]] - move[:, None], axis=2) / np.maximum(far[:, 1:], 0.002)
    return np.median(off, 1) < limit


def held_at(points: np.ndarray, places: np.ndarray) -> np.ndarray:
    """The point nearest each place."""
    return cKDTree(points).query(places)[1]


def _apart(source: np.ndarray, target: np.ndarray, gap: float = 0.0015) -> tuple[np.ndarray, np.ndarray]:
    """Drops control points closer than `gap` to an earlier one, which would tear the map."""
    pairs = cKDTree(source).query_pairs(gap, output_type="ndarray")
    keep = np.setdiff1d(np.arange(len(source)), pairs.max(1) if len(pairs) else [])
    return source[keep], target[keep]
