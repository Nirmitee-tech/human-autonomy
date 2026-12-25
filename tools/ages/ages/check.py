"""What a reshaped body must pass before its map is written."""
from __future__ import annotations

import numpy as np

from . import radial
from .bodies import GENITAL, HAIR, layer
from .groups import KEPT, KEPT_WITHIN, SIZES, WITHIN
from .measure import sizes
from .older import Older, curve
from .plain import MOST, Front
from .reshape import Reshaped, Target

LAYERS = ("skeleton", "skin", "muscles", "organs", "arteries", "veins", "nervous", "lymphatic")


def folds(sex: str, made: Reshaped, points: int = 4000) -> dict[str, float]:
    """The share of each layer's points where the map turns space inside out."""
    pick = np.random.default_rng(0)
    out = {}
    for name in LAYERS:
        p = layer(sex, name).points
        p = p[pick.choice(len(p), min(points, len(p)), replace=False)]
        out[name] = float((np.linalg.det(radial.stretch(made, p)) <= 0).mean())
    return out


def skin_faces(sex: str, made: Reshaped) -> tuple[float, float]:
    """The share of the shown skin's triangles that its own map turns over, and the most it lengthens an edge."""
    skin = layer(sex, "skin")
    f = skin.without(HAIR | GENITAL)
    before, after = made(skin.points), made.on_the_skin(skin.points)

    def normal(p: np.ndarray) -> np.ndarray:
        return np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])

    def edge(p: np.ndarray) -> np.ndarray:
        return np.linalg.norm(p[f] - p[np.roll(f, 1, 1)], axis=2)

    return float((np.einsum("ij,ij->i", normal(before), normal(after)) < 0).mean()), float((edge(after) / np.maximum(edge(before), 0.001)).max())


def check(group: str, sex: str, want: Target | Older, made: Reshaped) -> list[str]:
    """Prints the measures; returns what is wrong."""
    wrong = []
    adult, now = sizes(sex), sizes(sex, made)
    print(f"{sex} {group} (cm): ours at {want.age}, published, our adult")
    for k, v in now.items():
        ref = SIZES.get(group, {}).get(k)
        print(f"  {k:24s}{v:7.1f}  {ref or '':>6}  {adult[k]:7.1f}")
        if ref and abs(v / ref - 1) > WITHIN:
            wrong.append(f"{k} is {v} cm, not near {ref}")
    height = adult["stature"] / 100 - want.loss if isinstance(want, Older) else want.height
    if abs(now["stature"] / 100 - height) > 0.002:
        wrong.append(f"stature is {now['stature']} cm")
    if isinstance(want, Older):
        wrong += [f"{k} is {now[k]} cm, but our adult's {adult[k]} stays" for k in KEPT if abs(now[k] / adult[k] - 1) > KEPT_WITHIN]
        before, after = curve(sex), curve(sex, made)
        print(f"  the upper back turns {before:.0f} degrees in our adult, {after:.0f} now")
        if abs(after - before - want.round) > 4:
            wrong.append(f"the upper back rounds by {after - before:.0f} degrees, not {want.round:.0f}")
    folded = folds(sex, made)
    print("  folded points: " + ", ".join(f"{k} {v:.2%}" for k, v in folded.items()))
    wrong += [f"{k} folds at {v:.2%} of its points" for k, v in folded.items() if v > 0.001]
    turned, stretched = skin_faces(sex, made)
    print(f"  skin triangles as laid: {turned:.2%} turned over, at most {stretched:.1f} times as long as the body's map makes them")
    if turned > 0.002 or stretched > 12:
        wrong.append("the skin is torn")
    if want.plain:
        body = Front(sex, lambda p: made(p) / want.size)
        skin = layer(sex, "skin")
        deep = body.depth(made.on_the_skin(skin.points[np.unique(skin.without(HAIR | GENITAL))]) / want.size) * want.size
        print(f"  chest skin over ribs and muscles: at most {deep * 1000:.0f} mm")
        if deep > MOST * want.size:
            wrong.append(f"the chest stands {deep * 1000:.0f} mm over the ribs and muscles: a child's is flat")
    return wrong
