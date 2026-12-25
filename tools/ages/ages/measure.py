"""A body's sizes, taken where Snyder et al. (1977) took theirs as nearly as bones and skin allow. Centimetres."""
from __future__ import annotations

import numpy as np
from scipy.spatial import ConvexHull

from .bodies import GENITAL, HAIR, layer
from .reshape import head_round


def sizes(sex: str, carry=lambda points: points) -> dict[str, float]:
    skin, bones = layer(sex, "skin"), layer(sex, "skeleton")
    points = carry(skin.points)
    shown = points[np.unique(skin.without(HAIR | GENITAL))]

    def bone(name: str) -> np.ndarray:
        return carry(bones.of(name))

    def on_skin(name: str) -> np.ndarray:
        return points[np.isin(skin.points.view([("", float)] * 3).ravel(), skin.of(name).view([("", float)] * 3).ravel())]

    radius, shoulder, hand = bone("Left radius"), bone("Left scapula"), on_skin("Skin of left hand")
    tip, wrist = radius[radius[:, 1].argmin()], radius[radius[:, 1].argmax()]
    blades = [bone(f"{s} scapula")[:, 0] for s in ("Left", "Right")]
    brow = carry(bones.of("Frontal bone"))
    level = brow[brow[:, 2] > np.quantile(brow[:, 2], 0.98)][:, 1].mean()
    skull = shown[shown[:, 1] > level]
    out = {
        "stature": np.ptp(shown[:, 1]),
        "head circumference": head_round(shown, level),
        "head breadth": np.ptp(skull[:, 0]),
        "head length": np.ptp(skull[:, 2]),
        "breastbone top height": bone("Manubrium|Manubrium of sternum|Sternum")[:, 1].max(),
        "hip crest height": bone("Left hip bone")[:, 1].max(),
        "shin top height": bone("Left tibia")[:, 1].max(),
        "upper arm": np.linalg.norm(shoulder[shoulder[:, 0].argmax()] - wrist),
        "forearm": np.linalg.norm(wrist - tip),
        "hand": np.linalg.norm(hand[hand[:, 1].argmin()] - tip),
        "foot": longest(shown[(shown[:, 1] < 0.045 * np.ptp(shown[:, 1])) & (shown[:, 0] > shown[:, 0].mean())][:, [0, 2]]),
        "shoulder points": blades[0].max() - blades[1].min(),
    }
    return {k: round(float(v) * 100, 1) for k, v in out.items()}


def longest(points: np.ndarray) -> float:
    hull = points[ConvexHull(points).vertices]
    return float(np.linalg.norm(hull[:, None] - hull[None], axis=2).max())


