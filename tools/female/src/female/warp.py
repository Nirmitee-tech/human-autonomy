"""BodyParts3D male bones warped onto a female CT surface: the skull and its teeth.

A similarity fit (scaled ICP) brings the male template to the female's size and place. Coherent point drift, in
its non-rigid form (Myronenko & Song 2010, "Point set registration: coherent point drift"), then bends it onto the
female surface. The result is a smooth displacement field over space, applied to every vertex of every bone, so the
bones keep their own meshes, names and triangles.

The jaw is a hinge, not a bend: the female's mouth hangs open in the CT while the template's is shut. The jaw
(mandible and lower teeth) is therefore fitted and warped as a group of its own, and shut afterwards by turning it
about its condyles until the teeth meet (`close_jaw`).
"""

from __future__ import annotations

import csv
import json
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from pathlib import Path

import nibabel as nib
import numpy as np
import scipy.linalg
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female.frames import RAS_TO_BP3D

TOOLS = Path(__file__).resolve().parents[3]
BONES_CSV = TOOLS / "female" / "bones.csv"
MALE_CSV = TOOLS / "pipeline" / "curation" / "skeleton-parts.csv"
BP3D_DIR = TOOLS / "pipeline" / ".cache" / "bp3d-isa-obj" / "isa_BP3D_4.0_obj_99" / "isa_BP3D_4.0_obj_99"

SKULL_REGIONS = ("Skull", "Teeth", "Neck")  # male regions of the head's template bones (Neck: the hyoid)
MANDIBLE = "FMA52748"

GATE_MM = 2.5  # p95, female outer skull surface to the warped bones
JACOBIAN_RANGE = (0.5, 2.0)  # the warp may neither fold nor balloon a bone

FIT_SAMPLES = 20000  # surface points per side for the similarity fits
PASSES = 2  # non-rigid fits per group, each from the last one's result
JAW_STARTS = range(-40, 11, 10)  # hinge angles (degrees, negative opens) tried as starts for the jaw fit
JAW_ROUNDS = 4
JAW_REACH_MM = 12.0  # target points farther than this from the jaw are not the jaw's
OPEN_DEG, MAX_CLOSE_DEG, BITE_MM = 15, 40, 0.5  # shutting the jaw: search range (degrees) and tooth contact (mm)
MIN_VIEWS = 4  # of 64 view directions, for a point to count as on the outer surface
OUTER_DENSITY = 2.0  # samples per mm^2 for the outer-surface search
SURFACE_DENSITY = 4.0  # samples per mm^2 standing in for a surface when measuring distances to it
CHUNK = 2048


class WarpError(RuntimeError):
    """The warped bones miss the female surface by more than the gate, or the warp folds or balloons."""


def _apply(points: np.ndarray, T: np.ndarray) -> np.ndarray:
    return points @ T[:3, :3].T + T[:3, 3]


def _sample(mesh: trimesh.Trimesh, n: int, seed: int = 0) -> np.ndarray:
    return np.asarray(trimesh.sample.sample_surface(mesh, n, seed=seed)[0])


def _dense(mesh: trimesh.Trimesh, per_mm2: float, seed: int = 0) -> np.ndarray:
    return _sample(mesh, int(np.clip(mesh.area * per_mm2, 2000, 4_000_000)), seed)


