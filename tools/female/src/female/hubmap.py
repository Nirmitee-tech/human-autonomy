"""HuBMAP's united female bones, placed in the CT frame.

HuBMAP's frame is metres with +x patient left, +y superior, +z anterior. The CT frame is RAS mm. Each region of
the skeleton is fitted to the CT on its own (the CT is a fresh body, HuBMAP a frozen cryosection, so posture
differs between regions), and every bone takes its region's fit.
"""

from __future__ import annotations

import csv
import json
import re
from pathlib import Path

import nibabel as nib
import numpy as np
import trimesh
from scipy.spatial.transform import Rotation

from female.ctbones import surface
from female.frames import icp

# HuBMAP (x=L, y=S, z=A, metres) -> RAS mm
HUBMAP_TO_RAS = np.array(
    [
        [-1000.0, 0, 0, 0],
        [0, 0, 1000.0, 0],
        [0, 1000.0, 0, 0],
        [0, 0, 0, 1],
    ]
)

# Bone surfaces we take. The hip bone is HuBMAP's "ilium" compact bone (it spans ilium, ischium and pubis);
# spongy bone and nuclei pulposi are inner surfaces. The femur's condyle patches are not bones of their own: they are
# merged into the femur (CONDYLE_PATCH).
KEEP = re.compile(
    r"^VH_F_("
    r"(cervical|thoracic|lumbar)_vertebra_\d+"
    r"|sacrum|coccyx|sternum|manubrium"
    r"|ilium_compact_bone_[LR]"
    r"|(femur|tibia|fibula|patella)_[LR]"
    r"|intervertebral_disk_of_.+"
    r")$"
)

# HuBMAP's femur is open where its condyles' articular surfaces are: they are patches of their own (each condyle's
# front, back and distal face), merged into the femur. It is also open at its two epicondyles (where the collateral
# ligaments attach): those holes are flat, and are capped.
CONDYLE_PATCH = re.compile(
    r"^VH_F_(lateral_condyle_of_femur_(sup|inf|frontal)_(?P<lat>[LR])"
    r"|medial_condyle_of_(?P<med>left|right)_femur_(sup|inf)"
    r"|distal_most_point_of_medial_condyle_(?P<dist>[LR]))$"
)
FLAT_HOLE = 0.2  # a hole is flat if its rim's thinnest extent is under this share of its widest
# The GLB nodes CONDYLE_PATCH matches in united female v1.10, per femur: merged into it, so its source node IDs
# (`node_names`) list them after the femur's own node.
FEMUR_PATCHES = {
    f"femur_{s}": (
        f"VH_F_distal_most_point_of_medial_condyle_{s}",
        f"VH_F_lateral_condyle_of_femur_frontal_{s}",
        f"VH_F_lateral_condyle_of_femur_inf_{s}",
        f"VH_F_lateral_condyle_of_femur_sup_{s}",
        f"VH_F_medial_condyle_of_{side}_femur_inf",
        f"VH_F_medial_condyle_of_{side}_femur_sup",
    )
    for s, side in (("L", "left"), ("R", "right"))
}


def node_names(key: str) -> list[str]:
    """The united GLB's nodes a bone (bones.csv `source_key`, the node name without `VH_F_`) is made of: its own node,
    then, for a femur, its condyle patches (FEMUR_PATCHES)."""
    return [f"VH_F_{key}", *FEMUR_PATCHES.get(key, ())]

_DISCS = {
    "cervical": ["intervertebral_disk_of_axis"]
    + [f"intervertebral_disk_of_{n}_cervical_vertebra" for n in ("third", "fourth", "fifth", "sixth", "seventh")],
    "thoracic": [
        f"intervertebral_disk_of_{n}_thoracic_vertebra"
        for n in (
            "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth".split()
        )
    ],
    "lumbar": [
        f"intervertebral_disk_of_{n}_lumbar_vertebra" for n in "first second third fourth fifth sixth".split()
    ],
}


def _leg(side: str) -> list[str]:
    # placed on the femur's fit here; female.legs refits each leg bone on the stitched CT (series 370 and 371)
    return [f"tibia_{side}", f"fibula_{side}", f"patella_{side}"]


