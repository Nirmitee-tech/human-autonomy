"""The map from one of our adults to the same body in old age.

An old person is not a smaller one: the bones of the limbs, the hands, feet and skull keep their size. Height goes from the
spine, which shortens and rounds; the limbs thin, the waist widens, the face and ears sag and grow. So nothing here is
another body's but the face's change: our own adult is bent, and drawn in or out by published amounts (`groups.py`).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .bodies import GENITAL, HAIR, layer
from .pose import SIDES, best_turn
from .reshape import LONG_BONES, Fitted, Reshaped, as_one, lips_and_ring, spread, through
from .shapes import mix


@dataclass
class Older:
    """A body to make. Lengths in metres."""

    age: float
    #: The age our adult's body is.
    since: float
    #: Height lost since then.
    loss: float
    #: How much more the upper back rounds forward (degrees).
    round: float
    #: Girths beside our adult's: upperarm, lowerarm, upperleg, lowerleg, waist.
    girth: dict[str, float]
    #: The ears' size beside our adult's: they grow about 0.22 mm a year (Heathcote 1995).
    ears: float = 1.0
    #: The share of the upper back's added tilt that the neck does not take back.
    bow: float = 0.2
    #: An old body keeps all an adult has.
    plain: bool = False


def smoothstep(t: np.ndarray) -> np.ndarray:
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


class Spine:
    """Our spine's own line, by its disks, and what rounding and shortening it does to the trunk, neck and head."""

    STEP = 0.0005

    def __init__(self, sex: str):
        bones = layer(sex, "skeleton")

        def disk(of: str) -> np.ndarray:
            return bones.of(f"Intervertebral dis[ck] of {of}").mean(0)

        nth = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth".split()
        path = [disk(f"{n} lumbar vertebra") for n in nth[4::-1]] + [disk(f"{n} thoracic vertebra") for n in nth[::-1]]
        path += [disk(f"{n} cervical vertebra") for n in nth[6:1:-1]] + [bones.of("Atlas").mean(0)]
        self.path = np.array(path)
        self.sacrum, self.loin, self.chest, self.skull = (self.path[i][1] for i in (0, 5, 16, -1))
        self.y = np.arange(self.sacrum - 0.02, 2.0, self.STEP)
        z = np.interp(self.y, self.path[:, 1], self.path[:, 2])
        k = np.exp(-0.5 * (np.arange(-80, 81) * self.STEP / 0.012) ** 2)
        self.z = np.convolve(np.pad(z, 80, "edge"), k / k.sum(), "valid")
        self.bend(0, 1, 0)

    def bend(self, degrees: float, long: float, bow: float) -> Spine:
        """Rounds the upper back forward by `degrees`, which the neck takes back but for the share `bow`; the spine between the
        sacrum and neck becomes `long` times as long."""
        y = self.y
        up, back = smoothstep((y - self.loin) / (self.chest - self.loin)), smoothstep((y - self.chest) / (self.skull - self.chest))
        self.tilt = np.radians(degrees) * (up - (1 - bow) * back)
        ramp = smoothstep((y - self.sacrum) / 0.03) * smoothstep((self.chest - y) / 0.03)
        s, slope = 1 + (long - 1) * ramp, np.gradient(self.z, self.STEP)
        sin, cos = np.sin(self.tilt), np.cos(self.tilt)
        self.to_y = y[0] + np.r_[0, np.cumsum((s * cos - slope * sin)[:-1])] * self.STEP
        self.to_z = self.z[0] + np.r_[0, np.cumsum((s * sin + slope * cos)[:-1])] * self.STEP
        return self

    def __call__(self, p: np.ndarray, at: float | None = None) -> np.ndarray:
        """Where points go: each with the spine beside it, or all as one piece with the spine at the height `at`."""
        beside = np.full(len(p), at) if at is not None else p[:, 1]

        def there(values: np.ndarray) -> np.ndarray:
            return np.interp(beside, self.y, values)

        up, off, tilt = p[:, 1] - beside, p[:, 2] - there(self.z), there(self.tilt)
        sin, cos = np.sin(tilt), np.cos(tilt)
        out = np.c_[p[:, 0], there(self.to_y) + up * cos - off * sin, there(self.to_z) + up * sin + off * cos]
        return np.where((beside > self.y[0])[:, None], out, p)


