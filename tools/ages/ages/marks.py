"""The same places on two faces, picked by eye on gridded pictures.

Millimetres: x (his or her left is positive) and how far below the top of the bare scalp. Each lies on the front of the
face there. The free face's are on MakeHuman's young shape at its own size; ears are z and the same depth, seen from the
side, on each side.
"""
from __future__ import annotations

import numpy as np

FACE: dict[str, dict[str, dict[str, tuple[float, float]]]] = {
    "male": {
        "ours": {
            "nasion": (0, 106), "nose tip": (0, 152), "under nose": (0, 165), "upper lip": (0, 176), "mouth": (0, 184),
            "lower lip": (0, 190), "chin fold": (0, 201), "chin": (0, 213), "under chin": (0, 228),
            "eye outer": (45, 123), "eye inner": (17, 125), "upper lid": (31, 115), "lower lid": (31, 130),
            "brow": (30, 101), "nostril": (19, 158), "mouth corner": (28, 182),
        },
        "free": {
            "nasion": (0, 110), "nose tip": (0, 149), "under nose": (0, 160), "upper lip": (0, 171), "mouth": (0, 180),
            "lower lip": (0, 188), "chin fold": (0, 198), "chin": (0, 207), "under chin": (0, 223),
            "eye outer": (43, 111), "eye inner": (17, 115), "upper lid": (30, 104), "lower lid": (30, 119),
            "brow": (30, 98), "nostril": (18, 152), "mouth corner": (23, 181),
        },
    },
    "female": {
        "ours": {
            "nasion": (5, 112), "nose tip": (8, 153), "under nose": (8, 165), "upper lip": (8, 176), "mouth": (8, 186),
            "lower lip": (8, 193), "chin": (8, 214), "under chin": (8, 227),
            "eye outer": (42, 119), "eye inner": (16, 120), "upper lid": (29, 112), "lower lid": (29, 128),
            "brow": (29, 100), "nostril": (22, 156), "mouth corner": (28, 183),
        },
        "free": {
            "nasion": (0, 100), "nose tip": (0, 135), "under nose": (0, 148), "upper lip": (0, 156), "mouth": (0, 165),
            "lower lip": (0, 173), "chin": (0, 190), "under chin": (0, 201),
            "eye outer": (42, 103), "eye inner": (16, 106), "upper lid": (29, 97), "lower lid": (29, 111),
            "brow": (29, 91), "nostril": (17, 142), "mouth corner": (22, 166),
        },
    },
}
#: x of the middle of each of our faces: she holds her head a little to her left.
MIDDLE = {"male": 0.0, "female": 8.0}

EARS: dict[str, dict[str, dict[str, tuple[float, float]]]] = {
    "male": {"free": {"top": (45, 104), "lobe": (55, 154), "back": (31, 125), "front": (58, 130)}},
    "female": {
        "ours": {"top": (-35, 95), "lobe": (-25, 155), "back": (-53, 118), "front": (-20, 125)},
        "free": {"top": (43, 102), "lobe": (55, 147), "back": (28, 118), "front": (56, 128)},
    },
}


def face(sex: str, whose: str) -> dict[str, tuple[float, float]]:
    """Every mark, the paired ones on both sides (`right`, `left`)."""
    middle = MIDDLE[sex] if whose == "ours" else 0.0
    out: dict[str, tuple[float, float]] = {}
    for name, (x, d) in FACE[sex][whose].items():
        if name in ("eye outer", "eye inner", "upper lid", "lower lid", "brow", "nostril", "mouth corner"):
            out |= {f"left {name}": (middle + x, d), f"right {name}": (middle - x, d)}
        else:
            out[name] = (x, d)
    return out


def on_surface(points: np.ndarray, normals: np.ndarray, at: tuple[float, float], axis: int, sign: float, reach: float = 0.003) -> np.ndarray:
    """Of densely sampled `points`, the outermost along `sign` × `axis` near `at` (metres: the other horizontal axis, then height)."""
    other = 0 if axis == 2 else 2
    off = np.hypot(points[:, other] - at[0], points[:, 1] - at[1])
    near = np.flatnonzero((off < reach) & (normals[:, axis] * sign > 0))
    if not len(near):
        raise ValueError(f"nothing on the surface at {at}")
    best = near[np.argsort(-points[near, axis] * sign)[: max(1, len(near) // 5)]]
    return points[best[np.argmin(off[best])]]
