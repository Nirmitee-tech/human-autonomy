"""A child's skin in front: a plain chest and a plain front of the hips, alike for both sexes.

The adults' skin there carries an adult's build, and a child has none of it. So nothing of its shape is kept. On the chest
the skin is laid anew over the ribs and muscles, at one small depth; on the front of the hips it is laid on the free child's
own plain surface. Both only meet the rest of the skin at the patch's edge. Only the skin moves; what is under it stays. `Front.depth` measures what came of it, and `python -m ages` refuses a body over MOST.
"""
from __future__ import annotations

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as sla
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from . import radial
from .bodies import GENITAL, HAIR, layer

#: The least depth of skin over muscle (metres).
COVER = 0.0035
#: The most a child's chest may stand over the muscles and ribs (metres); our adults' stand 0.038 and 0.090.
MOST = 0.02
#: How near the free child's surface the front of the hips must come (metres).
NEAR = 0.002

#: The skin of the head, and the plain piece that closes an adult's groin.
HEAD, NEUTRAL = "FMA12166", "FMA22984~neutral"
#: What a whole sheet holds at least (cubic metres).
SHEET = 0.01


def plain_skin(sex: str, warp, free_child: tuple[np.ndarray, np.ndarray], size: float = 1.0, slack: float = 1e-5) -> radial.Radial:
    """`_plain_skin`, whose lengths suit the kid, for a body `size` times the kid's."""
    if size == 1:
        return _plain_skin(sex, warp, free_child, slack)
    return _plain_skin(sex, lambda p: warp(p) / size, (free_child[0] / size, free_child[1]), slack).sized(size)