def curve(sex: str, carry=lambda points: points) -> float:
    """How far the upper back turns between its third and twelfth disks (degrees), by the line through its disks."""
    spine = Spine(sex)
    p = carry(spine.path)[5:17]  # the twelfth to the first
    a, b = p[2] - p[0], p[10] - p[8]
    return float(np.degrees(np.arctan2(b[2], b[1]) - np.arctan2(a[2], a[1])))


#: Along each limb, joint to joint, how much of its change in girth each place takes: none at elbow, knee and ankle.
ALONG = {
    "upperarm": ([-0.3, 0.0, 0.35, 0.65, 1.0], [0.3, 0.6, 1, 1, 0]),
    "lowerarm": ([0.0, 0.2, 0.45, 1.0], [0, 1, 1, 0]),
    "upperleg": ([-0.2, 0.05, 0.4, 0.65, 1.0], [0, 0.4, 1, 1, 0]),
    "lowerleg": ([0.0, 0.2, 0.45, 1.0], [0, 1, 1, 0]),
}


def _girths(adult: Fitted, want: Older) -> np.ndarray:
    """Where each free point on our skin goes when the limbs thin and the waist widens."""
    body, surface, x, ours = adult.body, adult.surface, adult.on_skin, adult.stance.ours
    out = x.copy()
    for _, s in SIDES:
        for (a, c, _), name in zip(LONG_BONES, ("upperarm", "lowerarm", "upperleg", "lowerleg")):
            mine = np.clip(surface.smooth(body.share([f"{name}01.{s}", f"{name}02.{s}"]), 8), 0, 1)
            p, q = ours[f"{a}.{s}"], ours[f"{c}.{s}"]
            t = (x - p) @ (q - p) / ((q - p) @ (q - p))
            way = x - p - t[:, None] * (q - p)
            out += (mine * (want.girth.get(name, 1) - 1) * np.interp(t, *ALONG[name]))[:, None] * way
    trunk = np.clip(surface.smooth(body.share([b for b in body.order if b.startswith(("root", "spine", "pelvis"))]), 8), 0, 1)
    hips = layer(adult.sex, "skeleton").of("(Left|Right) hip bone")
    waist = hips[:, 1].max() + 0.02
    middle = x[(np.abs(x[:, 1] - waist) < 0.02) & (trunk > 0.8)]
    middle = (middle.min(0) + middle.max(0)) / 2
    way = (x - middle) * [1, 0, 1]
    near = np.exp(-0.5 * ((x[:, 1] - waist - 0.02) / 0.075) ** 2)
    front = 1 + 0.7 * way[:, 2] / np.maximum(np.linalg.norm(way, axis=1), 1e-9)  # most of it in front
    return out + (trunk * near * front * (want.girth.get("waist", 1) - 1))[:, None] * way


def _face(adult: Fitted, want: Older) -> np.ndarray:
    """How the free face changes between the two ages, the skulls laid on each other."""
    body, sex = adult.body, adult.sex
    head = np.clip(adult.surface.smooth(body.share(body.under("head")), 10), 0, 1)
    whole = [body.shape(sex, mix(a)) for a in (want.since, want.age)]
    back = body.joint(whole[0], "head")[2]
    then, now = (w[: len(head)] for w in whole)
    skull = np.flatnonzero((head > 0.95) & ~adult.ears & ~adult.inner & ((then[:, 1] > then[adult.marks["left brow"], 1] + 0.01) | (then[:, 2] < back)))
    turn = best_turn(now[skull], then[skull], about=None)
    size = np.ptp(adult.free.points[:, 1]) / np.ptp(then[:, 1])
    change = (now - now[skull].mean(0)) @ turn.T + then[skull].mean(0) - then
    change = adult.surface.smooth(change, 3) * size @ adult.free.turns["head"].T
    return head[:, None] * change


