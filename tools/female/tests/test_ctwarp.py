import numpy as np
import pytest
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from shapes import ct_grid, sample, voxel_centres

from female import ctwarp, export, skull, warp
from female.ctbones import surface


def _voxelised(inside, lo, hi, seed=0):
    """A CT bone's surface as the ctbones step makes it: the voxels of the grid over lo..hi that `inside` holds (RAS
    mm), the boundary roughened (a random third of the voxels on either side of it flipped), meshed by
    `ctbones.surface` (marching cubes on the blurred mask, then Taubin smoothing)."""
    shape, affine = ct_grid(lo, hi)
    mask = inside(voxel_centres(shape, affine)).reshape(shape)
    edge = ndimage.binary_dilation(mask) & ~ndimage.binary_erosion(mask)
    flip = edge & (np.random.default_rng(seed).random(shape) < 1 / 3)
    mask = ndimage.binary_opening(mask ^ flip)  # no loose single voxels
    return surface(mask, affine)


def _capsule_inside(points, half=40.0, a=12.0, b=9.0):
    """A capsule along z (segment -half..half) whose cross-section is an ellipse (semi-axes a along x, b along y)."""
    p = np.asarray(points, float)
    z = np.clip(p[:, 2], -half, half)
    return (p[:, 0] / a) ** 2 + (p[:, 1] / b) ** 2 + ((p[:, 2] - z) / b) ** 2 <= 1


@pytest.mark.slow
def test_warp_bone_lays_a_smooth_template_on_a_rough_ct_bone():
    """The template (a smooth round capsule, smaller than hers and elsewhere) bent onto a voxelised, noisy capsule of
    another shape: it lies on her surface, is smoother than it and the warp neither folds nor balloons."""
    target = _voxelised(_capsule_inside, [-16, -13, -56], [16, 13, 56])
    template = trimesh.creation.capsule(height=60.0, radius=8.0, count=[48, 48])
    template.apply_translation([30.0, -20.0, 15.0])
    warped, report = ctwarp.warp_bone(template, target, n_max=1500)
    assert np.array_equal(warped.faces, template.faces) and len(warped.vertices) == len(template.vertices)
    d = cKDTree(sample(target, 60000, seed=7)).query(sample(warped, 20000, seed=8))[0]
    assert np.percentile(d, 95) <= 1.0, np.percentile(d, 95)
    assert report["distance_mm"]["bone_to_her"]["p95"] <= 1.0
    assert report["distance_mm"]["her_to_bone"]["p95"] <= 1.0
    smooth, rough = np.median(ctwarp.roughness(warped)), np.median(ctwarp.roughness(target))
    assert smooth < rough, (smooth, rough)
    assert report["roughness_deg"]["median"] == pytest.approx(smooth, abs=0.01)
    lo, hi = report["jacobian"]["min"], report["jacobian"]["max"]
    assert 0.5 <= lo and hi <= 2.0, (lo, hi)
    assert report["setting"] in [dict(zip(("beta_mm", "lambda", "passes"), s)) for s in ctwarp.SETTINGS]
    assert report["gate"]["passed"], report["tried"]


def _arc(radius, length, centre):
    """t in 0..1 -> a point on the circle of `radius` about `centre` (in the xy plane), the arc `length` mm long and
    centred on the +y side of the circle."""
    span = length / radius

    def at(t):
        a = np.pi / 2 + span * (t - 0.5)
        return np.asarray(centre, float) + radius * np.array([np.cos(a), np.sin(a), 0.0])

    return at


def _tube_inside(path, radius, samples=2000):
    centre = np.array([path(t) for t in np.linspace(0, 1, samples)])
    tree = cKDTree(centre)
    return lambda p: tree.query(p)[0] <= radius


