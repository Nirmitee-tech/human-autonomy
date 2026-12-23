import numpy as np
import pytest
import trimesh
from scipy.spatial.transform import Rotation

from female import hubmap
from female.ctbones import surface
from female.hubmap import HUBMAP_TO_RAS, PlacementError

AFFINE = np.eye(4)


def _shape_mask(shape, centre, size=(40, 30, 70)):
    """An asymmetric blob (ellipsoid plus a side lobe and a foot) so every axis is constrained."""
    grid = np.indices(shape).reshape(3, -1).T - np.asarray(centre)
    body = ((grid / (np.asarray(size) / 2)) ** 2).sum(1) <= 1
    lobe = (((grid - [14, 6, 22]) / [6, 6, 16]) ** 2).sum(1) <= 1
    foot = (((grid - [-16, -8, -20]) / [12, 4, 4]) ** 2).sum(1) <= 1
    return (body | lobe | foot).reshape(shape)


def _pose(seed, shift):
    rng = np.random.default_rng(seed)
    axis = rng.normal(size=3)
    T = np.eye(4)
    T[:3, :3] = Rotation.from_rotvec(axis / np.linalg.norm(axis) * np.deg2rad(3)).as_matrix()
    T[:3, 3] = shift
    return T


def _hub_bone(ct_mesh, T):
    """The HuBMAP-frame (metres) bone that `T` (HuBMAP-in-RAS to CT) places exactly onto `ct_mesh`."""
    mesh = ct_mesh.copy()
    mesh.apply_transform(np.linalg.inv(T))
    mesh.apply_transform(np.linalg.inv(HUBMAP_TO_RAS))
    return mesh


def _world():
    shape = (110, 90, 260)
    labels = np.zeros(shape, np.int16)
    a = _shape_mask(shape, (55, 45, 70))
    b = _shape_mask(shape, (55, 45, 190))
    labels[a] = 1
    labels[b] = 2
    return shape, labels, a, b


def _regions():
    return {
        "A": {"hubmap": ["a"], "ct": ["a"], "gate": 1.0},
        "B": {"hubmap": ["b"], "ct": ["b"], "gate": 1.0},
    }


NAMES = {1: "a", 2: "b"}


def test_hubmap_to_ras_axes():
    left = HUBMAP_TO_RAS @ [0.1, 0, 0, 1]  # patient left, metres
    assert np.allclose(left[:3], [-100, 0, 0])
    front = HUBMAP_TO_RAS @ [0, 0, 0.1, 1]  # anterior
    assert np.allclose(front[:3], [0, 100, 0])
    up = HUBMAP_TO_RAS @ [0, 0.1, 0, 1]  # superior
    assert np.allclose(up[:3], [0, 0, 100])


def test_place_uses_regional_fit():
    _, labels, a, b = _world()
    ct_a, ct_b = surface(a, AFFINE), surface(b, AFFINE)
    T_a, T_b = _pose(1, [4, -3, 5]), _pose(2, [-5, 4, -4])
    bones = {"a": _hub_bone(ct_a, T_a), "b": _hub_bone(ct_b, T_b)}
    placed, report = hubmap.place(bones, labels, AFFINE, NAMES, _regions())
    assert np.abs(placed["a"].vertices - ct_a.vertices).max() < 0.5
    assert np.abs(placed["b"].vertices - ct_b.vertices).max() < 0.5
    assert report["bones"]["a"] == "A" and report["bones"]["b"] == "B"
    assert np.allclose(np.array(report["regions"]["A"]["transform"]) @ np.linalg.inv(HUBMAP_TO_RAS), T_a, atol=0.05)
    assert report["regions"]["B"]["gate_mm"] == 1.0


def test_place_applies_a_regions_fit_to_its_other_bones():
    _, labels, a, b = _world()
    ct_a, ct_b = surface(a, AFFINE), surface(b, AFFINE)
    T = _pose(1, [4, -3, 5])
    bones = {"a": _hub_bone(ct_a, T), "extra": _hub_bone(ct_b, T)}
    regions = {"A": {"hubmap": ["a"], "ct": ["a"], "gate": 1.0, "also": ["extra"]}}
    placed, report = hubmap.place(bones, labels, AFFINE, NAMES, regions)
    assert np.abs(placed["extra"].vertices - ct_b.vertices).max() < 0.5
    assert report["bones"]["extra"] == "A"


def test_place_crops_to_shared_height():
    shape, labels, a, b = _world()
    ct_a, ct_b = surface(a, AFFINE), surface(b, AFFINE)
    T_a, T_b = _pose(1, [4, -3, 5]), _pose(2, [-5, 4, -4])
    bones = {"a": _hub_bone(ct_a, T_a), "b": _hub_bone(ct_b, T_b)}
    cut = labels.copy()
    cut[:, :, 190:][cut[:, :, 190:] == 2] = 0  # the CT holds only the lower half of b
    placed, report = hubmap.place(bones, cut, AFFINE, NAMES, _regions())
    assert report["regions"]["B"]["rms_mm"] < 1.0
    assert np.abs(placed["b"].vertices - ct_b.vertices).max() < 1.5


def test_place_gate():
    _, labels, a, b = _world()
    ct_a, ct_b = surface(a, AFFINE), surface(b, AFFINE)
    squashed = ct_b.copy()
    squashed.vertices = squashed.vertices * [1.0, 1.0, 0.8] + [0, 0, 38]  # not a rigid copy of the CT bone
    bones = {"a": _hub_bone(ct_a, _pose(1, [4, -3, 5])), "b": _hub_bone(squashed, np.eye(4))}
    with pytest.raises(PlacementError, match="B"):
        hubmap.place(bones, labels, AFFINE, NAMES, _regions())


