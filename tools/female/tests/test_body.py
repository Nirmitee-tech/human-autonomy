import json
import zipfile

import nibabel as nib
import numpy as np
import pytest
import trimesh

from female import body, inside, own
from shapes import pose

RNG = np.random.default_rng(0)


def test_spread_takes_far_apart_points_and_no_more_than_there_are():
    p = np.r_[np.zeros((50, 3)), [[100.0, 0, 0]], [[0, 100.0, 0]]]
    assert set(body.spread(p, 3)) >= {50, 51}
    assert len(body.spread(p[:2], 9)) <= 2


def test_warp_meets_its_control_points_and_keeps_an_affine_map():
    a = RNG.uniform(-100, 100, (60, 3))
    M = np.diag([1.1, 0.9, 1.0])
    warp = body.Warp(a, a @ M + [5, 0, -3])
    q = RNG.uniform(-150, 150, (40, 3))
    np.testing.assert_allclose(warp(q), q @ M + [5, 0, -3], atol=1e-4)
    b = a + RNG.normal(0, 3, a.shape)
    np.testing.assert_allclose(body.Warp(a, b, 0.0)(a), b, atol=1e-3)
    assert np.abs(body.Warp(a, b)(a) - b).max() < 0.2
    # held loosely, it misses its points rather than bend as sharply
    assert np.abs(body.Warp(a, b, 5.0)(a) - b).max() > 0.5


def test_agree_drops_the_point_that_would_crush_what_lies_between():
    a = np.array([[0.0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0]])
    b = a.copy()
    b[1] = [21.0, 0, 0]  # past its neighbour
    keep = body.agree(a, b, np.array([0, 1, 0, 0]))
    assert keep.sum() < 4 and body.agree(a, a, np.zeros(4, int)).all()
    # the lower rank goes
    keep = body.agree(a[1:3], b[1:3], np.array([0, 1]), rank=np.array([1, 0]))
    assert keep.tolist() == [True, False]


def test_flow_moves_soft_parts_round_a_still_one_without_folding():
    """Soft points pushed 20 mm toward a still wall 30 mm off: what lies between is squeezed, never turned over."""
    g = np.stack(np.meshgrid(*[np.linspace(-60, 60, 7)] * 2), -1).reshape(-1, 2)
    wall = np.c_[g, np.full(len(g), 30.0)]
    near = g[(np.abs(g) < 25).all(1)]
    soft = np.c_[near, np.zeros(len(near))]
    first = body.Warp(np.r_[wall, wall + [0, 0, -90]], np.r_[wall, wall + [0, 0, -90]])
    still = np.r_[wall, wall + [0, 0, -90]]
    warp = body.flow(first, still, soft, soft + [0, 0, 20.0], np.zeros((0, 3)), [])
    np.testing.assert_allclose(warp(wall), wall, atol=0.6)
    line = np.c_[np.zeros((61, 2)), np.linspace(-55, 29, 61)]
    assert (np.diff(warp(line)[:, 2]) > 0).all()
    assert abs(warp(np.zeros((1, 3)))[0, 2] - 20) < 3


def test_write_gives_the_pipeline_the_same_map(tmp_path):
    a = RNG.uniform(-100, 100, (30, 3))
    first, second = body.Warp(a, a + RNG.normal(0, 2, a.shape)), body.Warp(a, a + [1, 2, 3.0])
    frame = np.diag([-1.0, -1, 1, 1])
    frame[0, 3] = -4.0
    body.write(body.Flow([first, second]), {"sha256": "abc", "posed_ras_to_bp3d": frame.tolist()}, tmp_path / "m.zip")
    with zipfile.ZipFile(tmp_path / "m.zip") as z:
        head = json.loads(z.read("map.json"))
        centres = np.frombuffer(z.read("centres.f32"), "<f4").reshape(-1, 3).astype(float)
        weights = np.frombuffer(z.read("weights.f64"), "<f8").reshape(-1, 3)
        assert z.read("skeleton.sha256") == b"abc"
    # Followed as the pipeline does (female-map.ts), in BodyParts3D's frame, it is the map in hers.
    p = RNG.uniform(-80, 80, (20, 3))
    q, c, w = p * [-1, -1, 1], 0, 0
    for m in head["maps"]:
        n = m["centres"]
        C, W, A = centres[c : c + n], weights[w : w + n], weights[w + n : w + n + 4]
        c, w = c + n, w + n + 4
        x = (q - m["centre"]) / m["size"]
        q = q - np.linalg.norm(x[:, None] - C[None], axis=2) @ W + np.c_[np.ones(len(x)), x] @ A
    want = second(first(p)) @ frame[:3, :3].T + frame[:3, 3]
    np.testing.assert_allclose(q + head["shift"], want, atol=1e-3)
    assert c == len(centres) and w == len(weights)