def _centreline_error(mesh, centre, radius, ends=0.1):
    """How far `mesh`'s centreline strays from the circle of `radius` about `centre` (in its xy plane): the surface
    sampled, cut into wedges by angle about `centre` (the outer `ends` of the angular span left out, the tube's
    rounded caps), each wedge's centroid measured off the circle (in-plane and out of it). The largest, in mm."""
    p = sample(mesh, 40000, seed=9) - centre
    a = np.arctan2(p[:, 1], p[:, 0])
    lo, hi = np.percentile(a, [100 * ends, 100 * (1 - ends)])
    bins = np.linspace(lo, hi, 25)
    worst = 0.0
    for b0, b1 in zip(bins[:-1], bins[1:]):
        c = p[(a >= b0) & (a < b1)].mean(0)
        worst = max(worst, float(np.hypot(np.hypot(c[0], c[1]) - radius, c[2])))
    return worst


@pytest.mark.slow
def test_warp_bone_keeps_her_rib_curvature():
    """A thin curved "rib": the template bends less than hers (radius 300 mm against her 100, both 220 mm long). The
    warped rib follows her curvature, not the template's."""
    her_centre = np.array([0.0, -100.0, 0.0])
    path = _arc(100.0, 220.0, her_centre)
    target = _voxelised(_tube_inside(path, 5.0), [-110, -40, -9], [110, 9, 9])
    his = _arc(300.0, 220.0, [0.0, -300.0, 0.0])
    template = _tube_mesh(np.array([his(t) for t in np.linspace(0, 1, 120)]), 6.0)
    assert _centreline_error(template, [0.0, -300.0, 0.0], 300.0) < 0.5  # the template is its own arc
    S, _ = warp.similarity_fit(sample(template, 8000, seed=1), sample(target, 8000, seed=2), symmetric=True)
    placed = trimesh.Trimesh(warp._apply(template.vertices, S), template.faces, process=False)
    assert _centreline_error(placed, her_centre, 100.0) > 4.0  # a similarity alone keeps his curvature
    warped, report = ctwarp.warp_bone(template, target, n_max=1500)
    assert _centreline_error(warped, her_centre, 100.0) <= 1.0
    assert report["distance_mm"]["bone_to_her"]["p95"] <= 1.0
    assert report["gate"]["passed"], report["tried"]


def _tube_mesh(curve, radius, sections=24):
    """A closed tube of `radius` along the polyline `curve` (capped flat at both ends)."""
    tangent = np.gradient(curve, axis=0)
    tangent /= np.linalg.norm(tangent, axis=1)[:, None]
    side = np.cross(tangent, [0.0, 0.0, 1.0])
    side /= np.linalg.norm(side, axis=1)[:, None]
    up = np.cross(side, tangent)
    a = np.linspace(0, 2 * np.pi, sections, endpoint=False)
    across = np.cos(a)[None, :, None] * side[:, None, :] + np.sin(a)[None, :, None] * up[:, None, :]
    ring = curve[:, None, :] + radius * across
    n = len(curve)
    v = np.vstack([ring.reshape(-1, 3), curve[[0, -1]]])
    faces = []
    for i in range(n - 1):
        for j in range(sections):
            a0, a1 = i * sections + j, i * sections + (j + 1) % sections
            faces += [[a0, a0 + sections, a1], [a1, a0 + sections, a1 + sections]]
    first, last = len(v) - 2, len(v) - 1
    k = (n - 1) * sections
    for j in range(sections):
        faces += [[first, (j + 1) % sections, j], [last, k + j, k + (j + 1) % sections]]
    mesh = trimesh.Trimesh(v, np.array(faces), process=False)
    trimesh.repair.fix_normals(mesh)
    return mesh


