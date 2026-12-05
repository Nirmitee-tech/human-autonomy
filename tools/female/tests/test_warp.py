import numpy as np
import trimesh
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from female import warp


def _sample(mesh, n, seed):
    return np.asarray(trimesh.sample.sample_surface(mesh, n, seed=seed)[0])


def _blob():
    """A closed, asymmetric surface (squashed sphere with a bump) so that scale and rotation are well determined."""
    m = trimesh.creation.icosphere(subdivisions=4, radius=30)
    v = m.vertices * [1.5, 1.0, 0.7]
    p0 = np.array([30.0, 20.0, 12.0])
    v = v + 12 * np.exp(-((v - p0) ** 2).sum(1) / (2 * 12**2))[:, None] * p0 / np.linalg.norm(p0)
    return trimesh.Trimesh(v, m.faces, process=False)


def _similarity(scale, rotvec_deg, shift):
    T = np.eye(4)
    T[:3, :3] = scale * Rotation.from_rotvec(np.deg2rad(rotvec_deg)).as_matrix()
    T[:3, 3] = shift
    return T


def _moved(mesh, T):
    out = mesh.copy()
    out.apply_transform(T)
    return out


def test_similarity_fit():
    mesh = _blob()
    axis = np.array([1.0, 2.0, 3.0]) / np.sqrt(14)
    truth = _similarity(0.9, 8 * axis, [12, -7, 5])
    src = _sample(mesh, 6000, seed=1)
    dst = _sample(_moved(mesh, truth), 6000, seed=2)  # sampled apart: no point pairs to lean on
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
    target = cKDTree(_sample(bent, 60000, seed=3))
    before = target.query(_sample(cyl, 20000, seed=4))[0]
    assert np.percentile(before, 95) > 5  # the bend is real

    f = warp.nonrigid_fit(_sample(cyl, 6000, seed=1), _sample(bent, 6000, seed=2))
    moved = trimesh.Trimesh(f(cyl.vertices), cyl.faces, process=False)
    after = target.query(_sample(moved, 20000, seed=4))[0]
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


def _box(extents, centre):
    b = trimesh.creation.box(extents).subdivide_to_size(max_edge=6, max_iter=10)
    b.apply_translation(centre)
    return b


def test_warp_group_keeps_parts_separate():
    parts = {"left": _box([40, 30, 30], [-20, 0, 0]), "right": _box([40, 30, 30], [20, 0, 0])}  # touching at x = 0
    before = {k: m.vertices.copy() for k, m in parts.items()}
    truth = _similarity(0.95, [0, 0, 6], [5, -3, 2])
    target = _moved(trimesh.util.concatenate(list(parts.values())), truth)
    out, report = warp.warp_group(parts, target)
    assert sorted(out) == ["left", "right"]
    for key, mesh in parts.items():
        assert np.array_equal(out[key].faces, mesh.faces)  # no triangle lost or reordered
        assert len(out[key].vertices) == len(mesh.vertices)
        assert np.array_equal(mesh.vertices, before[key])  # inputs untouched
        expect = before[key] @ truth[:3, :3].T + truth[:3, 3]
        assert np.abs(out[key].vertices - expect).max() < 1.5
    assert report["triangles"] == {k: len(m.faces) for k, m in parts.items()}
    assert report["gate"]["passed"]


def _head():
    """A cranium blob, a jaw bar hinged under its front, a tooth on the jaw and a small hyoid below."""
    cranium = _blob()
    cranium.apply_transform(_similarity(1.6, [0, 0, 0], [0, 0, 0]))
    jaw = _box([60, 70, 12], [0, 15, -45])
    tooth = _box([6, 6, 10], [0, 45, -34])
    hyoid = trimesh.creation.icosphere(subdivisions=2, radius=6)
    hyoid.apply_translation([0, 10, -80])
    return {"cranium": cranium, "jaw": jaw, "tooth": tooth, "hyoid": hyoid}


def _opening(hinge, deg):
    T = np.eye(4)
    T[:3, :3] = Rotation.from_euler("x", deg, degrees=True).as_matrix()
    T[:3, 3] = hinge - T[:3, :3] @ hinge
    return T


