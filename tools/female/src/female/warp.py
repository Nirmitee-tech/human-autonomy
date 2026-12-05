"""Template warping: BodyParts3D male bones bent onto a female CT surface.

A similarity fit (scaled ICP) brings the male template to the female's size and place. Coherent point drift, in
its non-rigid form (Myronenko & Song 2010, "Point set registration: coherent point drift"), then bends it onto the
female surface. The result is a smooth displacement field over space, applied to every vertex of every bone, so the
bones keep their own meshes, names and triangles. Bones that move apart from each other (a jaw) form groups of
their own, each placed and bent by itself. The skull's anatomy lives in `female.skull`.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import scipy.linalg
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.frames import RAS_TO_BP3D, _apply, icp

TOOLS = Path(__file__).resolve().parents[3]
BP3D_DIR = TOOLS / "pipeline" / ".cache" / "bp3d-isa-obj" / "isa_BP3D_4.0_obj_99" / "isa_BP3D_4.0_obj_99"

FIT_SAMPLES = 20000  # surface points per side for a similarity fit
PASSES = 2  # non-rigid fits per group, each from the last one's result
N_MAX = 4000  # points per side in a non-rigid fit
MIN_VIEWS = 4  # of 64 view directions, for a point to count as on the outer surface
OUTER_DENSITY = 2.0  # samples per mm^2 for the outer-surface search
SURFACE_DENSITY = 4.0  # samples per mm^2 standing in for a surface when measuring distances to it
CHUNK = 2048


def _sample(mesh: trimesh.Trimesh, n: int, seed: int = 0) -> np.ndarray:
    return np.asarray(trimesh.sample.sample_surface(mesh, n, seed=seed)[0])


def _dense(mesh: trimesh.Trimesh, per_mm2: float, seed: int = 0) -> np.ndarray:
    return _sample(mesh, int(np.clip(mesh.area * per_mm2, 2000, 4_000_000)), seed)


def _sqdist(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return np.maximum((a**2).sum(1)[:, None] + (b**2).sum(1)[None, :] - 2 * a @ b.T, 0.0)


def _union(meshes: Mapping[str, trimesh.Trimesh], keys: Collection[str]) -> trimesh.Trimesh:
    return trimesh.util.concatenate([meshes[k] for k in keys])


def _describe(T: np.ndarray) -> dict:
    scale = float(np.cbrt(np.linalg.det(T[:3, :3])))
    rotvec = Rotation.from_matrix(T[:3, :3] / scale).as_rotvec()
    angle = float(np.linalg.norm(rotvec))
    return {
        "scale": round(scale, 4),
        "rotation_deg": round(float(np.rad2deg(angle)), 2),
        "rotation_axis": np.round(rotvec / (angle or 1), 3).tolist(),
        "translation_mm": np.round(T[:3, 3], 2).tolist(),
        "transform": T.tolist(),
    }


def _stats(d: np.ndarray) -> dict:
    if not len(d):
        return {"p50": None, "p95": None, "mean": None, "points": 0}
    return {
        "p50": round(float(np.median(d)), 3),
        "p95": round(float(np.percentile(d, 95)), 3),
        "mean": round(float(d.mean()), 3),
        "points": int(len(d)),
    }


# --- loading -------------------------------------------------------------------------------------------------------


def load_bp3d(file_ids: Collection[str], obj_dir: Path = BP3D_DIR) -> dict[str, trimesh.Trimesh]:
    """BodyParts3D OBJ files (mm; +x patient left, -y anterior, +z superior) as meshes in RAS mm, by file ID."""
    to_ras = np.linalg.inv(RAS_TO_BP3D)
    meshes = {}
    for fid in file_ids:
        verts, faces = [], []
        with open(Path(obj_dir) / f"{fid}.obj") as fh:
            for line in fh:
                if line.startswith("v "):
                    verts.append(line.split()[1:4])
                elif line.startswith("f "):
                    corners = line.split()[1:]
                    if len(corners) != 3:
                        raise ValueError(f"{fid}: only triangles are expected, got a {len(corners)}-gon")
                    faces.append([int(c.split("/")[0]) - 1 for c in corners])
        meshes[fid] = trimesh.Trimesh(_apply(np.asarray(verts, float), to_ras), np.asarray(faces), process=False)
    return meshes


# --- similarity ----------------------------------------------------------------------------------------------------


def centred_start(src_pts: np.ndarray, dst_pts: np.ndarray) -> np.ndarray:
    """A similarity's start: `src_pts`'s centroid on `dst_pts`'s, sized by the ratio of their RMS radii."""
    src, dst = np.asarray(src_pts, float), np.asarray(dst_pts, float)
    s = np.sqrt(((dst - dst.mean(0)) ** 2).sum(1).mean() / ((src - src.mean(0)) ** 2).sum(1).mean())
    init = np.diag([s, s, s, 1.0])
    init[:3, 3] = dst.mean(0) - s * src.mean(0)
    return init