def _sqdist(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return np.maximum((a**2).sum(1)[:, None] + (b**2).sum(1)[None, :] - 2 * a @ b.T, 0.0)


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


def skull_parts(bones_csv: Path = BONES_CSV, male_csv: Path = MALE_CSV) -> dict[str, dict]:
    """The head's template rows of bones.csv: {source_key: {ids, part_id, name, region}}.

    These are the male parts in the Skull and Teeth regions and the hyoid (Neck). `ids` are the BodyParts3D file
    IDs the key lists (whitespace separated, as in the male catalog's male_mesh_ids).
    """
    with open(male_csv, newline="") as fh:
        male = {r["id"]: r for r in csv.DictReader(fh)}
    parts = {}
    with open(bones_csv, newline="") as fh:
        for row in csv.DictReader(fh):
            if row["source"] != "template":
                continue
            m = male[row["part_id"]]
            if m["region"] not in SKULL_REGIONS:
                continue
            ids = row["source_key"].split()
            if ids != m["male_mesh_ids"].split():
                raise ValueError(f"{row['file_id']}: source_key {row['source_key']!r} is not the male mesh list")
            parts[row["source_key"]] = {"ids": ids, "part_id": row["part_id"], "name": m["name"], "region": m["region"]}
    return parts


def jaw_keys(parts: Mapping[str, dict]) -> list[str]:
    """The mandible and the lower teeth: the bones that hinge open with the jaw."""
    return [
        k
        for k, p in parts.items()
        if p["part_id"] == MANDIBLE or (p["region"] == "Teeth" and " lower " in f" {p['name'].lower()} ")
    ]


# --- similarity ----------------------------------------------------------------------------------------------------


def _umeyama(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """4x4 similarity (rotation, uniform scale, translation) best mapping points `a` onto paired points `b`."""
    ca, cb = a.mean(0), b.mean(0)
    A, B = a - ca, b - cb
    U, S, Vt = np.linalg.svd(A.T @ B)
    D = np.eye(3)
    if np.linalg.det(U @ Vt) < 0:
        D[2, 2] = -1
    R = (U @ D @ Vt).T
    s = float(np.trace(np.diag(S) @ D) / (A**2).sum())
    T = np.eye(4)
    T[:3, :3] = s * R
    T[:3, 3] = cb - s * R @ ca
    return T


def similarity_fit(
    src_pts: np.ndarray, dst_pts: np.ndarray, init: np.ndarray | None = None, iterations: int = 100, trim: float = 0.9
) -> tuple[np.ndarray, float]:
    """Scaled, trimmed ICP: the 4x4 similarity mapping `src_pts` onto `dst_pts` (unpaired), and its scale.

    Starts from `init`, or from the centroids and the ratio of RMS radii. Each round pairs every moved src point
    with its nearest dst point and refits (Umeyama) on the closest `trim` fraction.
    """
    src, dst = np.asarray(src_pts, float), np.asarray(dst_pts, float)
    if init is None:
        s = np.sqrt(((dst - dst.mean(0)) ** 2).sum(1).mean() / ((src - src.mean(0)) ** 2).sum(1).mean())
        init = np.diag([s, s, s, 1.0])
        init[:3, 3] = dst.mean(0) - s * src.mean(0)
    tree = cKDTree(dst)
    T = init.copy()
    for _ in range(iterations):
        moved = _apply(src, T)
        d, idx = tree.query(moved)
        keep = d <= np.quantile(d, trim)
        step = _umeyama(moved[keep], dst[idx[keep]])
        T = step @ T
        if np.abs(step[:3, :3] - np.eye(3)).max() < 1e-7 and np.linalg.norm(step[:3, 3]) < 1e-4:
            break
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
    n_max: int = 4000,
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


def _union(meshes: Mapping[str, trimesh.Trimesh], keys: Collection[str]) -> trimesh.Trimesh:
    return trimesh.util.concatenate([meshes[k] for k in keys])


def _hinge(axis: np.ndarray, pivot: np.ndarray, deg: float) -> np.ndarray:
    T = np.eye(4)
    T[:3, :3] = Rotation.from_rotvec(np.deg2rad(deg) * axis).as_matrix()
    T[:3, 3] = pivot - T[:3, :3] @ pivot
    return T


def _condyles(points: np.ndarray, axes: np.ndarray) -> np.ndarray:
    """The top back of the jaw on each side (a mandible's condyles), as 2x3. `axes` holds the head's lateral,
    anterior and superior directions as columns."""
    side, front, up = axes.T
    h = points @ up
    top = points[h >= h.max() - 15]
    mid = points.mean(0)
    out = []
    for half in (top[(top - mid) @ side > 0], top[(top - mid) @ side <= 0]):
        a = half @ front
        out.append(half[a <= np.percentile(a, 40)].mean(0))
    return np.array(out)


def _hinge_axis(points: np.ndarray, axes: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    cond = _condyles(points, axes)
    axis = cond[0] - cond[1]
    return axis / np.linalg.norm(axis), cond.mean(0)


def _fit_jaw(
    jaw_pts: np.ndarray, cranium_pts: np.ndarray, tgt: np.ndarray, axes: np.ndarray
) -> tuple[np.ndarray, float, int]:
    """The jaw's own similarity fit, made after the cranium's.

    A target point is the jaw's when it is nearer the jaw than the cranium and within JAW_REACH_MM of the jaw; the
    fit and that split are redone for JAW_ROUNDS rounds. The jaw can hang open by tens of degrees, too far for
    that to find from the closed pose, so each hinge angle in JAW_STARTS (about the axis through the condyles) is
    a start. Returns the fit that ends closest to the target (trimmed RMS, mm) and its start angle.
    """
    axis, pivot = _hinge_axis(jaw_pts, axes)
    to_cranium = cKDTree(cranium_pts).query(tgt)[0]
    whole = cKDTree(tgt)
    best: tuple[np.ndarray, float, int] | None = None
    for deg in JAW_STARTS:
        T = _hinge(axis, pivot, deg)
        for _ in range(JAW_ROUNDS):
            moved = _apply(jaw_pts, T)
            to_jaw = cKDTree(moved).query(tgt)[0]
            mine = tgt[(to_jaw < to_cranium) & (to_jaw < JAW_REACH_MM)]
            if len(mine) < 50:
                break
            step, _ = similarity_fit(moved, mine, init=np.eye(4))
            T = step @ T
        d = np.sort(whole.query(_apply(jaw_pts, T))[0])[: int(0.9 * len(jaw_pts))]
        rms = float(np.sqrt((d**2).mean()))
        if best is None or rms < best[1]:
            best = (T, rms, deg)
    assert best is not None
    return best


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
    return {"mean": round(float(d.mean()), 3), "p95": round(float(np.percentile(d, 95)), 3), "points": int(len(d))}


def warp_group(
    meshes: Mapping[str, trimesh.Trimesh],
    target: trimesh.Trimesh,
    fit: Collection[str] | None = None,
    jaw: Collection[str] = (),
    beta: float = 40.0,
    lam: float = 3.0,
    iters: int = 80,
    passes: int = PASSES,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Warp a group of template bones onto one target surface (all in the same frame, mm).

    1. Similarity-fit the `fit` bones (default: all) to the target. Bones outside `fit`, with nothing in the target
       to match, are carried along.
    2. With a `jaw` group: refit that similarity on the fit bones outside the jaw (the cranium), then give the jaw
       its own similarity fit (`_fit_jaw`). One smooth field cannot open a mouth, so from here on the cranium and
       the jaw are two groups, each with its own warp.
    3. Split the target's outer surface between the groups (nearest posed fit bone), and fit each group's outer
       fit-bone surface onto its share: the non-rigid fit (CPD), `passes` times, each from the last one's result.
    4. Apply each group's warp to every vertex of its bones, and measure.

    Only outer surfaces (`outer_points`) drive the fit and the gate. The CT shows the outside sharply, while its inner
    detail (sinuses, thin plates) is partial-volume blur that the template's inner bones should not be pulled onto.

    Returns the warped meshes in the target's pose (same keys, faces and vertex order as the input) and a report:
    the fits, distances, the Jacobian determinant range over every template vertex, the gate and triangle counts.
    """
    fit = list(meshes) if fit is None else list(fit)
    jaw = list(jaw)
    unknown = [k for k in [*fit, *jaw] if k not in meshes]
    if unknown:
        raise KeyError(f"not among the meshes: {unknown}")
    rest = [k for k in fit if k not in jaw]
    if not rest:
        raise ValueError("the fit needs bones outside the jaw")

    tgt = _sample(target, FIT_SAMPLES, seed=1)
    S, scale = similarity_fit(_sample(_union(meshes, fit), FIT_SAMPLES), tgt)
    if jaw:
        S, scale = similarity_fit(_sample(_union(meshes, rest), FIT_SAMPLES), tgt, init=S)
    report: dict = {"similarity": _describe(S), "jaw": None}
    J = np.eye(4)
    groups = {"all": list(meshes)}
    fit_of = {"all": fit}
    if jaw:
        jaw_fit = [k for k in jaw if k in fit] or jaw
        J, rms, start = _fit_jaw(
            _apply(_sample(_union(meshes, jaw_fit), FIT_SAMPLES // 4), S),
            _apply(_sample(_union(meshes, rest), FIT_SAMPLES), S),
            tgt,
            S[:3, :3] / scale,
        )
        report["jaw"] = {"keys": jaw, **_describe(J), "rms_mm": round(rms, 3), "start_deg": start}
        groups = {"cranium": [k for k in meshes if k not in jaw], "jaw": jaw}
        fit_of = {"cranium": rest, "jaw": jaw_fit}
    group_of = {k: g for g, keys in groups.items() for k in keys}
    posed = {k: _apply(m.vertices, J @ S if k in jaw else S) for k, m in meshes.items()}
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
            steps.append(nonrigid_fit(moving, share, beta=beta, lam=lam, iters=iters))
            moving = steps[-1](moving)
        warps[g] = Chain(steps)
    warped = {k: warps[group_of[k]](v) for k, v in posed.items()}
    jac = np.concatenate([warps[group_of[k]].jacobian_det(v) for k, v in posed.items()])
    out = {k: trimesh.Trimesh(v, meshes[k].faces.copy(), process=False) for k, v in warped.items()}

    to_warped = cKDTree(_dense(_union(out, list(out)), SURFACE_DENSITY, seed=3)).query(tgt_outer)[0]
    fit_dense = _dense(_union(out, fit), OUTER_DENSITY, seed=5)
    to_target = cKDTree(_dense(target, SURFACE_DENSITY, seed=6)).query(fit_dense[outer_points(fit_dense)])[0]
    lo, hi = JACOBIAN_RANGE
    p95 = float(np.percentile(to_warped, 95))
    report["nonrigid"] = {
        "beta_mm": beta,
        "lambda": lam,
        "passes": passes,
        "sigma_mm": {g: [round(f.sigma_mm, 3) for f in w.steps] for g, w in warps.items()},
    }
    report["fit_keys"] = fit
    report["distance_mm"] = {
        "target_outer_to_warped": _stats(to_warped),
        "warped_outer_to_target": _stats(to_target),
        "target_outer_to_warped_by_group": {g: _stats(to_warped[tgt_label == g]) for g in groups},
    }
    report["jacobian"] = {"min": round(float(jac.min()), 3), "max": round(float(jac.max()), 3)}
    report["gate"] = {
        "measure": "p95 of target_outer_to_warped",
        "p95_mm": round(p95, 3),
        "limit_mm": GATE_MM,
        "jacobian_range": [lo, hi],
        "passed": bool(p95 <= GATE_MM and lo <= jac.min() and jac.max() <= hi),
    }
    report["nonrigid_max_mm"] = {k: round(float(np.linalg.norm(warped[k] - posed[k], axis=1).max()), 2) for k in meshes}
    report["triangles"] = {k: len(m.faces) for k, m in meshes.items()}
    return out, report


def close_jaw(
    meshes: Mapping[str, trimesh.Trimesh], jaw: Collection[str], lower: Collection[str], upper: Collection[str]
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Shut the mouth: turn the `jaw` bones about the axis through its condyles (the top back of the jaw bones
    other than the `lower` teeth; RAS axes) until the `lower` teeth first come within BITE_MM of the `upper` ones.

    The turn starts OPEN_DEG wider than the jaw is found, so teeth that already overlap are parted rather than
    pushed through. Returns the meshes (only the jaw's moved) and the turn: angle (degrees, positive closes),
    pivot, axis and 4x4.
    """
    hinge_keys = [k for k in jaw if k not in lower]
    axis, pivot = _hinge_axis(_sample(_union(meshes, hinge_keys), FIT_SAMPLES), np.eye(3))
    low = _sample(_union(meshes, lower), FIT_SAMPLES)
    top = _sample(_union(meshes, upper), FIT_SAMPLES)
    teeth = cKDTree(top)
    if np.linalg.norm(_apply(low, _hinge(axis, pivot, 1.0)).mean(0) - top.mean(0)) > np.linalg.norm(
        low.mean(0) - top.mean(0)
    ):
        axis = -axis  # positive turns now close

    def gap(deg: float) -> float:
        return float(teeth.query(_apply(low, _hinge(axis, pivot, deg)))[0].min())

    if gap(-OPEN_DEG) <= BITE_MM:
        raise WarpError(f"the lower teeth touch the upper ones even {OPEN_DEG} degrees wider open")
    coarse = np.arange(-OPEN_DEG, MAX_CLOSE_DEG + 1)
    hit = next((a for a in coarse if gap(a) <= BITE_MM), None)
    if hit is None:
        raise WarpError(f"the lower teeth never reach the upper ones within {MAX_CLOSE_DEG} degrees")
    deg = next(a for a in np.arange(hit - 1, hit + 0.01, 0.05) if gap(a) <= BITE_MM)
    T = _hinge(axis, pivot, deg)
    out = {
        k: trimesh.Trimesh(_apply(m.vertices, T), m.faces, process=False) if k in jaw else m for k, m in meshes.items()
    }
    turn = {
        "closing_deg": round(float(deg), 2),
        "pivot_mm": np.round(pivot, 2).tolist(),
        "axis": np.round(axis, 4).tolist(),
        "transform": T.tolist(),
    }
    return out, turn


# --- the skull -----------------------------------------------------------------------------------------------------


def run(seg_path: Path, bp3d_dir: Path, out_dir: Path, ct_path: Path | None = None) -> dict:
    """Warp the male head bones onto the female CT's TotalSegmentator `skull` label and shut the jaw.

    Writes skull.json and front and side QC pictures (`skull-front.png`, `skull-side.png`) to `out_dir`, and, if the
    gate passes, one `<source_key>.ply` per bone (RAS mm, mouth shut). Raises WarpError if it fails.
    """
    from totalsegmentator.map_to_binary import class_map

    from female import qc
    from female.ctbones import surface

    parts = skull_parts()
    files = load_bp3d(sorted({i for p in parts.values() for i in p["ids"]}), bp3d_dir)
    meshes = {k: trimesh.util.concatenate([files[i] for i in p["ids"]]) for k, p in parts.items()}
    img = nib.load(seg_path)
    labels = np.asarray(img.dataobj)
    skull = labels == next(i for i, n in class_map["total"].items() if n == "skull")
    target = surface(skull, img.affine)
    fit = [k for k, p in parts.items() if p["region"] == "Skull"]  # the 22 bones the label covers
    jaw = jaw_keys(parts)
    found, report = warp_group(meshes, target, fit=fit, jaw=jaw)
    teeth = [k for k, p in parts.items() if p["region"] == "Teeth"]
    out, report["bite"] = close_jaw(found, jaw, [k for k in teeth if k in jaw], [k for k in teeth if k not in jaw])

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "skull.json").write_text(json.dumps(report, indent=1))
    if ct_path is not None:
        ct = nib.load(ct_path)
        background, affine = ct.dataobj, ct.affine
    else:
        background, affine = skull.astype(np.int16) * 1500, img.affine
    colours = {k: qc.colour(p["region"], k in jaw, p["part_id"] == MANDIBLE) for k, p in parts.items()}
    for view in ("front", "side"):
        qc.compare(
            background,
            affine,
            view,
            target.bounds,
            [(found[k], colours[k]) for k in found],
            [(out[k], colours[k]) for k in out],
            out_dir / f"skull-{view}.png",
        )

    gate, sim, jw = report["gate"], report["similarity"], report["jaw"]
    print(f"similarity: scale {sim['scale']}, rotation {sim['rotation_deg']} deg")
    print(f"jaw: scale {jw['scale']}, rotation {jw['rotation_deg']} deg; shut by {report['bite']['closing_deg']} deg")
    print(
        f"outer surface p95 {gate['p95_mm']} mm (gate {gate['limit_mm']}); "
        f"Jacobian {report['jacobian']['min']}..{report['jacobian']['max']} (gate {gate['jacobian_range']})"
    )
    if not gate["passed"]:
        raise WarpError(f"skull warp fails its gate: {gate}")
    for key, mesh in out.items():
        mesh.export(out_dir / f"{key}.ply")
    print(f"{len(out)} bones -> {out_dir}")
    return report