# "hubmap": the bones the fit is made on; "ct": the TotalSegmentator labels whose union they are fitted to
# (TotalSegmentator's lumbar labels are unreliable, so never per-vertebra); "gate": the largest own-fit RMS (mm)
# accepted; "also": bones that are not fitted but take this region's fit. The first region anchors the others'
# height window.
REGIONS = {
    "pelvis+lumbar": {
        "hubmap": ["sacrum", "coccyx", "ilium_compact_bone_L", "ilium_compact_bone_R"]
        + [f"lumbar_vertebra_{i}" for i in range(1, 7)],
        "ct": ["sacrum", "hip_left", "hip_right"] + [f"vertebrae_L{i}" for i in range(1, 6)] + ["vertebrae_S1"],
        "gate": 3.5,
        "also": _DISCS["lumbar"],
    },
    "thoracic": {
        "hubmap": [f"thoracic_vertebra_{i}" for i in range(1, 13)],
        "ct": [f"vertebrae_T{i}" for i in range(1, 13)],
        "gate": 2.5,
        "also": _DISCS["thoracic"],
    },
    "cervical": {
        "hubmap": [f"cervical_vertebra_{i}" for i in range(1, 8)],
        "ct": [f"vertebrae_C{i}" for i in range(1, 8)],
        "gate": 2.5,
        "also": _DISCS["cervical"],
    },
    "sternum": {"hubmap": ["sternum", "manubrium"], "ct": ["sternum"], "gate": 2.5},
    "femur_R": {"hubmap": ["femur_R"], "ct": ["femur_right"], "gate": 2.0, "also": _leg("R")},
    "femur_L": {"hubmap": ["femur_L"], "ct": ["femur_left"], "gate": 2.0, "also": _leg("L")},
}

CT_SAMPLES, HUBMAP_SAMPLES, EDGE_MM, ROUNDS = 40000, 20000, 5.0, 3


class PlacementError(RuntimeError):
    """A region's own fit is worse than its gate."""


def extract(glb: Path, crosswalk: Path) -> dict[str, trimesh.Trimesh]:
    """The skeleton meshes of the united GLB, keyed by node name without `VH_F_`, in HuBMAP's frame (metres).

    Each mesh carries the crosswalk's `ontology` ID and `label` in its metadata.
    """
    ids = {}
    with open(crosswalk, newline="") as f:
        for row in csv.DictReader(f):
            ids[row["node_name"]] = (row["OntologyID"], row["label"])
    scene = trimesh.load(glb, force="scene")
    bones = {}
    patches: dict[str, list[trimesh.Trimesh]] = {"L": [], "R": []}
    for node in sorted(scene.graph.nodes_geometry):
        patch = CONDYLE_PATCH.match(node)
        if not (patch or KEEP.match(node)):
            continue
        transform, geom_name = scene.graph.get(node)
        mesh = scene.geometry[geom_name].copy()
        mesh.apply_transform(transform)
        if patch:
            side = patch["lat"] or patch["dist"] or {"left": "L", "right": "R"}[patch["med"]]
            patches[side].append(mesh)
            continue
        mesh.metadata["ontology"], mesh.metadata["label"] = ids.get(node, ("", ""))
        bones[node.removeprefix("VH_F_")] = mesh
    for side, extra in patches.items():
        femur = bones.get(f"femur_{side}")
        if femur is not None:
            merged = trimesh.util.concatenate([cap_flat_holes(femur), *extra])
            merged.metadata.update(femur.metadata)
            bones[f"femur_{side}"] = merged
    return bones


def cap_flat_holes(mesh: trimesh.Trimesh, flat: float = FLAT_HOLE) -> trimesh.Trimesh:
    """The mesh with each flat hole closed: a fan of triangles from the middle of its rim, facing as the faces around
    it do. A hole is flat if its rim's thinnest extent is under `flat` of its widest; other openings stay open."""
    vertices, faces = [mesh.vertices], [mesh.faces]
    directed = {(int(f[i]), int(f[(i + 1) % 3])) for f in mesh.faces for i in range(3)}
    n = len(mesh.vertices)
    for loop in mesh.outline().entities:
        rim = np.asarray(loop.points)
        if rim[0] != rim[-1]:
            continue
        points = mesh.vertices[rim[:-1]]
        extent = np.linalg.svd(points - points.mean(0), compute_uv=False)
        if extent[2] >= flat * extent[0]:
            continue
        a, b = rim[:-1], rim[1:]
        if (int(a[0]), int(b[0])) in directed:  # the faces around run a -> b: the cap runs b -> a
            a, b = b, a
        vertices.append(points.mean(0)[None])
        faces.append(np.stack([a, b, np.full(len(a), n)], 1))
        n += 1
    return trimesh.Trimesh(np.vstack(vertices), np.vstack(faces), process=False)


def _sample(mesh: trimesh.Trimesh, n: int) -> np.ndarray:
    return np.asarray(trimesh.sample.sample_surface_even(mesh, n, seed=0)[0])


def _describe(T: np.ndarray) -> dict:
    return {
        "translation_mm": np.round(T[:3, 3], 1).tolist(),
        "rotation_deg_xyz": np.round(Rotation.from_matrix(T[:3, :3]).as_euler("xyz", degrees=True), 2).tolist(),
    }