def similarity_fit(
    src_pts: np.ndarray,
    dst_pts: np.ndarray,
    init: np.ndarray | None = None,
    iterations: int = 100,
    trim: float = 0.9,
    symmetric: bool = False,
) -> tuple[np.ndarray, float]:
    """Scaled, trimmed ICP (`frames.icp` with `scale`): the 4x4 similarity mapping `src_pts` onto `dst_pts`
    (unpaired), and its scale. Starts from `init`, or from `centred_start`. With `symmetric`, the fit is two-way
    (`frames.icp`): it must cover `dst_pts` too, so it cannot shrink onto a part of them."""
    src, dst = np.asarray(src_pts, float), np.asarray(dst_pts, float)
    init = centred_start(src, dst) if init is None else init
    T, _ = icp(src, dst, init, iterations=iterations, trim=trim, scale=True, symmetric=symmetric)
    return T, float(np.cbrt(np.linalg.det(T[:3, :3])))


# --- non-rigid -----------------------------------------------------------------------------------------------------


@dataclass
class RbfWarp:
    """The displacement field of a CPD fit: x -> x + sum_m exp(-|x - c_m|^2 / (2 beta^2)) w_m (all in mm)."""

    centres: np.ndarray  # (M, 3)
    weights: np.ndarray  # (M, 3)
    beta: float
    sigma_mm: float = 0.0  # CPD's final Gaussian width: the fit's residual scale

    def _kernel(self, p: np.ndarray) -> np.ndarray:
        return np.exp(-_sqdist(p, self.centres) / (2 * self.beta**2))

    def __call__(self, points: np.ndarray) -> np.ndarray:
        p = np.asarray(points, float)
        out = np.empty_like(p)
        for s in range(0, len(p), CHUNK):
            q = p[s : s + CHUNK]
            out[s : s + CHUNK] = q + self._kernel(q) @ self.weights
        return out

    def jacobian_det(self, points: np.ndarray) -> np.ndarray:
        """det(d warp / d x) at each point: below 0 the warp folds, near 0 it crushes, large it balloons."""
        p = np.asarray(points, float)
        wc = (self.weights[:, :, None] * self.centres[:, None, :]).reshape(-1, 9)
        out = np.empty(len(p))
        for s in range(0, len(p), CHUNK):
            q = p[s : s + CHUNK]
            g = self._kernel(q)
            gw, gwc = g @ self.weights, (g @ wc).reshape(-1, 3, 3)
            # J_ab = delta_ab - sum_m g_m w_ma (x_b - c_mb) / beta^2
            J = np.eye(3) - (gw[:, :, None] * q[:, None, :] - gwc) / self.beta**2
            out[s : s + CHUNK] = np.linalg.det(J)
        return out


@dataclass
class Chain:
    """Warps applied one after another, each fitted from where the last one left the points."""

    steps: list[RbfWarp]

    def __call__(self, points: np.ndarray) -> np.ndarray:
        for f in self.steps:
            points = f(points)
        return points

    def jacobian_det(self, points: np.ndarray) -> np.ndarray:
        det = np.ones(len(points))
        for f in self.steps:
            det *= f.jacobian_det(points)
            points = f(points)
        return det


def _subsample(points: np.ndarray, n: int, rng: np.random.Generator) -> np.ndarray:
    points = np.asarray(points, float)
    return points if len(points) <= n else points[rng.choice(len(points), n, replace=False)]


