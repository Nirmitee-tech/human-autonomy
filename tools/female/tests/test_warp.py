import numpy as np
import trimesh
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation
from shapes import blob, box, moved, sample, similarity

from female import warp


def test_similarity_fit():
    mesh = blob()
    axis = np.array([1.0, 2.0, 3.0]) / np.sqrt(14)
    truth = similarity(0.9, 8 * axis, [12, -7, 5])
    src = sample(mesh, 6000, seed=1)
    dst = sample(moved(mesh, truth), 6000, seed=2)  # sampled apart: no point pairs to lean on
    T, scale = warp.similarity_fit(src, dst)
    assert abs(scale - 0.9) <= 0.005
    rot = Rotation.from_matrix(T[:3, :3] / scale)
    assert abs(np.rad2deg(rot.magnitude()) - 8) < 0.5
    assert np.rad2deg((rot * Rotation.from_rotvec(np.deg2rad(8) * axis).inv()).magnitude()) < 0.5
    assert np.allclose(T[:3, 3], truth[:3, 3], atol=1.0)


def _cylinder():
    return trimesh.creation.cylinder(radius=15, height=160, sections=48).subdivide_to_size(max_edge=3, max_iter=20)


def _bend(points):
    """A smooth 10 mm sideways bulge at mid-height."""
    out = points.copy()
    out[:, 0] += 10 * np.exp(-(points[:, 2] ** 2) / (2 * 35**2))
    return out


def test_nonrigid_smooth_bend():
    cyl = _cylinder()
    bent = trimesh.Trimesh(_bend(cyl.vertices), cyl.faces, process=False)
    target = cKDTree(sample(bent, 60000, seed=3))
    before = target.query(sample(cyl, 20000, seed=4))[0]
    assert np.percentile(before, 95) > 5  # the bend is real

    f = warp.nonrigid_fit(sample(cyl, 6000, seed=1), sample(bent, 6000, seed=2), n_max=1000)
    shifted = trimesh.Trimesh(f(cyl.vertices), cyl.faces, process=False)
    after = target.query(sample(shifted, 20000, seed=4))[0]
    assert np.percentile(after, 95) < 1.0

    lo, hi = cyl.bounds
    grid = np.stack(np.meshgrid(*[np.linspace(a - 10, b + 10, 15) for a, b in zip(lo, hi)]), -1).reshape(-1, 3)
    jac = f.jacobian_det(np.vstack([cyl.vertices, grid]))
    assert jac.min() >= 0.5 and jac.max() <= 2.0


def test_jacobian_matches_finite_differences():
    rng = np.random.default_rng(0)
    centres = rng.uniform(-50, 50, (40, 3))
    f = warp.RbfWarp(centres, rng.normal(0, 4, (40, 3)), beta=40.0)
    p = rng.uniform(-40, 40, (25, 3))
    h = 1e-4
    num = np.stack([(f(p + h * e) - f(p - h * e)) / (2 * h) for e in np.eye(3)], -1)  # d f_i / d x_j
    assert np.allclose(f.jacobian_det(p), np.linalg.det(num), atol=1e-6)


def test_warp_group_keeps_parts_separate():
    parts = {"left": box([40, 30, 30], [-20, 0, 0]), "right": box([40, 30, 30], [20, 0, 0])}  # touching at x = 0
    before = {k: m.vertices.copy() for k, m in parts.items()}
    truth = similarity(0.95, [0, 0, 6], [5, -3, 2])
    target = moved(trimesh.util.concatenate(list(parts.values())), truth)
    out, report = warp.warp_group(parts, target, n_max=1000)
    assert sorted(out) == ["left", "right"]
    for key, mesh in parts.items():
        assert np.array_equal(out[key].faces, mesh.faces)  # no triangle lost or reordered
        assert len(out[key].vertices) == len(mesh.vertices)
        assert np.array_equal(mesh.vertices, before[key])  # inputs untouched
        expect = before[key] @ truth[:3, :3].T + truth[:3, 3]
        assert np.abs(out[key].vertices - expect).max() < 1.5
    assert report["triangles"] == {k: len(m.faces) for k, m in parts.items()}
    assert 0.5 <= report["jacobian"]["min"] and report["jacobian"]["max"] <= 2.0


def test_outer_points_skip_hidden_surfaces():
    shell = sample(trimesh.creation.icosphere(subdivisions=4, radius=40), 40000, seed=1)
    core = sample(trimesh.creation.icosphere(subdivisions=4, radius=25), 15000, seed=2)
    seen = warp.outer_points(np.vstack([shell, core]))
    assert seen[: len(shell)].mean() > 0.99
    assert not seen[len(shell) :].any()


def test_outer_points_skip_what_shows_through_a_hole():
    """A hollow ball with a small hole at the bottom, like a vault and its foramen magnum."""
    outside = trimesh.creation.icosphere(subdivisions=5, radius=40)
    inside = trimesh.creation.icosphere(subdivisions=5, radius=36)
    pts = np.vstack([sample(outside, 60000, seed=1), sample(inside, 50000, seed=2)])
    pts = pts[~((pts[:, 2] < 0) & (np.hypot(pts[:, 0], pts[:, 1]) < 8))]  # the hole, through both walls
    seen = warp.outer_points(pts)
    r = np.linalg.norm(pts, axis=1)
    roof = (r < 38) & (pts[:, 2] > 30)  # the inner roof, in line with the hole
    assert seen[r > 38].mean() > 0.99
    assert not seen[roof].any()


def test_load_bp3d_converts_to_ras(tmp_path):
    (tmp_path / "FJ0001.obj").write_text(
        "# File ID : FJ0001\n"
        "v 10.0 -20.0 1500.0\nv 11.0 -20.0 1500.0\nv 10.0 -19.0 1501.0\n"
        "vn 0 0 1\nvn 0 0 1\nvn 0 0 1\n"
        "f 1//1 2//2 3//3\n"
    )
    mesh = warp.load_bp3d(["FJ0001"], tmp_path)["FJ0001"]
    # BodyParts3D x = patient left, y = posterior: RAS R = -x, A = -y
    assert np.allclose(mesh.vertices[0], [-10.0, 20.0, 1500.0])
    assert mesh.faces.tolist() == [[0, 1, 2]]


def test_bone_distances_per_bone():
    target = box([40, 40, 40], [0, 0, 0])
    near = box([40, 40, 40], [0, 0, 1.0])  # 1 mm off the target
    far = box([10, 10, 10], [0, 0, 60])  # nothing of the target near it
    d = warp.bone_distances({"near": near, "far": far}, ["near", "far"], target)
    assert d["near"]["p95"] <= 1.1
    assert d["far"]["p95"] > 30


def test_similarity_fit_two_way_from_the_centred_start():
    mesh = blob()
    truth = similarity(0.9, [4.0, -6.0, 10.0], [12, -7, 5])
    src = sample(mesh, 6000, seed=1)
    dst = sample(moved(mesh, truth), 6000, seed=2)
    init = warp.centred_start(src, dst)  # the default start: centroids matched, sized by RMS radii
    assert np.allclose(init[:3, 3] + init[:3, :3] @ src.mean(0), dst.mean(0))
    T, scale = warp.similarity_fit(src, dst, init=init, symmetric=True)
    assert abs(scale - 0.9) <= 0.005
    assert np.allclose(T[:3, 3], truth[:3, 3], atol=1.0)