def _fit(hub: np.ndarray, ct: np.ndarray, start: np.ndarray | None) -> tuple[np.ndarray, float]:
    """ICP of HuBMAP points (RAS mm) onto CT points, over the height range both hold.

    The CT may cut a bone short (series 370 ends mid-thigh), so only HuBMAP points that land inside the CT's height
    range are used. `start` is a first guess of the transform (the anchor region's fit); without one, the guess is
    the centroid offset. The height window is refined from each round's fit.
    """
    lo, hi = ct[:, 2].min() + EDGE_MM, ct[:, 2].max() - EDGE_MM
    T = np.eye(4) if start is None else start
    if start is None:
        T[:3, 3] = ct.mean(0) - hub.mean(0)
    for _ in range(ROUNDS):
        z = hub[:, 2] + T[2, 3]
        pts = hub[(z >= lo) & (z <= hi)]
        T, rms = icp(pts, ct, T)
    return T, rms


def place(
    bones: dict[str, trimesh.Trimesh],
    labels: np.ndarray,
    affine: np.ndarray,
    names: dict[int, str] | None = None,
    regions: dict | None = None,
) -> tuple[dict[str, trimesh.Trimesh], dict]:
    """Fit each region's HuBMAP bones onto the CT labels and place every bone with its region's fit.

    `bones` are in HuBMAP's frame (metres); `labels` is the multilabel CT volume with its `affine`; `names` maps
    label ID to class name (TotalSegmentator `total` by default). Returns the placed meshes (RAS mm) and a report
    with each region's own-fit RMS, gate and 4x4 (HuBMAP metres to CT RAS mm), and which region placed each bone.
    Raises PlacementError, naming the region, if a fit is worse than its gate.
    """
    if names is None:
        from totalsegmentator.map_to_binary import class_map

        names = class_map["total"]
    regions = REGIONS if regions is None else regions
    name_to_id = {v: k for k, v in names.items()}
    placed: dict[str, trimesh.Trimesh] = {}
    report: dict = {"regions": {}, "bones": {}}
    anchor = None
    for region, spec in regions.items():
        unknown = [n for n in spec["ct"] if n not in name_to_id]
        if unknown:
            raise PlacementError(f"{region}: unknown CT label {unknown[0]!r}")
        missing = [n for n in [*spec["hubmap"], *spec.get("also", [])] if n not in bones]
        if missing:
            raise PlacementError(f"{region}: bone {missing[0]!r} is not among the extracted HuBMAP bones")
        ids = [name_to_id[n] for n in spec["ct"]]
        mask = np.isin(labels, ids)
        if not mask.any():
            raise PlacementError(f"{region}: none of its CT labels are segmented")
        ct = np.asarray(_sample(surface(mask, affine), CT_SAMPLES))
        fit_bones = [bones[n] for n in spec["hubmap"]]
        hub = _sample(trimesh.util.concatenate(fit_bones), HUBMAP_SAMPLES)
        hub = hub @ HUBMAP_TO_RAS[:3, :3].T
        T, rms = _fit(hub, ct, anchor)
        if anchor is None:
            anchor = T
        gate = spec["gate"]
        total = T @ HUBMAP_TO_RAS
        report["regions"][region] = _describe(T) | {
            "rms_mm": round(rms, 2),
            "gate_mm": gate,
            "transform": total.tolist(),
        }
        if rms > gate:
            raise PlacementError(f"{region}: own-fit RMS {rms:.2f} mm exceeds its {gate} mm gate")
        for key in [*spec["hubmap"], *spec.get("also", [])]:
            mesh = bones[key].copy()
            mesh.apply_transform(total)
            placed[key] = mesh
            report["bones"][key] = region
    return placed, report


def run(glb_dir: Path, seg_path: Path, out_dir: Path) -> dict:
    """Write one PLY per placed bone (RAS mm; named by bones.csv source_key) and placement.json."""
    bones = extract(glb_dir / "3d-vh-f-united.glb", glb_dir / "crosswalk-united.csv")
    img = nib.load(seg_path)
    labels = np.asarray(img.dataobj).astype(np.int16)
    placed, report = place(bones, labels, img.affine)
    out_dir.mkdir(parents=True, exist_ok=True)
    for key, mesh in placed.items():
        mesh.export(out_dir / f"{key}.ply")
    (out_dir / "placement.json").write_text(json.dumps(report, indent=1))
    for region, r in report["regions"].items():
        print(f"{region}: rms {r['rms_mm']} mm (gate {r['gate_mm']})")
    print(f"{len(placed)} bones -> {out_dir}")
    return report