def test_extract_united_nodes(tmp_path):
    scene = trimesh.Scene()
    for name, centre in [("VH_F_sternum", (0, 0, 0)), ("VH_F_rib_L", (1, 0, 0)), ("VH_F_femur_L", (2, 0, 0))]:
        mesh = trimesh.creation.box((0.1, 0.1, 0.1))
        mesh.apply_translation(centre)
        scene.add_geometry(mesh, node_name=name, geom_name=name + "_g")
    glb = tmp_path / "united.glb"
    glb.write_bytes(trimesh.exchange.gltf.export_glb(scene))
    crosswalk = tmp_path / "crosswalk.csv"
    crosswalk.write_text("node_name,OntologyID,label\nVH_F_sternum,FMA7485,Sternum\n")
    bones = hubmap.extract(glb, crosswalk)
    assert sorted(bones) == ["femur_L", "sternum"]  # ribs are not HuBMAP bones we take
    assert np.allclose(bones["femur_L"].bounds.mean(0), [2, 0, 0], atol=1e-6)


def test_place_missing_bone_raises():
    _, labels, a, _ = _world()
    bones = {"a": _hub_bone(surface(a, AFFINE), np.eye(4))}
    regions = {"A": {"hubmap": ["a"], "ct": ["a"], "gate": 1.0, "also": ["gone"]}}
    with pytest.raises(PlacementError, match="gone"):
        hubmap.place(bones, labels, AFFINE, NAMES, regions)


def test_place_unknown_ct_label_raises():
    _, labels, a, _ = _world()
    bones = {"a": _hub_bone(surface(a, AFFINE), np.eye(4))}
    regions = {"A": {"hubmap": ["a"], "ct": ["a", "typo_label"], "gate": 1.0}}
    with pytest.raises(PlacementError, match="typo_label"):
        hubmap.place(bones, labels, AFFINE, NAMES, regions)


def test_regions_cover_bones_csv_hubmap_rows():
    import csv
    from pathlib import Path

    csv_path = Path(__file__).parent.parent / "bones.csv"
    with open(csv_path, newline="") as f:
        keys = {r["source_key"] for r in csv.DictReader(f) if r["source"] == "hubmap"}
    placed = {k for spec in hubmap.REGIONS.values() for k in [*spec["hubmap"], *spec.get("also", [])]}
    legs = {f"{b}_{s}" for b in ("femur", "tibia", "fibula", "patella") for s in "LR"}
    assert legs <= keys  # placed here on the femur's fit; female.legs refits them on the stitched CT
    # The ilia still guide registration. The complete exported hip bones come from CT.
    assert placed == keys | {"ilium_compact_bone_L", "ilium_compact_bone_R"}


def _open_box(extents, centre, holes):
    """A closed box (subdivided) less the faces whose centres `holes` (a function of the face centres) marks."""
    b = trimesh.creation.box(extents).subdivide_to_size(max_edge=0.004, max_iter=10)
    b.apply_translation(centre)
    keep = ~holes(b.triangles_center)
    return trimesh.Trimesh(b.vertices, b.faces[keep], process=True)


def _boundary_edges(mesh):
    _, counts = np.unique(mesh.edges_sorted, axis=0, return_counts=True)
    return int((counts == 1).sum())


def test_extract_merges_the_condyle_patches_and_caps_flat_holes(tmp_path):
    """HuBMAP's femur is open where its articular patches (nodes of their own) go, and at its epicondyles: the patches
    are merged into it, its flat holes capped; a curved opening (where the patches go) is left to them."""
    flat = lambda c: (c[:, 0] > 0.0199) & (np.abs(c[:, 1] - 0.05) < 0.01) & (np.abs(c[:, 2]) < 0.01)  # noqa: E731
    corner = lambda c: (c[:, 1] < -0.15) & ((c[:, 2] < -0.0199) | (c[:, 1] < -0.1999))  # noqa: E731
    femur = _open_box((0.04, 0.4, 0.04), (0, 0, 0), lambda c: flat(c) | corner(c))
    patch = trimesh.creation.box((0.03, 0.01, 0.03))
    patch.apply_translation((0, -0.21, 0))
    scene = trimesh.Scene()
    scene.add_geometry(femur, node_name="VH_F_femur_L", geom_name="femur")
    scene.add_geometry(patch, node_name="VH_F_lateral_condyle_of_femur_inf_L", geom_name="patch")
    glb = tmp_path / "united.glb"
    glb.write_bytes(trimesh.exchange.gltf.export_glb(scene))
    (tmp_path / "crosswalk.csv").write_text("node_name,OntologyID,label\nVH_F_femur_L,FMA24475,Left femur\n")
    bones = hubmap.extract(glb, tmp_path / "crosswalk.csv")
    assert sorted(bones) == ["femur_L"]  # the patch is the femur's, not a bone of its own
    merged = bones["femur_L"]
    assert merged.metadata["ontology"] == "FMA24475"
    loops = femur.outline().entities
    assert len(loops) == 2 and _boundary_edges(femur) > 0
    assert len(merged.vertices) == len(femur.vertices) + 1 + len(patch.vertices)  # one cap's middle, the patch
    n = len(femur.vertices) + 1  # the femur, capped, comes first
    capped = trimesh.Trimesh(merged.vertices[:n], merged.faces[merged.faces.max(1) < n])
    curved = [e for e in loops if np.ptp(femur.vertices[e.points][:, 2]) > 0.01]  # the corner opening
    assert _boundary_edges(capped) == len(curved[0].points) - 1  # only the curved opening is left open
    assert capped.is_winding_consistent
