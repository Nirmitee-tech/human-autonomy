import numpy as np
import pytest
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


def test_signed_distance_inside_a_plate():
    """Points 1-1.5 mm under a 4 mm plate's surface are inside it, by their depth."""
    plate = trimesh.creation.box([60, 60, 4.0]).subdivide_to_size(max_edge=3, max_iter=10)
    sd = joints.SignedDistance(plate)
    rng = np.random.default_rng(2)
    depth = rng.uniform(1.0, 1.5, 200)
    points = np.c_[rng.uniform(-20, 20, (200, 2)), 2.0 - depth]
    d = sd(points)
    assert (d < 0).all() and np.allclose(d, -depth, atol=0.3)  # the samples lie about 0.5 mm apart


def _shell(radius=25.0, wall=1.24):
    """A hollow ball (a closed cortical shell, like HuBMAP's hip bone): its outer surface facing out, its inner one
    facing into the hollow."""
    outer = trimesh.creation.icosphere(subdivisions=4, radius=radius)
    inner = trimesh.creation.icosphere(subdivisions=4, radius=radius - wall)
    inner.invert()
    return trimesh.util.concatenate([outer, inner])


def _head(depth):
    """A femoral head (a solid ball of 10 mm) reaching `depth` mm into the shell, along +x."""
    return trimesh.creation.icosphere(subdivisions=3, radius=10.0).apply_translation([25.0 + 10.0 - depth, 0, 0])


def test_joint_gaps_both_ways_see_through_a_hollow_shell():
    """A head 5 mm into a 1.24 mm shell: seen from the head, its deepest points are past the wall, in the hollow, and
    read as outside; seen from the shell, its wall lies 5 mm inside the head. Both ways, the depth is the larger."""
    one = joints.joint_gaps({"hip": (_head(5.0), _shell())})["hip"]
    both = joints.joint_gaps({"hip": (_head(5.0), _shell())}, both=True)["hip"]
    assert one["depth_mm"] < 1.0  # the one-way rule misses it
    assert abs(both["depth_mm"] - 5.0) < 0.3 and abs(both["reverse_gap_mm"] + 5.0) < 0.3
    assert abs(both["forward_gap_mm"] - one["gap_mm"]) < 1e-9 and both["gap_mm"] == both["reverse_gap_mm"]
    apart = joints.joint_gaps({"hip": (_head(-2.0), _shell())}, both=True)["hip"]  # 2 mm clear: both ways agree
    assert abs(apart["forward_gap_mm"] - 2.0) < 0.2 and abs(apart["reverse_gap_mm"] - 2.0) < 0.2


@pytest.mark.slow
def test_seat_joint_both_ways_seats_a_head_in_a_hollow_shell():
    """Seated both ways, a head 5 mm into a hollow shell comes back out to its target gap (one way, it reads as
    barely in)."""
    _, report = joints.seat_joint({"head": _head(5.0)}, {"hip": ("head", _shell())}, {"hip": -0.5}, both=True)
    before, after = report["before"]["hip"], report["after"]["hip"]
    assert before["depth_mm"] > 4.5 and before["forward_gap_mm"] > -1.5
    assert abs(after["gap_mm"] + 0.5) < 0.3 and after["depth_mm"] <= joints.DEPTH_MM and report["passed"]
    assert 3.0 < report["moved_mm"] <= joints.SEAT_MAX_MM


def _wall(depth, normal):
    """A wall (a plate 10 mm thick) facing a ball of 10 mm at the origin along `normal` (horizontal), the ball
    reaching `depth` mm into it."""
    n = np.asarray(normal, float) / np.linalg.norm(normal)
    wall = trimesh.creation.box([10.0, 60, 60]).subdivide_to_size(max_edge=3, max_iter=10)
    R = np.eye(4)
    R[:3, :3] = np.c_[n, np.cross([0, 0, 1.0], n), [0, 0, 1.0]]
    R[:3, 3] = n * (10.0 - depth + 5.0)
    return wall.apply_transform(R)


def test_seat_clear_moves_a_group_off_a_bone_the_shortest_way():
    """A ball 3 mm into a wall is moved straight out of it, the least that leaves it at most 1 mm deep (aiming 0.8 mm,
    CLEAR_MARGIN_MM inside)."""
    ball = trimesh.creation.icosphere(subdivisions=4, radius=10.0)
    seated, report = joints.seat_clear(
        {"ball": ball}, {"wall": ("ball", _wall(3.0, [1, 0, 0]))}, {"wall": (-joints.DEPTH_MM, np.inf)}
    )
    assert abs(report["before"]["wall"]["depth_mm"] - 3.0) < 0.2
    assert report["after"]["wall"]["depth_mm"] <= 1.0 and report["passed"] and report["within"] == {"wall": True}
    assert report["bounds_mm"]["wall"] == [-1.0, None] and report["aims_mm"]["wall"] == [-0.8, None]
    t = np.array(report["translation_mm"])
    assert abs(t[0] + 2.2) < 0.3 and np.abs(t[1:]).max() < 0.3, t
    assert np.allclose(seated["ball"].vertices, ball.vertices + t, atol=1e-3)


