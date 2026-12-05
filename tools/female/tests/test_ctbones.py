import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial.transform import Rotation

from female.ctbones import clean_ribs, mirror_fit, split_costal_cartilage, surface

NAMES = {5: "rib_left_5", 6: "rib_left_6"}


def _count(mask):
    return ndimage.label(mask, structure=ndimage.generate_binary_structure(3, 1))[1]


def test_clean_ribs_reassigns_fragments():
    lab = np.zeros((12, 12, 80), np.int16)
    lab[2:4, 2:4, 5:75] = 5
    lab[8:10, 8:10, 5:75] = 6
    lab[2:4, 2:4, 30:50] = 6  # 20-voxel run of rib 5 carries rib 6's label
    out = clean_ribs(lab, NAMES)
    assert _count(out == 5) == 1 and _count(out == 6) == 1
    assert (out[2:4, 2:4, 5:75] == 5).all()
    assert (out[8:10, 8:10, 5:75] == 6).all()


def test_clean_ribs_drops_floating_speck():
    lab = np.zeros((12, 12, 80), np.int16)
    lab[2:4, 2:4, 5:40] = 5
    lab[8:10, 8:10, 5:75] = 6
    lab[2:4, 2:4, 60:63] = 5  # floating piece, touches nothing
    out = clean_ribs(lab, NAMES)
    assert (out[2:4, 2:4, 60:63] == 0).all()
    assert _count(out == 5) == 1 and _count(out == 6) == 1


def test_cartilage_split_by_nearest_rib_end():
    names = {i: f"rib_left_{i}" for i in range(1, 13)} | {50: "costal_cartilages"}
    names |= {100 + i: f"rib_right_{i}" for i in range(1, 13)}
    lab = np.zeros((40, 80, 14), np.int16)
    # rib k is a bar along y at x = 3k, ending at y = 20; cartilage continues from y = 21 to 30
    for k in range(1, 13):
        lab[3 * k, 0:21, 5] = k
        lab[3 * k, 21:31, 8] = 50
    out = split_costal_cartilage(lab, names)
    assert set(out) == {i for i in range(1, 8)} | {100 + i for i in range(1, 8)}
    # voxels at z=8 are 3 voxels above the rib's z=5 row; nearest rib is the one in the same x column
    for k in range(1, 8):
        assert out[k][3 * k, 21:31, 8].all()
        assert out[k].sum() == (10 if k < 7 else 10 * 6)
    for k in range(8, 13):
        assert out[7][3 * k, 21:31, 8].all()
    assert all(m.sum() == 0 for i, m in out.items() if i > 100)


def test_surface_volume():
    r = 20
    g = np.mgrid[-30:31, -30:31, -30:31]
    mask = (g**2).sum(0) <= r**2
    m = surface(mask, np.eye(4))
    assert m.is_watertight
    assert abs(m.volume / (4 / 3 * np.pi * r**3) - 1) < 0.03


def _humerus(seed=0):
    """Capsule with an offset head and a flared lower end so that the pose is well determined."""
    shaft = trimesh.creation.capsule(height=250, radius=9, count=[24, 24])
    head = trimesh.creation.icosphere(subdivisions=3, radius=20)
    head.apply_translation([14, 0, 150])
    knob = trimesh.creation.box([34, 14, 20])
    knob.apply_translation([-6, 0, -140])
    return trimesh.util.concatenate([shaft, head, knob]).subdivide_to_size(max_edge=8)


def test_mirror_fit_recovers_pose():
    left = _humerus()
    # truth: the right bone is the mirrored left, rotated 8 deg and shifted
    T = np.eye(4)
    T[:3, :3] = Rotation.from_euler("xyz", [8, -5, 6], degrees=True).as_matrix()
    T[:3, 3] = [-310, 12, -9]
    truth = trimesh.Trimesh(left.vertices * [-1, 1, 1], left.faces[:, ::-1], process=False)
    truth.apply_transform(T)
    # clip: drop the lateral 30% of the shaft's mid-section
    c = truth.vertices[truth.faces].mean(1)
    mid = T[:3, 3]  # the shaft centre
    cut = (np.abs(c[:, 2] - mid[2]) < 70) & (c[:, 0] < mid[0] - 3)
    partial = trimesh.Trimesh(truth.vertices, truth.faces[~cut], process=False)
    partial.remove_unreferenced_vertices()
    assert len(partial.faces) < 0.9 * len(truth.faces)
    fit = mirror_fit(left, partial)
    rms = np.sqrt(((fit.vertices - truth.vertices) ** 2).sum(1).mean())
    assert rms < 1.0
    assert fit.metadata["rms_mm"] < 1.0
