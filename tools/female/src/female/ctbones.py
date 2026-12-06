"""Clean TotalSegmentator bones and turn them into surfaces: ribs, costal cartilage, humeri."""

from __future__ import annotations

import json
import re
from pathlib import Path

import nibabel as nib
import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from skimage import measure

from female.frames import icp

FACE = ndimage.generate_binary_structure(3, 1)
SPECK_VOXELS = 50  # cartilage pieces smaller than this are segmentation noise
# A CT bone's source ID names the TotalSegmentator `total` class it was meshed from (`source_id`).
TOTALSEG_PREFIX = "TotalSegmentator:"
# Bones `run` makes by mirroring another (`mirror_fit`): key -> the class mirrored.
MIRRORED = {"humerus_right": "humerus_left"}
CARTILAGE_KEY = re.compile(r"costal_cartilage_(left|right)_(\d+)")


def source_id(key: str) -> str:
    """The source ID of the CT bone `run` writes as `<key>.ply` (bones.csv `source_key`): `TotalSegmentator:<class>`,
    the TotalSegmentator `total` class it was meshed from. A costal cartilage is a piece of the one
    `costal_cartilages` class (`split_costal_cartilage`), named after its rib: `costal_cartilage_left_3` is
    `TotalSegmentator:costal_cartilages#left_3`. A mirrored bone names the class it mirrors (MIRRORED): the right
    humerus is `TotalSegmentator:humerus_left`."""
    m = CARTILAGE_KEY.fullmatch(key)
    if m:
        return f"{TOTALSEG_PREFIX}costal_cartilages#{m[1]}_{m[2]}"
    return TOTALSEG_PREFIX + MIRRORED.get(key, key)


def _rib_ids(names: dict[int, str]) -> dict[int, str]:
    return {i: n for i, n in names.items() if n.startswith("rib_")}


def clean_ribs(labels: np.ndarray, names: dict[int, str]) -> np.ndarray:
    """Keep each rib label's largest component; give every other piece to the rib it touches most. A piece that
    touches no rib at all is dropped. Every rib ends as one component. Returns a new label volume."""
    ids = _rib_ids(names)
    out = labels.copy()
    for _ in range(len(ids) * 4):
        mains: dict[int, np.ndarray] = {}  # rib id -> main-component mask
        pieces: list[tuple[int, np.ndarray]] = []  # (label, mask) of every other component
        for rid in ids:
            cc, n = ndimage.label(out == rid, structure=FACE)
            if n == 0:
                continue
            sizes = ndimage.sum_labels(np.ones_like(cc), cc, index=np.arange(1, n + 1))
            main = int(np.argmax(sizes)) + 1
            mains[rid] = cc == main
            pieces.extend((rid, cc == k) for k in range(1, n + 1) if k != main)
        if not pieces:
            break
        main_label = np.zeros_like(out)
        for rid, m in mains.items():
            main_label[m] = rid
        moved = False
        for rid, piece in pieces:
            # Only touching a rib's main body counts, so a rib split in two by a wrongly labelled run is
            # sewn back together before its loose half is judged.
            around = main_label[ndimage.binary_dilation(piece, structure=FACE) & ~piece]
            around = around[(around != 0) & (around != rid)]
            if around.size:
                vals, counts = np.unique(around, return_counts=True)
                out[piece] = vals[np.argmax(counts)]
                moved = True
        if not moved:
            # Nothing left touches a rib body: these are floating specks, so they cannot belong to any rib.
            # (Giving them to the nearest centroid would leave that rib in two parts.)
            for _, piece in pieces:
                out[piece] = 0
    return out


def split_costal_cartilage(labels: np.ndarray, names: dict[int, str]) -> dict[int, np.ndarray]:
    """Split the single costal-cartilage class by the nearest rib. Returns {rib label id: mask} for ribs 1-7 of
    both sides. Cartilage nearest ribs 8-12 joins that side's cartilage 7. The side comes from the nearest rib."""
    cart_id = next(i for i, n in names.items() if n == "costal_cartilages")
    cart = np.argwhere(labels == cart_id)
    ids = _rib_ids(names)
    rib_mask = np.isin(labels, list(ids))
    rib_vox = np.argwhere(rib_mask)
    nearest = labels[tuple(rib_vox[cKDTree(rib_vox).query(cart)[1]].T)] if len(cart) else np.empty(0, int)
    by_name = {n: i for i, n in ids.items()}
    out: dict[int, np.ndarray] = {}
    for side in ("left", "right"):
        for k in range(1, 8):
            rid = by_name[f"rib_{side}_{k}"]
            take = np.isin(nearest, [rid] if k < 7 else [by_name[f"rib_{side}_{j}"] for j in range(7, 13)])
            mask = np.zeros(labels.shape, bool)
            mask[tuple(cart[take].T)] = True
            out[rid] = mask
    return out


def surface(mask: np.ndarray, affine: np.ndarray, smooth_iters: int = 10) -> trimesh.Trimesh:
    """Mesh of a binary mask in the affine's world frame (mm): Gaussian blur, marching cubes at 0.5, Taubin."""
    nz = np.argwhere(mask)
    lo = np.maximum(nz.min(0) - 3, 0)
    hi = nz.max(0) + 4
    sub = mask[lo[0] : hi[0], lo[1] : hi[1], lo[2] : hi[2]].astype(np.float32)
    sub = ndimage.gaussian_filter(sub, 0.6)
    verts, faces, _, _ = measure.marching_cubes(np.pad(sub, 1), 0.5)
    verts = nib.affines.apply_affine(affine, verts - 1 + lo)
    mesh = trimesh.Trimesh(verts, faces, process=True)
    trimesh.repair.fix_inversion(mesh)  # outward normals whatever the affine's handedness
    if smooth_iters:
        trimesh.smoothing.filter_taubin(mesh, iterations=smooth_iters)
    return mesh