def test_warp_group_fits_an_open_jaw_on_its_own():
    parts = _head()
    opening = _opening(np.array([0, -20, -39.0]), -25)  # about the jaw's top back edge
    truth = _similarity(0.92, [3, -2, 4], [4, -6, 3])
    # the target: cranium and an opened jaw (with its tooth); the hyoid is not part of it
    target = trimesh.util.concatenate(
        [
            _moved(parts["cranium"], truth),
            _moved(parts["jaw"], truth @ opening),
            _moved(parts["tooth"], truth @ opening),
        ]
    )
    out, report = warp.warp_group(parts, target, fit=["cranium", "jaw"], jaw=["jaw", "tooth"])
    assert abs(report["jaw"]["rotation_deg"] - 25) < 2
    truths = {k: _moved(m, truth @ opening if k in ("jaw", "tooth") else truth) for k, m in parts.items()}
    for key in ("cranium", "jaw", "tooth"):  # in the target's pose: the jaw open, the rest at the female's size
        # surface fitting lets vertices slide along the surface, so judge the surface and the place, not vertex pairs
        off = cKDTree(_sample(truths[key], 200000, seed=5)).query(out[key].vertices)[0]
        assert np.percentile(off, 95) < 1.0, key
        assert np.linalg.norm(out[key].vertices.mean(0) - truths[key].vertices.mean(0)) < 1.5, key
    # the hyoid has nothing to fit: it rides the cranium's fit, 80 mm away from it
    assert np.linalg.norm(out["hyoid"].vertices.mean(0) - truths["hyoid"].vertices.mean(0)) < 2.0
    assert report["gate"]["passed"]


def _bite():
    """A cranium block with an upper tooth, and a mandible (body and two rami) whose lower tooth stops 0.3 mm short
    of the upper one."""
    mandible = trimesh.util.concatenate(
        [_box([60, 70, 10], [0, 15, -30]), _box([6, 6, 22], [27, -17, -14]), _box([6, 6, 22], [-27, -17, -14])]
    )
    return {
        "cranium": _box([80, 90, 40], [0, 10, 20]),
        "upper": _box([6, 6, 10], [0, 45, -5]),
        "mandible": mandible,
        "lower": _box([6, 6, 14.5], [0, 45, -17.55]),
    }


def test_close_jaw_turns_until_the_teeth_meet():
    parts = _bite()
    axis, pivot = warp._hinge_axis(warp._sample(parts["mandible"], warp.FIT_SAMPLES), np.eye(3))
    turn = Rotation.from_rotvec(np.deg2rad(20) * axis)
    if turn.apply(parts["lower"].vertices - pivot)[:, 2].mean() + pivot[2] > parts["lower"].vertices[:, 2].mean():
        turn = turn.inv()  # open, not shut
    opened = dict(parts)
    for key in ("mandible", "lower"):
        opened[key] = trimesh.Trimesh(turn.apply(parts[key].vertices - pivot) + pivot, parts[key].faces, process=False)
    out, report = warp.close_jaw(opened, ["mandible", "lower"], ["lower"], ["upper"])
    assert abs(report["closing_deg"] - 20) < 0.5
    # the condyles are found on the open jaw, so the axis differs a little from the one it was opened about
    assert np.abs(out["lower"].vertices - parts["lower"].vertices).max() < 1.5
    assert out["cranium"] is opened["cranium"] and out["upper"] is opened["upper"]


def test_outer_points_skip_hidden_surfaces():
    shell = _sample(trimesh.creation.icosphere(subdivisions=4, radius=40), 40000, seed=1)
    core = _sample(trimesh.creation.icosphere(subdivisions=4, radius=25), 15000, seed=2)
    seen = warp.outer_points(np.vstack([shell, core]))
    assert seen[: len(shell)].mean() > 0.99
    assert not seen[len(shell) :].any()


def test_outer_points_skip_what_shows_through_a_hole():
    """A hollow ball with a small hole at the bottom, like a vault and its foramen magnum."""
    outside = trimesh.creation.icosphere(subdivisions=5, radius=40)
    inside = trimesh.creation.icosphere(subdivisions=5, radius=36)
    pts = np.vstack([_sample(outside, 60000, seed=1), _sample(inside, 50000, seed=2)])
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


def test_skull_parts_cover_the_bone_table():
    parts = warp.skull_parts()
    regions = [p["region"] for p in parts.values()]
    assert (regions.count("Skull"), regions.count("Teeth"), regions.count("Neck")) == (22, 28, 1)
    assert all(p["ids"] == [key] for key, p in parts.items())  # each key is one BodyParts3D file
    jaw = warp.jaw_keys(parts)
    assert len(jaw) == 1 + 14  # the mandible and the lower teeth
