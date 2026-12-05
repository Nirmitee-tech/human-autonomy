import json

import numpy as np
import pytest
import trimesh
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation
from shapes import blob, box, moved, sample, similarity

from female import skull
from female.ctbones import surface
from female.warp import FIT_SAMPLES, _sample


def test_skull_parts_cover_the_bone_table():
    parts = skull.skull_parts()
    regions = [p["region"] for p in parts.values()]
    assert (regions.count("Skull"), regions.count("Teeth"), regions.count("Neck")) == (22, 28, 1)
    assert all(p["ids"] == [key] for key, p in parts.items())  # each key is one BodyParts3D file
    jaw = skull.jaw_keys(parts)
    assert len(jaw) == 1 + 14  # the mandible and the lower teeth


def _head():
    """A cranium blob, a jaw bar hinged under its front, a tooth on the jaw and a small hyoid below."""
    cranium = moved(blob(), similarity(1.6, [0, 0, 0], [0, 0, 0]))
    hyoid = trimesh.creation.icosphere(subdivisions=2, radius=6)
    hyoid.apply_translation([0, 10, -80])
    return {
        "cranium": cranium,
        "jaw": box([60, 70, 12], [0, 15, -45]),
        "tooth": box([6, 6, 10], [0, 45, -34]),
        "hyoid": hyoid,
    }


def _opening(hinge, deg):
    T = np.eye(4)
    T[:3, :3] = Rotation.from_euler("x", deg, degrees=True).as_matrix()
    T[:3, 3] = hinge - T[:3, :3] @ hinge
    return T


@pytest.mark.slow
def test_warp_head_fits_an_open_jaw_on_its_own():
    parts = _head()
    opening = _opening(np.array([0, -20, -39.0]), -25)  # about the jaw's top back edge
    truth = similarity(0.92, [3, -2, 4], [4, -6, 3])
    # the target: cranium and an opened jaw (with its tooth); the hyoid is not part of it
    target = trimesh.util.concatenate(
        [moved(parts["cranium"], truth), moved(parts["jaw"], truth @ opening), moved(parts["tooth"], truth @ opening)]
    )
    out, report = skull.warp_head(parts, target, fit=["cranium", "jaw"], jaw=["jaw", "tooth"])
    assert abs(report["jaw"]["rotation_deg"] - 25) < 2
    truths = {k: moved(m, truth @ opening if k in ("jaw", "tooth") else truth) for k, m in parts.items()}
    for key in ("cranium", "jaw", "tooth"):  # in the target's pose: the jaw open, the rest at the female's size
        # surface fitting lets vertices slide along the surface, so judge the surface and the place, not vertex pairs
        off = cKDTree(sample(truths[key], 200000, seed=5)).query(out[key].vertices)[0]
        assert np.percentile(off, 95) < 1.0, key
        assert np.linalg.norm(out[key].vertices.mean(0) - truths[key].vertices.mean(0)) < 1.5, key
    # the hyoid has nothing to fit: it rides the cranium's fit, 80 mm away from it
    assert np.linalg.norm(out["hyoid"].vertices.mean(0) - truths["hyoid"].vertices.mean(0)) < 2.0
    assert 0.5 <= report["jacobian"]["min"] and report["jacobian"]["max"] <= 2.0


def _bite():
    """A cranium block with an upper tooth, and a mandible (body and two rami) whose lower tooth stops 0.3 mm short
    of the upper one."""
    mandible = trimesh.util.concatenate(
        [box([60, 70, 10], [0, 15, -30]), box([6, 6, 22], [27, -17, -14]), box([6, 6, 22], [-27, -17, -14])]
    )
    return {
        "cranium": box([80, 90, 40], [0, 10, 20]),
        "upper": box([6, 6, 10], [0, 45, -5]),
        "mandible": mandible,
        "lower": box([6, 6, 14.5], [0, 45, -17.55]),
    }