def nonrigid_fit(
    src_pts: np.ndarray,
    dst_pts: np.ndarray,
    beta: float = 40.0,
    lam: float = 3.0,
    iters: int = 80,
    w: float = 0.1,
    n_max: int = N_MAX,
    seed: int = 0,
) -> RbfWarp:
    """Coherent point drift, non-rigid: the smooth warp moving `src_pts` onto `dst_pts` (unpaired, mm).

    The points stay in mm (the pycpd convention, not the paper's normalised units): `beta` is the Gaussian kernel
    width in mm and `lam` the smoothness weight (the paper's lambda, pycpd's alpha); in normalised units the same
    `lam` would barely regularise, and the field folds. `w` is the weight of outliers, spread evenly over the
    target's bounding box. (The paper's even spread, 1/N, assumes normalised points; in mm it would call nearly every
    point an outlier and the fit would stall.) Each side is subsampled to `n_max` points. Stops after `iters` rounds
    or once the Gaussian width settles.
    """
    if not 0 <= w < 1:
        raise ValueError("the outlier weight w must lie in [0, 1)")
    rng = np.random.default_rng(seed)
    Y, X = _subsample(src_pts, n_max, rng), _subsample(dst_pts, n_max, rng)
    M, N, D = len(Y), len(X), 3
    volume = float(np.prod(X.max(0) - X.min(0)))
    G = np.asfortranarray(np.exp(-_sqdist(Y, Y) / (2 * beta**2)))  # symmetric; F order for LAPACK
    W = np.zeros((M, D))
    T = Y
    sigma2 = float(_sqdist(Y, X).sum() / (D * M * N))
    xx = (X**2).sum(1)
    tiny = np.finfo(float).tiny
    diag = np.diag_indices(M)
    for _ in range(iters):
        P = np.exp(-_sqdist(T, X) / (2 * sigma2))
        c = (2 * np.pi * sigma2) ** (D / 2) * w / (1 - w) * M / volume
        P /= np.maximum(P.sum(0) + c, tiny)
        P1, Pt1, PX = P.sum(1), P.sum(0), P @ X
        # M-step, (G + lam sigma2 d(P1)^-1) W = d(P1)^-1 P X - Y: symmetric positive definite, so Cholesky.
        # A source point with no target near it (P1 ~ 0) gets a huge diagonal and no weight of its own.
        p1 = np.maximum(P1, 1e-12)
        A = G.copy(order="F")  # Fortran order: LAPACK factors it in place, without a copy
        A[diag] += lam * sigma2 / p1
        factor = scipy.linalg.cho_factor(A, overwrite_a=True, check_finite=False)
        W = scipy.linalg.cho_solve(factor, PX / p1[:, None] - Y, check_finite=False)
        T = Y + G @ W
        new = float((Pt1 @ xx - 2 * (PX * T).sum() + P1 @ (T**2).sum(1)) / (P1.sum() * D))
        new = max(new, 1e-8)
        settled = abs(new - sigma2) <= 1e-4 * sigma2
        sigma2 = new
        if settled:
            break
    return RbfWarp(Y, W, beta, float(np.sqrt(sigma2)))


# --- outer surface -------------------------------------------------------------------------------------------------


def _directions(n: int) -> np.ndarray:
    """`n` near-uniform unit vectors (Fibonacci sphere)."""
    i = np.arange(n) + 0.5
    polar = np.arccos(1 - 2 * i / n)
    azimuth = np.pi * (1 + 5**0.5) * i
    return np.stack([np.cos(azimuth) * np.sin(polar), np.sin(azimuth) * np.sin(polar), np.cos(polar)], 1)


def outer_points(
    points: np.ndarray, pixel: float = 1.0, tol: float = 1.5, views: int = 64, min_views: int = MIN_VIEWS
) -> np.ndarray:
    """Which of the (dense surface) `points` lie on the outer surface.

    From each of `views` directions the points are dropped into an orthographic depth buffer of `pixel`-mm
    columns. A direction sees a point that lies within `tol` mm of the nearest surface over its own and the 8
    neighbouring columns (the neighbours stop a column that happens to hold no sample of the front surface from
    showing what lies behind it). A point is outer when at least `min_views` directions see it, so a surface glimpsed
    only through a narrow opening, such as the inside of the vault through the foramen magnum, is not.
    """
    count = np.zeros(len(points), np.int32)
    for d in _directions(views):
        u = np.cross(d, [1.0, 0, 0] if abs(d[0]) < 0.9 else [0, 1.0, 0])
        u /= np.linalg.norm(u)
        v = np.cross(d, u)
        a = np.floor((points @ u) / pixel).astype(np.int64)
        b = np.floor((points @ v) / pixel).astype(np.int64)
        a -= a.min()
        b -= b.min()
        depth = points @ d
        top = np.full((a.max() + 1, b.max() + 1), -np.inf)
        np.maximum.at(top, (a, b), depth)
        top = ndimage.maximum_filter(top, size=3, mode="constant", cval=-np.inf)
        count += depth >= top[a, b] - tol
    return count >= min_views


# --- the group warp ------------------------------------------------------------------------------------------------