def _plain_skin(sex: str, warp, free_child: tuple[np.ndarray, np.ndarray], slack: float) -> radial.Radial:
    """The map, for skin already reshaped by `warp`, that lays the plain patches. `free_child`: points densely over the free
    child's surface, standing as this body does, and its normal at each."""
    skin = layer(sex, "skin")
    faces = skin.without(HAIR | GENITAL)
    faces = outer(skin.points, faces, skin.part[faces[:, 0]] == skin.ids.index(HEAD))
    points = warp(skin.points)
    # One mesh over the seams between its parts.
    _, first, weld = np.unique(np.round(skin.points * 20000).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    weld = weld.ravel()
    at, tri = points[first], weld[faces]
    shown = np.unique(tri)
    e = np.vstack([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])
    e = np.unique(np.sort(e[e[:, 0] != e[:, 1]], 1), axis=0)
    n = len(at)
    near = 1 / np.maximum(np.linalg.norm(at[e[:, 0]] - at[e[:, 1]], axis=1), 1e-4)
    side = sp.coo_matrix((np.r_[near, near], (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n)).tocsr()
    smooth = sp.eye(n) - sp.diags(1 / np.maximum(np.asarray(side.sum(1)).ravel(), 1e-12)) @ side
    body = Front(sex, warp)
    chest, hips = body.chest(at), body.hips(at)
    hidden = np.setdiff1d(np.arange(n), shown)
    chest[hidden] = hips[hidden] = False
    x = at.copy()
    # The hips' front: onto the free child's, by a smooth movement that dies out at the edge.
    free = np.flatnonzero(hips)
    a = smooth[:, free]
    inside = np.clip(cKDTree(at[np.setdiff1d(shown, free)]).query(at[free])[0] / 0.025, 0, 1) ** 2
    on, facing = free_child
    close = np.linalg.norm(on - body.pubis, axis=1) < 0.25
    on, facing = on[close], facing[close]
    tree = cKDTree(on)
    for stiff in np.geomspace(30, 0.3, 24):
        i = tree.query(x[free], k=12)[1]
        ours = _normals(x, tri)[free]
        fits = np.einsum("vkc,vc->vk", facing[i], ours) > 0.5
        i = i[np.arange(len(free)), fits.argmax(1)]
        off = np.einsum("vc,vc->v", on[i] - x[free], facing[i])[:, None] * facing[i]
        pull = inside * fits.any(1)
        x[free] = at[free] + sla.splu((stiff * (a.T @ a) + sp.diags(pull + 1e-6)).tocsc()).solve(pull[:, None] * (x[free] + off - at[free]))
    left = np.quantile(tree.query(x[free][inside == 1])[0], 0.99)
    if left > NEAR:
        raise ValueError(f"the front of the hips stands {left * 1000:.1f} mm off the free child's plain surface")
    # The chest, as distances round the rib cage: spread evenly between the edges, whatever stood there, and just over the
    # ribs and muscles.
    free, held = np.flatnonzero(chest), np.flatnonzero(~chest)
    c = body.round(x)
    c[free] = sla.splu(smooth[free][:, free].tocsc()).solve(-(smooth[free][:, held] @ c[held]))
    a, b = smooth[:, free], -(smooth[:, held] @ c[held, 2])
    cover = body.cover(c[free]) + COVER
    # Near the patch's edge it follows the skin beside it, and only further in the ribs, so that no edge shows.
    beside = held[np.isin(held, shown)]
    pull = 0.0001 + 0.004 * np.clip(cKDTree(at[beside]).query(at[free])[0] / 0.045, 0, 1) ** 2
    for _ in range(12):
        c[free, 2] = sla.splu((a.T @ a + sp.diags(pull)).tocsc()).solve(a.T @ b + pull * cover)
        low = c[free, 2] < cover - 0.0008
        if not low.any():
            break
        pull[low] *= 4
    x[free] = body.back(c[free])
    patch = chest | hips
    free, held = np.flatnonzero(patch), np.flatnonzero(~patch)
    around = held[np.isin(held, shown)]
    around = around[cKDTree(at[free]).query(at[around])[0] < 0.2]
    ring = around[cKDTree(at[free]).query(at[around])[0] < 0.03]
    rest = around[:: max(1, len(around) // 700)]
    held = np.union1d(ring, rest)
    far = warp(layer(sex, "skin").points[::60])
    far = far[cKDTree(at[free]).query(far)[0] > 0.2]
    source, target = np.vstack([at[free], at[held], far]), np.vstack([x[free], at[held], far])
    pairs = cKDTree(source).query_pairs(0.0006, output_type="ndarray")
    keep = np.setdiff1d(np.arange(len(source)), pairs.max(1) if len(pairs) else [])
    return radial.fit(source[keep], target[keep], slack)


def _normals(points: np.ndarray, faces: np.ndarray) -> np.ndarray:
    n = np.cross(points[faces[:, 1]] - points[faces[:, 0]], points[faces[:, 2]] - points[faces[:, 0]])
    out = np.stack([np.bincount(faces.ravel(), np.repeat(n[:, c], 3), len(points)) for c in range(3)], 1)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)


def outer(points: np.ndarray, faces: np.ndarray, head: np.ndarray) -> np.ndarray:
    """The faces of the skin's outer sheet, and all of the head's (`head`, per face). His skin has a second sheet a few
    millimetres in, facing the flesh. The two meet at the eyes and nostrils only: without the head they are separate, and the
    inner one, facing inwards, holds less than nothing."""
    _, place = np.unique(np.round(points * 20000).astype(np.int64), axis=0, return_inverse=True)
    rest = np.flatnonzero(~head)
    tri = place.ravel()[faces[rest]]
    n = place.max() + 1
    piece = connected_components(sp.coo_matrix((np.ones(2 * len(tri)), (np.r_[tri[:, 0], tri[:, 1]], np.r_[tri[:, 1], tri[:, 2]])), (n, n)), directed=False)[1][tri[:, 0]]
    inner = np.zeros(len(faces), bool)
    for k in np.unique(piece):
        at = points[faces[rest[piece == k]]]
        at = at - at.reshape(-1, 3).mean(0)
        inner[rest[piece == k]] = np.einsum("ij,ij->i", at[:, 0], np.cross(at[:, 1], at[:, 2])).sum() / 6 < -SHEET
    return faces[~inner]


class Front:
    """The chest and hips of a body as `warp` leaves it, placed by its bones, so the same on both bodies."""

    #: Round the rib cage, angles are lengths at this distance from its middle (metres).
    AT = 0.1

    def __init__(self, sex: str, warp):
        bones = layer(sex, "skeleton")

        def bone(name: str) -> np.ndarray:
            return warp(bones.of(name))

        sternum, ribs = bone("Manubrium|Body of sternum"), bone(".*rib")
        self.top, self.low = sternum[:, 1].max(), sternum[:, 1].min()
        self.middle, self.deep = sternum[:, 0].mean(), (sternum[:, 2].max() + ribs[:, 2].min()) / 2
        self.arms = cKDTree(warp(layer(sex, "skin").of("Skin of (left|right) arm")))
        cage = np.vstack([ribs, sternum, bone(".*costal cartilage")])
        flesh = warp(layer(sex, "muscles").points)
        self.under = self.round(np.vstack([cage, flesh[cKDTree(cage).query(flesh)[0] < 0.02]]))
        hips = np.vstack([bone(f"{s} hip bone") for s in ("Left", "Right")])
        mid = hips[np.abs(hips[:, 0] - np.median(hips[:, 0])) < 0.012]
        self.pubis = mid[mid[:, 2].argmax()]
        skin = layer(sex, "skin")
        self.groin = cKDTree(warp(skin.points[skin.part == skin.ids.index(NEUTRAL)]))

    def round(self, p: np.ndarray) -> np.ndarray:
        """Round the rib cage from straight ahead, up, and out from its middle."""
        dx, dz = p[:, 0] - self.middle, p[:, 2] - self.deep
        return np.c_[np.arctan2(dx, dz) * self.AT, p[:, 1], np.hypot(dx, dz)]

    def back(self, c: np.ndarray) -> np.ndarray:
        angle = c[:, 0] / self.AT
        return np.c_[self.middle + c[:, 2] * np.sin(angle), c[:, 1], self.deep + c[:, 2] * np.cos(angle)]

    def chest(self, p: np.ndarray, turn: float = 1.65) -> np.ndarray:
        tall = self.top - self.low
        return (
            (np.abs(self.round(p)[:, 0]) < turn * self.AT)
            & (p[:, 1] < self.top)
            & (p[:, 1] > self.low - 0.8 * tall)
            & (self.arms.query(p)[0] > 0.012)
            & (np.abs(p[:, 0] - self.middle) < 0.2)
        )

    def hips(self, p: np.ndarray) -> np.ndarray:
        """The front of the hips, and all round the piece that closes an adult's groin, however far down that reaches."""
        front = np.linalg.norm((p - self.pubis - [0, -0.01, -0.01]) / [0.07, 0.1, 0.08], axis=1) < 1
        return front | (self.groin.query(p)[0] < 0.015)

    def cover(self, c: np.ndarray) -> np.ndarray:
        """How far out the ribs and muscles reach at each place: the outermost close by, evened out."""
        tree = cKDTree(self.under[:, :2])
        out = np.array([self.under[i, 2].max() if i else np.nan for i in tree.query_ball_point(c[:, :2], 0.007)])
        known = ~np.isnan(out)
        gap, i = cKDTree(c[known, :2]).query(c[:, :2], k=12)
        w = np.exp(-((gap / 0.012) ** 2)) + 1e-9
        return (w * out[known][i]).sum(1) / w.sum(1)

    def depth(self, skin: np.ndarray) -> float:
        """How far the chest's skin stands over the ribs and muscles, at the most of it (99 in 100): in front, from the foot of
        the breastbone up to where the arms' muscles begin."""
        c = self.round(skin[self.chest(skin, 1.1) & (skin[:, 1] > self.low) & (skin[:, 1] < self.low + 0.7 * (self.top - self.low))])
        return float(np.quantile(c[:, 2] - self.cover(c), 0.99))