def _axis(points: np.ndarray) -> np.ndarray:
    ax = np.linalg.svd(points - points.mean(0), full_matrices=False)[2][0]
    return ax if ax[2] >= 0 else -ax


def mirror_fit(left: trimesh.Trimesh, right_partial: trimesh.Trimesh, end_mm: float = 60.0) -> trimesh.Trimesh:
    """Full right bone from the left one: mirror through x = 0, then ICP onto the proximal and distal `end_mm`
    of the (clipped) right bone. The fit RMS (mm, mirrored ends to the right surface) is in `.metadata['rms_mm']`."""
    mirrored = trimesh.Trimesh(left.vertices * [-1, 1, 1], left.faces[:, ::-1], process=False)

    def ends(points: np.ndarray, ax: np.ndarray) -> np.ndarray:
        t = points @ ax
        return (t < t.min() + end_mm) | (t > t.max() - end_mm)

    src = trimesh.sample.sample_surface(mirrored, 20000, seed=0)[0]
    dst = trimesh.sample.sample_surface(right_partial, 20000, seed=0)[0]
    src_ends = src[ends(src, _axis(src))]
    dst_ends = dst[ends(dst, _axis(dst))]
    init = np.eye(4)
    init[:3, 3] = dst_ends.mean(0) - src_ends.mean(0)
    T, _ = icp(src_ends, dst_ends, init)
    # Judge the fit against the whole partial surface: the end windows of the two bones need not line up exactly.
    moved = src_ends @ T[:3, :3].T + T[:3, 3]
    rms = float(np.sqrt((cKDTree(dst).query(moved)[0] ** 2).mean()))
    fitted = mirrored.copy()
    fitted.apply_transform(T)
    fitted.metadata["rms_mm"] = rms
    return fitted


def _largest(mask: np.ndarray) -> np.ndarray:
    cc, n = ndimage.label(mask, structure=FACE)
    if n <= 1:
        return mask
    return cc == int(np.argmax(ndimage.sum_labels(mask, cc, index=np.arange(1, n + 1)))) + 1


def drop_specks(mask: np.ndarray, min_voxels: int = SPECK_VOXELS) -> tuple[np.ndarray, int, int, int]:
    """Remove components smaller than `min_voxels`. Returns (mask, components kept, specks dropped, voxels dropped)."""
    cc, n = ndimage.label(mask, structure=FACE)
    if n == 0:
        return mask, 0, 0, 0
    sizes = ndimage.sum_labels(mask, cc, index=np.arange(1, n + 1))
    keep = sizes >= min_voxels
    out = np.isin(cc, np.flatnonzero(keep) + 1)
    return out, int(keep.sum()), int((~keep).sum()), int(sizes[~keep].sum())


def _components(mask: np.ndarray) -> int:
    return int(ndimage.label(mask, structure=FACE)[1])


def run(seg_path: Path, out_dir: Path) -> dict:
    """Write one PLY per CT bone (RAS mm, named by bones.csv source_key) and ctbones.json."""
    from totalsegmentator.map_to_binary import class_map

    names = class_map["total"]
    img = nib.load(seg_path)
    labels = np.asarray(img.dataobj).astype(np.int16)
    ribs = np.argwhere(np.isin(labels, list(_rib_ids(names))))
    lo, hi = ribs.min(0), ribs.max(0) + 1  # the cleanup only needs the rib cage
    box = tuple(slice(a, b) for a, b in zip(lo, hi))
    labels[box] = clean_ribs(labels[box], names)
    voxel_cc = float(abs(np.linalg.det(img.affine[:3, :3]))) / 1000.0
    out_dir.mkdir(parents=True, exist_ok=True)
    report: dict[str, dict] = {}
    meshes: dict[str, trimesh.Trimesh] = {}

    def add(key: str, mask: np.ndarray) -> None:
        mesh = surface(mask, img.affine)
        meshes[key] = mesh
        report[key] = {
            "volume_cc": round(float(mask.sum()) * voxel_cc, 2),
            "components": _components(mask),
            "triangles": len(mesh.faces),
        }

    for i, n in names.items():
        if n.startswith("rib_"):
            add(n, labels == i)
        elif n.startswith(("clavicula_", "scapula_")) or n == "humerus_left":
            add(n, _largest(labels == i))  # drop stray specks
    for rid, mask in split_costal_cartilage(labels, names).items():
        _, side, k = names[rid].split("_")
        mask, kept, specks, dropped = drop_specks(mask)
        add(f"costal_cartilage_{side}_{k}", mask)
        report[f"costal_cartilage_{side}_{k}"] |= {
            "components_kept": kept,
            "specks_dropped": specks,
            "dropped_volume_cc": round(dropped * voxel_cc, 3),
        }

    right = next(i for i, n in names.items() if n == "humerus_right")
    partial = surface(_largest(labels == right), img.affine)
    fit = mirror_fit(meshes[MIRRORED["humerus_right"]], partial)
    meshes["humerus_right"] = fit
    right_cc = float((labels == right).sum()) * voxel_cc
    report["humerus_right"] = {
        "volume_cc": round(float(fit.volume) / 1000.0, 2),
        "components": 1,
        "triangles": len(fit.faces),
        "segmented_volume_cc": round(right_cc, 2),
        "mirror_fit_rms_mm": round(float(fit.metadata["rms_mm"]), 3),
        "right_left_volume_ratio": round(right_cc / report["humerus_left"]["volume_cc"], 3),
    }
    for key, mesh in meshes.items():
        mesh.export(out_dir / f"{key}.ply")
    (out_dir / "ctbones.json").write_text(json.dumps(report, indent=1))
    return report