def test_push_out_moves_only_what_is_in_the_hull_and_off_it():
    hull = trimesh.creation.box((20, 20, 20))
    p = np.array([[9.0, 0, 0], [0, 0, 30], [0, -9.5, 0]])
    hit, out = inside.push_out(p, hull, by=1.5)
    assert hit.tolist() == [True, False, True]
    np.testing.assert_allclose(out, [[11.5, 0, 0], [0, 0, 30], [0, -11.5, 0]], atol=1e-5)
    index, to = inside.clear(p, [hull])
    assert sorted(index) == [0, 2] and len(to) == 2


def test_surface_keeps_the_largest_piece_in_millimetres():
    mask = np.zeros((40, 40, 40), np.uint8)
    mask[8:24, 8:24, 8:24] = 1
    mask[34:36, 34:36, 34:36] = 1
    affine = np.diag([2.0, 2, 2, 1])
    affine[:3, 3] = [-10, 0, 5]
    m = inside.surface(mask, affine)
    np.testing.assert_allclose(m.vertices.mean(0), np.array([15.5] * 3) * 2 + [-10, 0, 5], atol=1.0)
    assert np.ptp(m.vertices, 0).max() < 36 and 20_000 < abs(m.volume) < 33_000


def test_outside_drops_the_walls_between_two_joined_boxes():
    a = trimesh.creation.box((20, 20, 20)).subdivide_to_size(6)
    b = a.copy()
    b.apply_transform(pose([16.0, 0, 0]))  # they overlap: each has a wall in the other
    both = trimesh.util.concatenate([a, b])
    n = len(both.faces)
    m = own.outside(both)
    x = m.triangles_center[:, 0]
    assert len(m.faces) < n
    walls = (np.abs(m.face_normals[:, 0]) > 0.9) & (x > 0) & (x < 16) & (np.abs(m.triangles_center[:, 1:]) < 8).all(1)
    assert not walls.any()


def test_her_own_parts_are_named_once_and_never_his():
    ids = [i for _, i, *_ in own.PARTS]
    assert len(set(ids)) == len(ids) == 18
    assert {layer for layer, *_ in own.PARTS} == {"organs", "arteries", "veins"}
    assert set(own.LOBES) <= set(ids) and set(own.WOMB) <= set(ids)


def test_load_names_the_part_the_file_lacks(tmp_path):
    scene = trimesh.Scene()
    scene.add_geometry(trimesh.creation.box(), node_name="VH_F_other", geom_name="g")
    scene.export(tmp_path / "x.glb")
    with pytest.raises(own.OwnError, match="has no node for"):
        own.load(tmp_path / "x.glb", lambda p: p)


def drum(radius: float, height: float = 400.0) -> trimesh.Trimesh:
    """A closed upright drum of fine triangles, its middle at the origin."""
    m = trimesh.creation.cylinder(radius=radius, height=height, sections=90)
    return m.subdivide_to_size(14)


def test_a_wide_belly_is_met_at_the_same_angle_from_its_middle():
    """His slim belly, carried by the bones, ends far under hers and turned to one side: its midline still meets hers,
    and its left and right go equally far round."""
    his, hers = drum(90.0), drum(190.0)
    turn = pose([0, 0, 0], (0, 0, 9))
    line = np.array([[0.0, 0, -200], [0, 0, 200]])
    slim, wide = body.Trunk(line, line + [0, 90, 0]), body.Trunk(line, line + [0, 190, 0])
    carried = body._apply(np.asarray(his.vertices), turn)
    start = body.belly(np.asarray(his.vertices), carried, np.full(len(his.vertices), 80.0), slim, wide, np.asarray(hers.vertices))
    a, b, na, nb = body.skin_pairs(his, hers, lambda p: body._apply(p, turn), start)
    side = np.abs(a[:, 2]) < 150
    was, now = (np.degrees(np.arctan2(p[side][:, 0], p[side][:, 1])) for p in (a, b))
    front = np.abs(was) < 70
    assert front.sum() > 100
    assert np.abs(now - was)[front].max() < 3
    assert np.abs(np.linalg.norm(b[side][:, :2], axis=1) - 190).max() < 2


def test_belly_leaves_what_lies_near_a_bone_or_behind_where_the_bones_carry_it():
    line = np.array([[0.0, 0, -200], [0, 0, 200]])
    trunk = body.Trunk(line, line + [0, 90, 0])
    p = np.array([[0.0, 90, 0], [0, -90, 0], [0, 90, 0], [0, 90, 390]])
    out = body.belly(p, p + 1.0, np.array([20.0, 80, 80, 80]), trunk, trunk, np.asarray(drum(190.0).vertices))
    np.testing.assert_allclose(out[[0, 1, 3]], p[[0, 1, 3]] + 1.0)  # by a bone, behind, and above the trunk
    np.testing.assert_allclose(out[2, :2], [0, 190], atol=3)


