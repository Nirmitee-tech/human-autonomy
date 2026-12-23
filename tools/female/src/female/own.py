"""Her own parts from HuBMAP that his body has no like for (the lobes of her lungs, her uterus, ovaries, uterine tubes,
vagina, mammary glands and uterine vessels), carried into her standing pose by the bones round them."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import trimesh

from female import export, skin
from female.body import Warp, spread
from female.frames import _apply

ZIP = "vhf-parts-v1.zip"
UTERUS = r"(body|fundus)_of_uterus|(anterior|posterior)_wall_of_uterus|lower_uterine_segment"
LOBE = "_bronchopulmonary_segme?n?m?n?n?t?"
# Layer, FMA id, name, HuBMAP's nodes (after VH_F_) and the most triangles to keep.
PARTS = (
    ("organs", "FMA7333", "Upper lobe of right lung", f"right_(apical|anterior|posterior){LOBE}", 5000),
    ("organs", "FMA7383", "Middle lobe of right lung", f"right_(lateral|medial){LOBE}", 4000),
    ("organs", "FMA7337", "Lower lobe of right lung", f"right_(superior|(lateral|anterior|posterior|medial)_basal){LOBE}", 5000),
    ("organs", "FMA7370", "Upper lobe of left lung", f"left_(apical|anterior|posterior){LOBE}|lingula_(superior|inferior){LOBE}", 5000),
    ("organs", "FMA7371", "Lower lobe of left lung", f"left_(superior|(lateral|anterior|posterior|medial)_basal){LOBE}", 5000),
    ("organs", "FMA17558", "Uterus", UTERUS, 5000),
    ("organs", "FMA17740", "Cervix of uterus", "cervix|external_cervical_os", 2500),
    ("organs", "FMA7213", "Right ovary", "right_ovary", 1000),
    ("organs", "FMA7214", "Left ovary", "left_ovary", 1000),
    ("organs", "FMA18483", "Right uterine tube", r"(ampulla|fibria)_of_uterine_tube_R|isthmus_of_fallopian_tube_R|uterine_tube_infundibulum_R", 3500),
    ("organs", "FMA18484", "Left uterine tube", r"(ampulla|fibria)_of_uterine_tube_L|isthmus_of_fallopian_tube_L|uterine_tube_infundibulum_L", 3500),
    ("organs", "FMA19949", "Vagina", "vagina", 2500),
    ("organs", "FMA286454", "Right mammary gland", "mammary_lobes_R|main_lactiferous_ducts_R", 9000),
    ("organs", "FMA286456", "Left mammary gland", "mammary_lobes_L|main_lactiferous_ducts_L", 9000),
    ("arteries", "FMA18830", "Right uterine artery", "right_uterine_artery", 1500),
    ("arteries", "FMA18831", "Left uterine artery", "left_uterine_artery", 1500),
    ("veins", "FMA18897", "Right uterine vein", "right_uterine_vein", 2500),
    ("veins", "FMA18898", "Left uterine vein", "left_uterine_vein", 2500),
)
RECTUM = "rectum"  # not shipped: his is drawn onto it (female.inside)
LUNGS = (("FMA7333", "FMA7383", "FMA7337"), ("FMA7370", "FMA7371"))  # the right's lobes, the left's
LOBES = LUNGS[0] + LUNGS[1]
WOMB = ("FMA17558", "FMA17740", "FMA19949")  # uterus, cervix, vagina: he has nothing like them


class OwnError(RuntimeError):
    """HuBMAP's file does not hold a part, or it lands on the wrong side."""


def standing(derived: Path, report: Mapping) -> Warp:
    """From HuBMAP's frame (mm) to her standing pose, by how each bone of her trunk went from the one to the other."""
    placed = json.loads((derived / "hubmap-placed" / "placement.json").read_text())["regions"]
    mm = np.diag([0.001, 0.001, 0.001, 1.0])
    a, b = [], []
    for r in export.load_bones():
        if r.region in ("Upper limb", "Lower limb"):
            continue
        p = np.asarray(trimesh.load(export.source_path(r, derived), process=False).vertices)
        p = p[spread(p, 24)]
        region = "cervical" if r.region in export.SKULL_REGIONS else skin._region(r)
        a.append(_apply(p, np.linalg.inv(np.array(placed[region]["transform"]) @ mm)))
        b.append(_apply(p, np.array(report["repose"]["transforms"][r.file_id])))
    return Warp(np.vstack(a), np.vstack(b))


def outside(mesh: trimesh.Trimesh, step: float = 1.5) -> trimesh.Trimesh:
    """The mesh without the walls inside it: HuBMAP's lobes are made of segments that each have their own."""
    centres, normals, triangles = mesh.triangles_center, mesh.face_normals, np.asarray(mesh.triangles)
    sides = np.array_split(np.vstack([centres + step * normals, centres - step * normals]), 8)
    with ThreadPoolExecutor(4) as pool:
        within = np.concatenate(list(pool.map(lambda p: skin.winding(p, triangles) > 0.5, sides))).reshape(2, -1)
    mesh.update_faces(~(within[0] & within[1]))
    mesh.remove_unreferenced_vertices()
    return mesh


def load(glb: Path, stand: Warp) -> dict[str, trimesh.Trimesh]:
    """Every part of PARTS by FMA id, and RECTUM, in her standing pose (RAS mm)."""
    scene = trimesh.load(glb, process=False)
    nodes = {n.removeprefix("VH_F_"): scene.graph[n] for n in sorted(scene.graph.nodes_geometry)}
    out = {}
    for key, pattern, most in [(i, p, n) for _, i, _, p, n in PARTS] + [(RECTUM, RECTUM, 4000)]:
        pieces, used = [], []
        for name, (T, geometry) in nodes.items():
            if re.fullmatch(pattern, name):
                m = scene.geometry[geometry]
                used.append(f"VH_F_{name}")
                pieces.append(trimesh.Trimesh(_apply(np.asarray(m.vertices), T) * 1000, m.faces, process=False))
        if not pieces:
            raise OwnError(f"HuBMAP's file has no node for {key} ({pattern})")
        mesh = trimesh.util.concatenate(pieces)
        mesh.merge_vertices(merge_norm=True, merge_tex=True)
        if key in LOBES:
            mesh = outside(mesh)
        if len(mesh.faces) > most:
            mesh = export.decimate(mesh, most)
        mesh.vertices = stand(np.asarray(mesh.vertices))
        mesh.metadata["nodes"] = used
        out[key] = mesh
    for _, key, name, _, _ in PARTS:
        x = out[key].vertices[:, 0].mean()  # RAS: her right is +x
        if ("right" in name.lower() and x <= 0) or ("left" in name.lower() and x >= 0):
            raise OwnError(f"{name} lies on the wrong side (x {x:.1f} mm)")
    return out


def write(meshes: Mapping[str, trimesh.Trimesh], report: Mapping, output: Path) -> None:
    """The source zip the pipeline reads: an OBJ per part, in BodyParts3D's frame like the skeleton's."""
    entries = {"skeleton.sha256": report["sha256"].encode()}
    frame = np.array(report["posed_ras_to_bp3d"])
    for layer, key, name, _, _ in PARTS:
        mesh = trimesh.Trimesh(_apply(np.asarray(meshes[key].vertices), frame), meshes[key].faces, process=False)
        header = {"File ID": key, "Concept ID": key, "English name": name, "Layer": layer, "Nodes": " ".join(meshes[key].metadata["nodes"])}
        entries[f"{key}.obj"] = export.mesh_obj(header, mesh)
    output.parent.mkdir(parents=True, exist_ok=True)
    export._zip(output, entries)