def warp_group(
    meshes: Mapping[str, trimesh.Trimesh],
    target: trimesh.Trimesh,
    fit: Collection[str] | None = None,
    groups: Mapping[str, Collection[str]] | None = None,
    placed: Mapping[str, np.ndarray] | None = None,
    beta: float = 40.0,
    lam: float = 3.0,
    iters: int = 80,
    passes: int = PASSES,
    n_max: int = N_MAX,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Warp template bones onto one target surface (all in the same frame, mm), group by group.

    `fit` names the bones the target holds (default: all); the others, with nothing to match, are carried along.
    `groups` splits the bones into parts that each get their own warp (default: one group, `all`). Each group is
    first put in place by its `placed` 4x4; the default, for one group, is a similarity fit of the fit bones onto
    the target. The target's outer surface is then shared out between the groups (by the nearest placed fit bone),
    and each group's outer fit-bone surface is bent onto its share: the non-rigid fit (CPD), `passes` times, each
    from the last one's result. Every vertex of a group's bones takes that group's warp.

    Only outer surfaces (`outer_points`) drive the fit: a CT shows the outside sharply, while its inner detail
    (sinuses, thin plates) is partial-volume blur that a template's inner bones should not be pulled onto.

    Returns the warped meshes (same keys, faces and vertex order as the input) and a report: each group's placing,
    the non-rigid fits, the Jacobian determinant range over every template vertex, the largest non-rigid shift and
    the triangle count per bone.
    """
    fit = list(meshes) if fit is None else list(fit)
    groups = {"all": list(meshes)} if groups is None else {g: list(keys) for g, keys in groups.items()}
    group_of = {k: g for g, keys in groups.items() for k in keys}
    if sorted(group_of) != sorted(meshes) or sum(map(len, groups.values())) != len(meshes):
        raise ValueError("every mesh must be in exactly one group")
    unknown = [k for k in fit if k not in meshes]
    if unknown:
        raise KeyError(f"not among the meshes: {unknown}")
    fit_of = {g: [k for k in keys if k in fit] for g, keys in groups.items()}
    if not all(fit_of.values()):
        raise ValueError("every group needs a bone to fit")
    if placed is None:
        if len(groups) != 1:
            raise ValueError("with several groups, say where each is placed")
        S, _ = similarity_fit(_sample(_union(meshes, fit), FIT_SAMPLES), _sample(target, FIT_SAMPLES, seed=1))
        placed = {g: S for g in groups}

    posed = {k: _apply(m.vertices, placed[group_of[k]]) for k, m in meshes.items()}
    posed_mesh = {k: trimesh.Trimesh(v, meshes[k].faces, process=False) for k, v in posed.items()}
    src = {g: _dense(_union(posed_mesh, keys), OUTER_DENSITY, seed=4) for g, keys in fit_of.items()}
    label = np.concatenate([[g] * len(p) for g, p in src.items()])
    every = np.vstack(list(src.values()))
    seen = outer_points(every)
    every, label = every[seen], label[seen]
    tgt_dense = _dense(target, OUTER_DENSITY, seed=2)
    tgt_outer = tgt_dense[outer_points(tgt_dense)]
    tgt_label = label[cKDTree(every).query(tgt_outer)[1]]
    warps: dict[str, Chain] = {}
    for g in groups:
        moving, share = every[label == g], tgt_outer[tgt_label == g]
        steps = []
        for _ in range(passes):
            steps.append(nonrigid_fit(moving, share, beta=beta, lam=lam, iters=iters, n_max=n_max))
            moving = steps[-1](moving)
        warps[g] = Chain(steps)
    warped = {k: warps[group_of[k]](v) for k, v in posed.items()}
    jac = np.concatenate([warps[group_of[k]].jacobian_det(v) for k, v in posed.items()])
    out = {k: trimesh.Trimesh(v, meshes[k].faces.copy(), process=False) for k, v in warped.items()}
    report = {
        "placed": {g: _describe(np.asarray(T)) for g, T in placed.items()},
        "nonrigid": {
            "beta_mm": beta,
            "lambda": lam,
            "passes": passes,
            "points": n_max,
            "sigma_mm": {g: [round(f.sigma_mm, 3) for f in w.steps] for g, w in warps.items()},
        },
        "fit_keys": fit,
        "jacobian": {"min": round(float(jac.min()), 3), "max": round(float(jac.max()), 3)},
        "nonrigid_max_mm": {k: round(float(np.linalg.norm(warped[k] - posed[k], axis=1).max()), 2) for k in meshes},
        "triangles": {k: len(m.faces) for k, m in meshes.items()},
    }
    return out, report


# --- measuring -----------------------------------------------------------------------------------------------------


def target_distances(
    target: trimesh.Trimesh, meshes: Mapping[str, trimesh.Trimesh]
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Dense points on the target, which of them are outer, and each one's distance (mm) to the nearest mesh."""
    pts = _dense(target, OUTER_DENSITY, seed=2)
    near = cKDTree(_dense(_union(meshes, list(meshes)), SURFACE_DENSITY, seed=3))
    return pts, outer_points(pts), near.query(pts)[0]


def bone_distances(
    meshes: Mapping[str, trimesh.Trimesh], keys: Collection[str], target: trimesh.Trimesh
) -> dict[str, dict]:
    """Per bone: the distances (mm) from its outer surface (outer among `keys` together) to the target."""
    pts = [_dense(meshes[k], OUTER_DENSITY, seed=5) for k in keys]
    label = np.concatenate([[k] * len(p) for k, p in zip(keys, pts)])
    every = np.vstack(pts)
    seen = outer_points(every)
    d = cKDTree(_dense(target, SURFACE_DENSITY, seed=6)).query(every[seen])[0]
    return {k: _stats(d[label[seen] == k]) for k in keys}