def grow_old(adult: Fitted, want: Older) -> Reshaped:
    body, surface, x, ours = adult.body, adult.surface, adult.on_skin, adult.stance.ours
    bones, skin = layer(adult.sex, "skeleton"), layer(adult.sex, "skin")
    spine, tall = Spine(adult.sex), np.ptp(skin.points[np.unique(skin.without(HAIR | GENITAL)), 1])
    crown = x[[adult.marks["crown"]]]
    head = np.clip(surface.smooth(body.share(body.under("head")), 10), 0, 1)
    long = 1.0
    for _ in range(8):  # as short as leaves the height asked for
        spine.bend(want.round, long, want.bow)
        long -= (crown[0, 1] - spine(crown, spine.skull)[0, 1] - want.loss) / (spine.sacrum - spine.chest)
    # The arms hang from where the shoulders go.
    arm = {s: np.clip(surface.smooth(body.share([b for b in body.order if b.endswith(f".{s}") and b.startswith(("upperarm", "lowerarm", "wrist", "metacarpal", "finger"))]), 12), 0, 1) for _, s in SIDES}
    hang = {s: spine(ours[f"upperarm01.{s}"][None])[0] - ours[f"upperarm01.{s}"] for _, s in SIDES}
    flesh = _girths(adult, want) + _face(adult, want)
    # The head goes with the skull, jaw and all, and a breast with the ribs behind it.
    bent = spine(flesh) + head[:, None] * (spine(flesh, spine.skull) - spine(flesh))
    if adult.sex == "female":
        for s in (".L", ".R"):
            breast = np.clip(1.6 * surface.smooth(body.share([f"breast{s}"]), 6), 0, 1)
            bent += breast[:, None] * (spine(flesh, (breast * x[:, 1]).sum() / breast.sum()) - spine(flesh))
    w = arm["L"] + arm["R"]
    goal = (1 - w)[:, None] * bent + w[:, None] * flesh + sum(arm[s][:, None] * hang[s] for _, s in SIDES)

    close = (adult.miss < 0.004) & ~adult.inner
    hands = body.share([b for b in body.order if b.startswith(("wrist", "metacarpal", "finger"))]) > 0.5
    feet = body.share([b for b in body.order if b.startswith(("foot", "toe"))]) > 0.5
    face = (head > 0.5) & (adult.free.points[:, 2] > adult.free.joints["head"][2]) & ~adult.ears
    groups = [(face, 1300), (hands, 500), (feet, 260), (~(face | adult.ears | hands | feet), 2300)]
    chosen = np.concatenate([(at := np.flatnonzero(g & close))[spread(x[at], n)] for g, n in groups])

    inside, inside_goal, inside_of = [], [], []

    def add(points: np.ndarray, to: np.ndarray, of: str | None = None) -> None:
        inside.extend(points)
        inside_goal.extend(to)
        inside_of.extend([of] * len(points))

    for j, p in ours.items():
        add(p[None], p[None] + (hang[j[-1]] if j.startswith(("upperarm", "lowerarm", "wrist", "finger")) else 0), j)
    for side, s in SIDES:  # the limbs' bones move whole
        for a, _, name in LONG_BONES:
            bone = bones.of(name.format(side))
            some = bone[spread(bone, 60)]
            add(some, some + (hang[s] if "arm" in a else 0), a)
        c, lids = adult.centres[side], adult.lids[side]
        ball = np.vstack([c + 0.011 * np.array([[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1]]), lids[spread(lids, 40)]])
        add(ball, spine(ball, spine.skull))
    for name, n in ((".*vertebra|Atlas|Axis|Intervertebral dis[ck].*", 260), ("Manubrium|Body of sternum|.*(rib|costal cartilage)", 350), ("(Left|Right) (clavicle|scapula)", 80), ("(Left|Right) hip bone|Sacrum", 80)):
        bone = bones.of(name)
        some = bone[spread(bone, n)]
        add(some, spine(some))
    for name, n in (("Frontal bone|Occipital bone|(Left|Right) (parietal|temporal) bone", 120), ("Mandible|(Left|Right) (maxilla|zygomatic bone)", 60)):
        bone = bones.of(name)
        some = bone[spread(bone, n)]
        add(some, spine(some, spine.skull))
    for side, ear in adult.ear.items():
        far = np.linalg.norm(x[:, None] - ear[spread(ear, 60)][None], axis=2).min(1)
        ring = np.flatnonzero((far > 0.008) & (far < 0.03) & close & ~adult.ears & (head > 0.5))
        some = ear[spread(ear, 60)]
        root = some[np.argsort(np.abs(some[:, 0] - adult.middle))[:12]].mean(0)
        add(some, as_one(root + want.ears * (some - root), x[ring], goal[ring]))
    lips, ring = lips_and_ring(adult, close & (head > 0.5))
    add(lips, as_one(lips, x[ring], goal[ring]))
    split, goal, scale = through(adult, inside, inside_goal, inside_of, chosen, goal, lips, tall - want.loss)
    return Reshaped(split, None, x, goal, scale, 1.0)
