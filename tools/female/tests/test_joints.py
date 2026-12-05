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
