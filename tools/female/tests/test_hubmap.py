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
    assert placed == keys
