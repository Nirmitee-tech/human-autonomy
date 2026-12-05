"""Rigid registration helpers and the CT-to-BodyParts3D frame change."""

from __future__ import annotations

import numpy as np
from scipy.spatial import cKDTree

# RAS mm (x=R, y=A, z=S) -> BodyParts3D mm: (x, y, z) = (-R, -A, S)
RAS_TO_BP3D = np.diag([-1.0, -1.0, 1.0, 1.0])


def _apply(points: np.ndarray, T: np.ndarray) -> np.ndarray:
    return points @ T[:3, :3].T + T[:3, 3]


def kabsch(a: np.ndarray, b: np.ndarray, scale: bool = False) -> np.ndarray:
    """4x4 rigid transform that best maps points `a` onto the paired points `b` (least squares). With `scale`, the
    best similarity instead: rotation, uniform scale and translation (Umeyama 1991)."""
    ca, cb = a.mean(0), b.mean(0)
    A = a - ca
    U, S, Vt = np.linalg.svd(A.T @ (b - cb))
    d = np.ones(3)
    if np.linalg.det(U @ Vt) < 0:  # a reflection: flip the weakest axis
        d[-1] = -1
    R = (U * d @ Vt).T
    s = float((S * d).sum() / (A**2).sum()) if scale else 1.0
    T = np.eye(4)
    T[:3, :3] = s * R
    T[:3, 3] = cb - s * R @ ca
    return T


def icp(
    src: np.ndarray,
    dst: np.ndarray,
    init: np.ndarray,
    iterations: int = 60,
    trim: float = 0.9,
    scale: bool = False,
    symmetric: bool = False,
) -> tuple[np.ndarray, float]:
    """Trimmed point-to-point ICP, rigid (or a similarity, with `scale`). Returns the 4x4 mapping src onto dst and
    the RMS (mm) over all src points.

    Each round pairs every moved src point with its nearest dst point and refits on the closest `trim` fraction.
    With `symmetric`, each round also pairs every dst point with its nearest moved src point (trimmed the same way):
    the fit must then cover dst as well as lie on it, so a scaled fit cannot shrink onto a part of dst.
    """
    tree = cKDTree(dst)
    T = init.copy()
    for _ in range(iterations):
        moved = _apply(src, T)
        d, idx = tree.query(moved)
        keep = d <= np.quantile(d, trim)
        a, b = moved[keep], dst[idx[keep]]
        if symmetric:
            d, idx = cKDTree(moved).query(dst)
            keep = d <= np.quantile(d, trim)
            a, b = np.vstack([a, moved[idx[keep]]]), np.vstack([b, dst[keep]])
        step = kabsch(a, b, scale)
        T = step @ T
        if np.linalg.norm(step[:3, 3]) < 1e-3 and np.allclose(step[:3, :3], np.eye(3), atol=1e-6):
            break
    d = tree.query(_apply(src, T))[0]
    return T, float(np.sqrt(np.mean(d**2)))