def test_roughness_is_the_angle_to_the_neighbours_mean_normal():
    """Per vertex, the angle between its normal and the mean of its 1-ring neighbours' normals: zero on a flat sheet,
    near zero on a fine sphere (its neighbours tilt alike all round), large on a jagged one."""
    sphere = trimesh.creation.icosphere(subdivisions=4, radius=20)
    r = ctwarp.roughness(sphere)
    assert r.shape == (len(sphere.vertices),)
    assert np.median(r) < 0.5
    jagged = sphere.copy()
    jagged.vertices *= (1 + 0.05 * np.random.default_rng(0).standard_normal(len(sphere.vertices)))[:, None]
    assert np.median(ctwarp.roughness(jagged)) > 5.0
    flat = trimesh.creation.box([40, 40, 1]).subdivide_to_size(2.0, max_iter=10)
    top = flat.vertices[:, 2] > 0.4
    inner = top & (np.abs(flat.vertices[:, :2]) < 15).all(1)
    assert np.allclose(ctwarp.roughness(flat)[inner], 0, atol=1e-6)


def test_warp_bone_takes_the_least_stiff_setting_that_passes(monkeypatch):
    """SETTINGS run from the least stiff, and the first whose result passes every gate is kept: here the first two
    crush or stretch too far (Jacobian out of range), the third passes. Each tried setting's numbers are recorded."""
    tried = []
    jacobians = iter([(0.2, 1.2), (0.9, 2.7), (0.8, 1.6), (0.9, 1.1)])

    def fake(meshes, target, placed, beta, lam, passes, n_max):
        tried.append((beta, lam, passes))
        lo, hi = next(jacobians)
        return {"bone": meshes["bone"].copy()}, {"jacobian": {"min": lo, "max": hi}, "nonrigid": {}}

    monkeypatch.setattr(ctwarp.warp, "warp_group", fake)
    bone = trimesh.creation.icosphere(subdivisions=3, radius=10)
    _, report = ctwarp.warp_bone(bone, bone.copy(), n_max=200)
    assert tried == list(ctwarp.SETTINGS[:3])
    assert report["setting"] == dict(zip(("beta_mm", "lambda", "passes"), ctwarp.SETTINGS[2]))
    assert [t["jacobian"] for t in report["tried"]] == [[0.2, 1.2], [0.9, 2.7], [0.8, 1.6]]
    assert [t["failed"] for t in report["tried"]] == [["Jacobian range"], ["Jacobian range"], []]
    assert report["jacobian"] == {"min": 0.8, "max": 1.6} and report["gate"]["passed"]


def _report(p95=1.0, back=1.0, rough=2.0, jac=(0.8, 1.5)):
    return {
        "distance_mm": {"bone_to_her": {"p95": p95}, "her_to_bone": {"p95": back}},
        "roughness_deg": {"median": rough},
        "jacobian": {"min": jac[0], "max": jac[1]},
    }


def _gate(key, accepted=None, **kw):
    return ctwarp.gate(_report(**kw), ctwarp.p95_limit(key), accepted)


def test_gate_limits():
    """p95 both ways at most 2.5 mm (a scapula 3.0: its blade is thin), roughness median at most 5 degrees, the
    Jacobian within ctwarp's own range, [0.3, 2.5] (ruling S2); the skull keeps its [0.5, 2]."""
    assert ctwarp.JACOBIAN_RANGE == (0.3, 2.5) and skull.JACOBIAN_RANGE == (0.5, 2.0)
    assert _gate("rib_left_3")["passed"]
    assert not _gate("rib_left_3", p95=2.6)["passed"]
    assert _gate("scapula_right", p95=2.9, back=2.9)["passed"]
    assert _gate("scapula_right", p95=3.1)["failed"] == ["bone to her p95"]
    assert _gate("humerus_left", back=2.6)["failed"] == ["her to bone p95"]
    assert _gate("clavicula_left", rough=5.1)["failed"] == ["roughness median"]
    assert _gate("rib_right_10", jac=(0.35, 1.0))["passed"] and _gate("rib_right_1", jac=(0.9, 2.25))["passed"]
    assert _gate("clavicula_left", jac=(0.29, 1.0))["failed"] == ["Jacobian range"]
    assert _gate("clavicula_left", jac=(0.9, 2.51))["failed"] == ["Jacobian range"]


