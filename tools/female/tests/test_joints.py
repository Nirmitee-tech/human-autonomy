import numpy as np
import trimesh

from female import joints


def _sheet():
    """A closed sheet of no thickness (a scapula's blade, thinned to nothing at its edges): a 40 mm square, its two
    faces on one plane, facing up and down."""
    return trimesh.creation.box([40, 40, 1e-6]).subdivide_to_size(max_edge=4, max_iter=10)


def test_signed_distance_sees_both_faces_of_a_sheet():
    """Points around a sheet of no thickness are all outside it: the samples of its two faces lie at the same
    distance from them, and the nearest of them may face either way. A point is inside only if every sample about as
    near as the nearest sees it behind its face."""
    sd = joints.SignedDistance(_sheet())
    rng = np.random.default_rng(1)
    xy = rng.uniform(-30, 30, (400, 2))
    z = rng.choice([-1.0, 1.0], 400) * rng.uniform(3, 20, 400)
    points = np.c_[xy, z]
    assert (sd(points) > 0).all()


def test_signed_distance_inside_a_solid():
    """Inside a solid (a ball), points are inside, by their depth."""
    ball = trimesh.creation.icosphere(subdivisions=4, radius=20.0)
    sd = joints.SignedDistance(ball)
    points = np.array([[0, 0, 0.0], [5, 0, 0], [0, 12, 0], [0, 0, -17], [0, 0, 25], [30, 0, 0]])
    assert np.allclose(sd(points), [-20, -15, -8, -3, 5, 10], atol=0.15)


def _rib_and_vertebra(rise):
    """A straight rib along x, 200 mm from its pivot (its anterior end, x = 200) to its head (x = 0), and a vertebra
    `rise` mm above its head."""
    rib = trimesh.creation.box(bounds=[[0, -5, -5], [200, 5, 5.0]]).subdivide_to_size(max_edge=5, max_iter=10)
    vertebra = trimesh.creation.box(bounds=[[-10, -10, 5 + rise], [10, 10, 30 + rise]])
    return rib, vertebra.subdivide_to_size(max_edge=5, max_iter=10), np.array([200.0, 0, 0])


def test_seat_turn_brings_a_rib_head_to_its_gap():
    rib, vertebra, pivot = _rib_and_vertebra(6.0)
    seated, report = joints.seat_turn({"rib": rib}, {"vertebra": ("rib", vertebra)}, {"vertebra": 1.0}, pivot)
    assert abs(report["before"]["vertebra"]["gap_mm"] - 6.0) < 0.3
    assert abs(report["after"]["vertebra"]["gap_mm"] - 1.0) < 0.3 and report["passed"]
    assert 1.0 < report["turned_deg"] <= joints.TURN_MAX_DEG
    moved = seated["rib"].vertices
    # a rotation about the pivot: distances to it kept, the pivot's own corner points barely moved
    assert np.allclose(np.linalg.norm(moved - pivot, axis=1), np.linalg.norm(rib.vertices - pivot, axis=1))
    far = rib.vertices[:, 0] < 1
    assert np.linalg.norm(moved[far] - rib.vertices[far], axis=1).min() > 3.0


def test_seat_turn_is_capped():
    rib, vertebra, pivot = _rib_and_vertebra(20.0)
    _, report = joints.seat_turn({"rib": rib}, {"vertebra": ("rib", vertebra)}, {"vertebra": 1.0}, pivot)
    assert report["turned_deg"] <= joints.TURN_MAX_DEG + 1e-9
    assert report["after"]["vertebra"]["gap_mm"] > 8.0 and not report["passed"]


def test_contact_centre_is_where_two_bones_meet():
    a = trimesh.creation.box(bounds=[[0, 0, 0], [40, 20, 20.0]]).subdivide_to_size(max_edge=3, max_iter=10)
    b = trimesh.creation.box(bounds=[[40.5, 5, 5], [60, 15, 15.0]]).subdivide_to_size(max_edge=3, max_iter=10)
    c = joints.contact_centre(a, b)
    assert abs(c[0] - 40.25) < 2.0 and np.allclose(c[1:], [10, 10], atol=1.0)
