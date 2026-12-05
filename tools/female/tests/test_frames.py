import numpy as np
from scipy.spatial.transform import Rotation

from female.frames import RAS_TO_BP3D, icp, kabsch


def _bunny(n=3000, seed=1):
    rng = np.random.default_rng(seed)
    p = rng.normal(size=(n, 3))
    p /= np.linalg.norm(p, axis=1, keepdims=True)
    p *= [40, 25, 15]  # ellipsoid body
    ear = rng.normal(size=(n // 6, 3)) * [4, 4, 14] + [20, 10, 25]  # asymmetric lobes break symmetry
    foot = rng.normal(size=(n // 6, 3)) * [10, 3, 3] + [-30, -20, -5]
    return np.vstack([p, ear, foot])


def _pose(seed):
    rng = np.random.default_rng(seed)
    axis = rng.normal(size=3)
    angle = np.deg2rad(rng.uniform(5, 10))
    T = np.eye(4)
    T[:3, :3] = Rotation.from_rotvec(axis / np.linalg.norm(axis) * angle).as_matrix()
    T[:3, 3] = rng.uniform(-30, 30, 3)
    return T


def test_icp_recovers_transform():
    src = _bunny()
    T = _pose(3)
    dst = src @ T[:3, :3].T + T[:3, 3]
    est, rms = icp(src, dst, np.eye(4))
    assert rms < 0.1
    assert np.allclose(est, T, atol=0.05)


def test_kabsch_exact_on_pairs():
    a = _bunny(200)
    T = _pose(5)
    assert np.allclose(kabsch(a, a @ T[:3, :3].T + T[:3, 3]), T, atol=1e-9)


def test_ras_to_bp3d_flips_r_and_a():
    assert np.allclose(RAS_TO_BP3D @ [10, 20, 30, 1], [-10, -20, 30, 1])


def test_kabsch_scale_recovers_a_similarity():
    a = _bunny(200)
    T = _pose(7)
    T[:3, :3] *= 0.8
    b = a @ T[:3, :3].T + T[:3, 3]
    assert np.allclose(kabsch(a, b, scale=True), T, atol=1e-9)
    assert np.isclose(np.linalg.det(kabsch(a, b)[:3, :3]), 1.0)  # without it, still rigid


def test_icp_with_scale_recovers_a_similarity():
    src = _bunny()
    T = _pose(3)
    T[:3, :3] *= 1.1
    dst = src @ T[:3, :3].T + T[:3, 3]
    init = np.eye(4)  # a scaled fit needs a fair start: centroids matched
    init[:3, 3] = dst.mean(0) - src.mean(0)
    est, rms = icp(src, dst, init, scale=True)
    assert rms < 0.1
    assert np.allclose(est, T, atol=0.05)


def test_icp_symmetric_scale_does_not_shrink_onto_part_of_the_target():
    src = _bunny()
    T = _pose(3)
    T[:3, :3] *= 0.9
    dst = _bunny(seed=2) @ T[:3, :3].T + T[:3, 3]  # sampled apart: no point pairs
    init = np.diag([0.6, 0.6, 0.6, 1.0])  # a poor start: too small, and off to one end
    init[:3, 3] = dst.mean(0) - 0.6 * src.mean(0) + [20, 0, 0]
    one_way, _ = icp(src, dst, init, iterations=200, scale=True)
    assert np.cbrt(np.linalg.det(one_way[:3, :3])) < 0.8  # lying on part of the target is enough for it
    est, _ = icp(src, dst, init, iterations=200, scale=True, symmetric=True)
    assert abs(np.cbrt(np.linalg.det(est[:3, :3])) - 0.9) < 0.01
    assert np.allclose(est[:3, 3], T[:3, 3], atol=1.0)