def test_his_wall_is_found_between_the_corners_of_large_triangles():
    sheet = trimesh.Trimesh([[-200.0, 50, -200], [200, 50, -200], [200, 50, 200], [-200, 50, 200]], [[0, 1, 2], [0, 2, 3]])
    skin = np.array([[0.0, 80, 0], [40, 80, -60]])
    inward = np.tile([0.0, -1, 0], (2, 1))
    assert np.isnan(inside.his_wall(skin, inward, np.asarray(sheet.vertices))).all()
    np.testing.assert_allclose(inside.his_wall(skin, inward, inside.cover([sheet])), skin * [1, 0, 1] + [0, 50, 0], atol=1e-6)


def test_her_wall_is_found_under_the_scans_own_skin_however_far_that_lies_under_the_models(tmp_path):
    """The model's belly stands 36 mm further out than the scan's, over 40 mm of fat and a wall 6 mm thick."""
    hu = np.full((60, 160, 60), -1000.0, np.float32)
    hu[:, :110] = -100  # fat, its skin at y = 110
    hu[:, 64:70] = 40
    nib.save(nib.Nifti1Image(hu, np.eye(4)), tmp_path / "ct.nii.gz")
    skin = np.array([[30.0, 146, 30], [20, 146, 40]])
    at = inside.her_wall(skin, np.tile([0.0, -1, 0], (2, 1)), tmp_path / "ct.nii.gz", lambda p: p, lambda p: p)
    np.testing.assert_allclose(at, skin * [1, 0, 1] + [0, 69, 0], atol=1.5)


def test_skin_pairs_come_from_all_over_a_coarse_two_layered_skin_and_only_its_outside():
    outer, inner = drum(120.0), drum(116.0)
    inner.invert()
    his = trimesh.util.concatenate([outer, inner])
    a, *_ = body.skin_pairs(his, drum(125.0), lambda p: p)
    r = np.linalg.norm(a[:, :2], axis=1)
    side = np.abs(a[:, 2]) < 190
    assert (r[side] > 118).all()
    free = np.asarray(outer.vertices)[np.abs(outer.vertices[:, 2]) < 190]
    assert body.cKDTree(a).query(free)[0].max() < 25


def test_a_round_wall_stays_round_where_the_skin_stands_further_off():
    """Her wall lies 160 mm from her spine all round; her skin 10 mm off it at her side, 60 mm at the front."""
    line = np.array([[0.0, 0, -200], [0, 0, 200]])
    trunk = body.Trunk(line, line + [0, 90, 0])
    angle, z = (g.ravel() for g in np.meshgrid(np.radians(np.arange(-90, 91, 4)), np.arange(-60, 61, 12.0)))
    skin = trunk.point(angle, 170 + 50 * (np.abs(angle) < 0.8), z)
    inward = trunk.inward(skin)
    np.testing.assert_allclose(skin + (trunk.round(skin)[1] - 160)[:, None] * inward, trunk.point(angle, np.full(len(z), 160.0), z), atol=1e-9)
    found = trunk.point(angle, np.full(len(z), 160.0), z)
    found[np.random.default_rng(0).random(len(z)) < 0.5] = np.nan
    at = inside.even(found, skin, inward, 45.0, trunk)
    ok = np.isfinite(at).all(1)
    assert ok.mean() > 0.9  # a corner has too few round it
    np.testing.assert_allclose(trunk.round(at[ok])[1], 160, atol=1e-6)
    np.testing.assert_allclose(trunk.round(at[ok])[0], angle[ok], atol=1e-9)


def test_bowel_behind_a_thin_stretch_of_wall_is_not_the_wall():
    """Over most of a 60 mm wide stretch only the bowel, 35 mm further in, was found."""
    line = np.array([[0.0, 0, -200], [0, 0, 200]])
    trunk = body.Trunk(line, line + [0, 90, 0])
    angle, z = (g.ravel() for g in np.meshgrid(np.radians(np.arange(-90, 91, 4)), np.arange(-60, 61, 12.0)))
    skin = trunk.point(angle, np.full(len(z), 190.0), z)
    thin = (np.hypot(angle * 160, z) < 30) & (np.random.default_rng(1).random(len(z)) < 0.65)
    at = inside.even(trunk.point(angle, np.where(thin, 125.0, 160.0), z), skin, trunk.inward(skin), 45.0, trunk)
    np.testing.assert_allclose(trunk.round(at)[1], 160, atol=1e-6)


def test_off_bone_tells_a_gland_before_the_ribs_and_a_muscle_pressed_onto_them():
    ribs = np.c_[np.arange(0, 100, 5.0), np.zeros(20), np.zeros(20)]
    his = np.array([[20.0, 8, 0], [40, 8, 0], [60, 8, 0], [50, 90, 0], [80, 8, 0]])  # the fourth far from any bone
    hers = np.array([[20.0, 10, 0], [40, 45, 0], [np.nan] * 3, [50, 140, 0], [80, 1, 0]])
    np.testing.assert_allclose(inside.off_bone(his, hers, ribs, ribs), [2, 37, 0, 0, -7])
