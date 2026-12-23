import numpy as np
import pytest
import trimesh

from female import skin
from female.skin import BODY, LOWER_ARM
from shapes import pose


def rod(length=200.0, radius=20.0):
    """A closed rod along z, its triangles about 6 mm wide."""
    m = trimesh.creation.cylinder(radius=radius, height=length, sections=32).subdivide_to_size(6, max_iter=10)
    m.merge_vertices()
    return m


def test_turn_is_the_smallest_rotation_between_two_directions():
    R = skin.turn([0, 0, 2], [0, 3, 0])
    np.testing.assert_allclose(R @ [0, 0, 1], [0, 1, 0], atol=1e-12)
    np.testing.assert_allclose(R @ [1, 0, 0], [1, 0, 0], atol=1e-12)  # the axis stays
    with pytest.raises(ValueError, match="opposite"):
        skin.turn([0, 0, 1], [0, 0, -1])


def test_about_takes_one_point_to_the_other():
    T = skin.about(skin.turn([1, 0, 0], [0, 1, 0]), np.array([5.0, 0, 0]), np.array([1.0, 2, 3]))
    np.testing.assert_allclose(T @ [5, 0, 0, 1], [1, 2, 3, 1], atol=1e-12)


def test_diffuse_keeps_a_constant_and_smooths_a_step():
    m = rod()
    n = len(m.vertices)
    np.testing.assert_allclose(skin.diffuse(m, np.full((n, 1), 7.0), np.full(n, 20.0)), 7.0, atol=1e-6)
    z = m.vertices[:, 2]
    out = skin.diffuse(m, (z > 0).astype(float)[:, None], np.full(n, 20.0))[:, 0]
    assert out[z < -80].max() < 0.05 and out[z > 80].min() > 0.95
    assert 0.2 < out[np.abs(z) < 5].mean() < 0.8


def test_along_measures_by_arc_length():
    line = np.array([[0.0, 0, 0], [10, 0, 0], [10, 10, 0]])
    np.testing.assert_allclose(skin.along(line, np.array([5.0, 15.0])), [[5, 0, 0], [10, 5, 0]])


def test_carry_moves_each_end_with_its_own_bone():
    m = rod()
    still, lifted = np.eye(4), pose([0.0, 30, 0])
    bones = [np.c_[np.zeros((40, 2)), np.linspace(a, b, 40)] for a, b in ((-100, -5), (5, 100))]
    out, owner = skin.carry(m, [("finger", bones[0], still, 0.0), ("finger", bones[1], lifted, 0.0)])
    z = m.vertices[:, 2]
    assert set(owner[z < -10]) == {0} and set(owner[z > 10]) == {1}
    moved = (out - m.vertices)[:, 1]
    np.testing.assert_allclose(moved[z < -60], 0, atol=0.5)
    np.testing.assert_allclose(moved[z > 60], 30, atol=0.5)


def test_winding_and_depth_tell_inside_from_outside():
    m = trimesh.creation.icosphere(subdivisions=4, radius=50)
    points = np.array([[0, 0, 0], [40.0, 0, 0], [60.0, 0, 0]])
    np.testing.assert_allclose(skin.winding(points, np.asarray(m.triangles)), [1, 1, 0], atol=1e-6)
    np.testing.assert_allclose(skin.depth(m, points[1:])[0], [10, -10], atol=0.5)


@pytest.mark.parametrize(
    ("name", "lower"),
    [
        ("Left radius", True),
        ("Distal phalanx of left index finger", True),
        ("Right scaphoid", True),
        ("Right trapezium", True),
        ("Left humerus", False),
        ("Distal phalanx of right big toe", False),
        ("Third metatarsal bone of left foot", False),
    ],
)
def test_the_lower_arm_is_the_forearm_and_hand(name, lower):
    assert skin.is_lower_arm(name) is lower


def test_ease_out_covers_a_bone_that_pokes_through_and_leaves_the_far_side():
    m = trimesh.creation.icosphere(subdivisions=5, radius=50)
    part = np.full(len(m.vertices), BODY)
    bone = np.c_[np.linspace(0, 52, 60), np.zeros((60, 2))]
    out = skin.ease_out(m, part, {"Left femur": bone})
    assert out.is_watertight
    assert skin.depth(out, bone)[0].min() > skin.MARGIN - 0.5
    far = m.vertices[:, 0] < -20
    np.testing.assert_allclose(out.vertices[far], m.vertices[far], atol=0.05)


def test_ease_apart_presses_the_body_in_and_leaves_the_hand():
    body = trimesh.creation.icosphere(subdivisions=5, radius=60)
    hand = trimesh.creation.icosphere(subdivisions=4, radius=15)
    hand.apply_translation([72.0, 0, 0])  # 3 mm into the body
    both = trimesh.util.concatenate([body, hand])
    part = np.r_[np.full(len(body.vertices), BODY), np.full(len(hand.vertices), LOWER_ARM)]
    assert len(skin.overlap(both, part)[0])
    out = skin.ease_apart(both, part)
    assert not len(skin.overlap(out, part)[0])
    np.testing.assert_array_equal(out.vertices[part == LOWER_ARM], both.vertices[part == LOWER_ARM])


def test_two_cut_rims_zip_into_a_closed_surface():
    up = np.array([0, 0, 1.0])
    top = skin.ahead_of(rod(), up, np.array([0, 0, 3.1]))
    low = skin.ahead_of(rod(radius=22.0), -up, np.array([0, 0, 2.9]))
    a, b = skin.rim(top), skin.rim(low)[::-1]
    band = np.r_[a, len(top.vertices) + b][skin.zip_loops(top.vertices[a], low.vertices[b])][:, ::-1]
    faces = np.vstack([top.faces, low.faces + len(top.vertices), band])
    out = trimesh.Trimesh(np.vstack([top.vertices, low.vertices]), faces, process=False)
    assert out.is_watertight and out.is_winding_consistent


def test_rim_refuses_a_surface_with_two_openings():
    up = np.array([0, 0, 1.0])
    tube = skin.ahead_of(skin.ahead_of(rod(), up, np.array([0, 0, -50.3])), -up, np.array([0, 0, 50.3]))
    with pytest.raises(skin.SkinError, match="more than one rim"):
        skin.rim(tube)


def test_outer_keeps_the_outside_of_a_thin_shell():
    out, inn = trimesh.creation.icosphere(radius=50), trimesh.creation.icosphere(radius=48)
    inn.invert()
    np.testing.assert_allclose(skin.outer(trimesh.util.concatenate([inn, out])).extents, out.extents)
