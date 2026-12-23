"""Mesh the six gluteal labels from the VHF CT and carry them into the exported skeleton's pose."""

from __future__ import annotations

import json
from pathlib import Path

import nibabel as nib
import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree

from female import ctbones, export
from female.frames import _apply

# One segmentation class per existing FMA muscle part.
GLUTEALS = {
    "gluteus_maximus_right": "FMA22328",
    "gluteus_maximus_left": "FMA22329",
    "gluteus_medius_right": "FMA22330",
    "gluteus_medius_left": "FMA22331",
    "gluteus_minimus_right": "FMA22332",
    "gluteus_minimus_left": "FMA22333",
}


def pose(
    vertices: np.ndarray, pelvis: cKDTree, femur: cKDTree, pelvis_transform: np.ndarray, femur_transform: np.ndarray
) -> np.ndarray:
    """Blend the two rigid poses by inverse squared distance to their CT bone surfaces."""
    hip_distance_sq = pelvis.query(vertices)[0] ** 2
    thigh_distance_sq = femur.query(vertices)[0] ** 2
    weight = (hip_distance_sq / np.maximum(hip_distance_sq + thigh_distance_sq, 1e-12))[:, None]
    return (1 - weight) * _apply(vertices, pelvis_transform) + weight * _apply(vertices, femur_transform)


def run(derived: Path, skeleton_report: Path, output: Path) -> None:
    from totalsegmentator.map_to_binary import class_map

    report = json.loads(skeleton_report.read_text())
    if not report["passed"] or "transforms" not in report["repose"]:
        raise ValueError("run female export first for a passing skeleton with bone transforms")
    transforms = report["repose"]["transforms"]
    rows = {r.source_key: r for r in export.load_bones()}

    def bone_samples(key: str) -> np.ndarray:
        mesh = trimesh.load(export.source_path(rows[key], derived), process=False)
        return trimesh.sample.sample_surface(mesh, max(1, int(mesh.area)), seed=0)[0]

    image = nib.load(derived / "totalseg-370.nii.gz")
    labels = np.asarray(image.dataobj)
    boxes = ndimage.find_objects(labels)
    ids = {name: i for i, name in class_map["total"].items()}
    entries = {"skeleton.sha256": report["sha256"].encode()}
    for side in ("left", "right"):
        pelvis = cKDTree(np.vstack([bone_samples(k) for k in (f"hip_{side}", "sacrum", "coccyx")]))
        femur_key = f"femur_{side[0].upper()}"
        femur = cKDTree(bone_samples(femur_key))
        pelvis_transform = np.array(transforms[rows[f"hip_{side}"].file_id])
        femur_transform = np.array(transforms[rows[femur_key].file_id])
        for key, part_id in GLUTEALS.items():
            if not key.endswith(side):
                continue
            index = ids[key]
            box = boxes[index - 1] if index <= len(boxes) else None
            if box is None or any(s.start == 0 or s.stop == n for s, n in zip(box, labels.shape)):
                raise ValueError(f"{key}: missing or clipped CT label")
            # Keep background around the label for the Gaussian filter and marching cubes.
            box = tuple(slice(max(0, s.start - 4), min(n, s.stop + 4)) for s, n in zip(box, labels.shape))
            mask = ctbones._largest(labels[box] == index)
            mesh = export.decimate(ctbones.surface(mask, image.slicer.slice_affine(box)), 12000)
            # At the reduced mesh resolution the filter spans the CT slice steps.
            trimesh.smoothing.filter_taubin(mesh, iterations=16)
            mesh.vertices = pose(mesh.vertices, pelvis, femur, pelvis_transform, femur_transform)
            mesh.apply_transform(np.array(report["posed_ras_to_bp3d"]))
            if not np.isfinite(mesh.vertices).all() or mesh.volume <= 0 or (mesh.centroid[0] > 0) != (side == "left"):
                raise ValueError(f"{key}: invalid geometry or side after posing")
            name = key.rsplit("_", 1)[0].replace("_", " ")
            header = {"File ID": key, "Concept ID": part_id, "English name": f"{side.capitalize()} {name}"}
            entries[f"{key}.obj"] = export.mesh_obj(header, mesh)
    output.parent.mkdir(parents=True, exist_ok=True)
    export._zip(output, entries)