def test_close_jaw_turns_until_the_teeth_meet():
    parts = _bite()
    axis, pivot = skull._hinge_axis(_sample(parts["mandible"], FIT_SAMPLES), np.eye(3))
    turn = Rotation.from_rotvec(np.deg2rad(20) * axis)
    if turn.apply(parts["lower"].vertices - pivot)[:, 2].mean() + pivot[2] > parts["lower"].vertices[:, 2].mean():
        turn = turn.inv()  # open, not shut
    opened = dict(parts)
    for key in ("mandible", "lower"):
        opened[key] = trimesh.Trimesh(turn.apply(parts[key].vertices - pivot) + pivot, parts[key].faces, process=False)
    out, report = skull.close_jaw(opened, ["mandible", "lower"], ["lower"], ["upper"])
    assert abs(report["closing_deg"] - 20) < 0.5
    # the condyles are found on the open jaw, so the axis differs a little from the one it was opened about
    assert np.abs(out["lower"].vertices - parts["lower"].vertices).max() < 1.5
    assert out["cranium"] is opened["cranium"] and out["upper"] is opened["upper"]


# CT-like grid: x and y run backwards, anisotropic voxels, offset origin
AFFINE = np.array([[-0.9375, 0, 0, 60.0], [0, -0.9375, 0, 50.0], [0, 0, -1.0, -150.0], [0, 0, 0, 1]])


def _neck():
    """CT and labels: an unlabelled U-shaped hyoid, a labelled vertebra of hyoid size (placed nearer the warped
    hyoid below than the hyoid itself) and a stray speck of bone."""
    shape = (110, 110, 90)
    ct = np.full(shape, 40, np.int16)  # soft tissue
    labels = np.zeros(shape, np.int16)
    hyoid = np.zeros(shape, bool)
    hyoid[40:72, 50:56, 40:46] = True  # body
    hyoid[40:45, 56:82, 41:45] = True  # a long horn
    hyoid[67:72, 56:72, 42:46] = True  # a shorter horn
    ct[hyoid] = 600
    ct[40:64, 62:78, 8:32] = 900  # the vertebra: 12.6 mm from the warped hyoid, which is 14.9 mm from its own
    labels[40:64, 62:78, 8:32] = 5
    ct[54:57, 40:43, 42:45] = 900  # a 27-voxel speck
    return ct, labels, surface(hyoid, AFFINE)


def test_fit_hyoid_moves_onto_its_bone():
    ct, labels, truth = _neck()
    off = similarity(1.0, [3, -5, 6], [0, 0, 0])
    off[:3, 3] = truth.vertices.mean(0) - off[:3, :3] @ truth.vertices.mean(0) + [4, -6, 12]  # 14.9 mm away
    warped = moved(truth, off)
    fitted, report = skull.fit_hyoid(warped, ct, labels, AFFINE)
    assert report["fitted"], report
    assert np.abs(fitted.vertices - truth.vertices).max() < 1.0
    assert abs(report["shift_mm"] - np.linalg.norm([4, -6, 12])) < 1.0


def test_fit_hyoid_keeps_the_warp_without_bone():
    ct, labels, truth = _neck()
    ct[ct == 600] = 40  # no hyoid in the CT
    fitted, report = skull.fit_hyoid(truth, ct, labels, AFFINE)
    assert not report["fitted"] and "no bone" in report["reason"]
    assert fitted is truth


def _report(vault, face, jac):
    return {
        "distance_mm": {"vault": {"p95": vault}, "face_base_mandible": {"p95": face}},
        "jacobian": {"min": jac[0], "max": jac[1]},
    }


def test_gate_by_region():
    assert skull.gate(_report(2.4, 3.4, (0.7, 1.5)))["passed"]
    assert skull.gate(_report(2.6, 3.0, (0.7, 1.5)))["failed"] == ["vault p95"]
    assert skull.gate(_report(2.0, 3.6, (0.7, 1.5)))["failed"] == ["face, base and mandible p95"]
    assert skull.gate(_report(2.0, 3.0, (0.4, 1.5)))["failed"] == ["Jacobian range"]
    assert skull.gate(_report(None, 3.0, (0.7, 1.5)))["failed"] == ["vault p95"]  # no vault points at all


def test_write_outputs_never_leaves_stale_plys(tmp_path):
    (tmp_path / "FJ9999.ply").write_text("from an earlier run")
    meshes = {"FJ0001": box([10, 10, 10], [0, 0, 0])}
    skull.write_outputs(tmp_path, meshes, {"gate": {"passed": False, "failed": ["vault p95"]}})
    assert not list(tmp_path.glob("*.ply"))
    assert json.loads((tmp_path / "skull.json").read_text())["gate"]["failed"] == ["vault p95"]
    skull.write_outputs(tmp_path, meshes, {"gate": {"passed": True, "failed": []}})
    assert [p.name for p in tmp_path.glob("*.ply")] == ["FJ0001.ply"]