def test_p95_exceptions_are_named_per_bone(rows):
    """Rulings S3 and S4: the left scapula (VF0004) at its measured 4.393 mm and the left first rib (VF0015) at 2.596 mm,
    each a named exception with its value and reason. An exception excuses only its own bone, only up to its value,
    and only the bone to her p95: an unlisted scapula at 4.4 mm still fails, and so does a listed one whose coverage
    (her to bone) misses the common limit."""
    by_id = {r.file_id: r for r in rows}
    assert {fid: by_id[fid].name for fid in ctwarp.P95_EXCEPTIONS} == {
        "VF0004": "Left scapula",
        "VF0015": "Left first rib",
    }
    scapula, rib = ctwarp.P95_EXCEPTIONS["VF0004"], ctwarp.P95_EXCEPTIONS["VF0015"]
    assert (scapula.p95_mm, scapula.measured_mm, rib.p95_mm, rib.measured_mm) == (4.4, 4.393, 2.6, 2.596)
    assert all(a.measured_mm <= a.p95_mm and a.reason for a in ctwarp.P95_EXCEPTIONS.values())
    assert _gate("scapula_right", p95=4.4)["failed"] == ["bone to her p95"]  # unlisted: the common scapula limit
    assert _gate("scapula_left", p95=4.4)["failed"] == ["bone to her p95"]  # same bone, but no exception given
    passed = _gate("scapula_left", scapula, p95=4.393, back=1.9)
    assert passed["passed"] and passed["bone_to_her_limit_mm"] == 4.4 and passed["exception"]["measured_mm"] == 4.393
    assert _gate("scapula_left", scapula, p95=4.45)["failed"] == ["bone to her p95"]
    assert _gate("scapula_left", scapula, p95=4.393, back=3.1)["failed"] == ["her to bone p95"]
    assert _gate("rib_left_1", rib, p95=2.596)["passed"] and not _gate("rib_left_1", p95=2.596)["passed"]
    assert not _gate("rib_right_1", None, p95=2.596)["passed"]


@pytest.fixture(scope="module")
def rows():
    return export.load_bones()


def test_target_keys_of_the_warped_bones(rows):
    """The 30 bones ctwarp makes (24 ribs, the clavicles, scapulae and humeri) are template rows; each is warped onto
    the ctbones step's mesh of the same bone (the right humerus: her left, mirrored, R7)."""
    made = {r.name: ctwarp.target_key(r.name) for r in rows if ctwarp.target_key(r.name)}
    assert len(made) == 30
    assert made["Right fifth rib"] == "rib_right_5" and made["Left twelfth rib"] == "rib_left_12"
    assert made["Left clavicle"] == "clavicula_left" and made["Right scapula"] == "scapula_right"
    assert made["Right humerus"] == "humerus_right"
    expected = {f"rib_{s}_{k}" for s in ("left", "right") for k in range(1, 13)}
    expected |= {f"{b}_{s}" for b in ("clavicula", "scapula", "humerus") for s in ("left", "right")}
    assert set(made.values()) == expected
    for r in rows:
        if r.name in made:
            assert (r.source, r.method, r.dataset, r.licence) == (
                "template", "template-fit", "BodyParts3D 4.0", "CC BY 4.0",
            ), r
            assert r.source_key.split() == list(r.male_ids)
    assert ctwarp.target_key("Right first costal cartilage") is None
    assert ctwarp.target_key("Right radius") is None


def test_warped_and_cartilage_rows_route_to_their_steps(tmp_path, rows):
    """The warped bones are read from ctwarp/, every costal cartilage (1-7 of each side) from thorax/, each as
    `<male file ID>.ply`."""
    routed = {r.name: export.source_path(r, tmp_path) for r in rows}
    for r in rows:
        if ctwarp.target_key(r.name):
            assert routed[r.name] == tmp_path / "ctwarp" / f"{r.source_key}.ply", r
        elif "costal cartilage" in r.name:
            assert routed[r.name] == tmp_path / "thorax" / f"{r.source_key}.ply", r
    assert sum(p.parent.name == "ctwarp" for p in routed.values()) == 30
    assert sum(p.parent.name == "thorax" for p in routed.values()) == 14