@pytest.mark.slow
def test_seat_clear_keeps_a_bounded_junction():
    """A ball 3 mm into a wall that faces it obliquely (along x and y) would come out the shortest way along both; but
    it is held to a post on its +x side, its gap there (2 mm) at most 2.7 mm (aiming 2.5). It comes out mostly along
    -y, its gap to the post within the bound."""
    ball = trimesh.creation.icosphere(subdivisions=4, radius=10.0)
    post = trimesh.creation.box(bounds=[[12.0, -30, -30], [22, 30, 30]]).subdivide_to_size(max_edge=3, max_iter=10)
    pairs = {"wall": ("ball", _wall(3.0, [1, 1, 0])), "post": ("ball", post)}
    bounds = {"wall": (-1.0, np.inf), "post": (-1.0, 2.7)}
    _, free = joints.seat_clear({"ball": ball}, {"wall": pairs["wall"]}, {"wall": bounds["wall"]})
    assert free["translation_mm"][0] < -1.2  # unheld: out along the wall's normal, -x as much as -y
    _, held = joints.seat_clear({"ball": ball}, pairs, bounds)
    t = np.array(held["translation_mm"])
    assert held["passed"] and held["after"]["wall"]["depth_mm"] <= 1.0 and held["after"]["post"]["gap_mm"] <= 2.7
    assert t[0] > -0.7 and t[1] < -2.0, t
    assert held["bounds_mm"]["post"] == [-1.0, 2.7] and held["aims_mm"]["post"] == [-0.8, 2.5]


def _bar(tip_depth, top=-88.0):
    """A bar hanging 100 mm from a pivot at the origin (its top), and a wall 40 mm thick in front of it (+y), up to
    `top`, that its foot reaches `tip_depth` mm into."""
    bar = trimesh.creation.box(bounds=[[-4, -4, -100.0], [4, 4, 0]]).subdivide_to_size(max_edge=4, max_iter=10)
    wall = trimesh.creation.box(bounds=[[-10, 4 - tip_depth, -110], [10, 44 - tip_depth, top]])
    return bar, wall.subdivide_to_size(max_edge=3, max_iter=10)


@pytest.mark.slow
def test_seat_clear_turns_a_group_off_a_bone_about_a_pivot_within_its_cap():
    """About a pivot, the least turn that leaves the bar's foot at most 1 mm in the wall: about 1.3 degrees (2.2 mm at
    100 mm), about x, every point's distance to the pivot kept. A bar 20 mm into a wall up to 40 mm below the pivot
    would need about 11 degrees at its foot, and more above it: the turn stops at its cap (CLEAR_TURN_MAX_DEG) and the
    clear fails."""
    bar, wall = _bar(3.0)
    pivot = np.zeros(3)
    seated, report = joints.seat_clear({"bar": bar}, {"wall": ("bar", wall)}, {"wall": (-1.0, np.inf)}, pivot=pivot)
    assert report["passed"] and report["after"]["wall"]["depth_mm"] <= 1.0
    assert 1.0 < report["turned_deg"] < 2.0 and abs(report["rotation_deg"][0]) > 0.95 * report["turned_deg"]
    assert report["limit_deg"] == joints.CLEAR_TURN_MAX_DEG and report["pivot_mm"] == [0.0, 0.0, 0.0]
    assert np.allclose(np.linalg.norm(seated["bar"].vertices, axis=1), np.linalg.norm(bar.vertices, axis=1))
    bar, wall = _bar(20.0, top=-40.0)
    _, deep = joints.seat_clear({"bar": bar}, {"wall": ("bar", wall)}, {"wall": (-1.0, np.inf)}, pivot=pivot)
    assert not deep["passed"] and deep["turned_deg"] <= joints.CLEAR_TURN_MAX_DEG + 1e-9
    assert deep["turned_deg"] > 0.9 * joints.CLEAR_TURN_MAX_DEG


def test_least_finds_what_trying_every_motion_finds():
    """The search that skips the hopeless motions gives the first of the least, whatever the order it tries them in."""
    rng = np.random.default_rng(3)
    for trial in range(20):
        grid = rng.integers(-3, 4, (200, 3)).astype(float)  # many ties
        aim = rng.uniform(-2, 2, 3) if trial % 2 else np.zeros(3)
        tried = []

        def cost(x, aim=aim):
            tried.append(1)
            return float(np.abs(x - aim).sum())

        best = joints._least(grid, cost, lambda x, aim=aim: float(np.abs(x - aim)[:2].sum()))
        used = len(tried)
        want = min(grid, key=cost)
        assert np.shares_memory(best, grid) and (best == want).all()
        assert used < len(grid)
