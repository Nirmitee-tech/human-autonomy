"""The checks a reshaped body must pass, and the pieces of the plain skin."""
import numpy as np
import pytest

from ages import check, plain, radial
from ages.groups import GROUPS, SIZES
from ages.reshape import as_one
from ages.shapes import mix


def cube(half: float, out: bool = True) -> tuple[np.ndarray, np.ndarray]:
    points = np.array([[x, y, z] for z in (-half, half) for y in (-half, half) for x in (-half, half)])
    quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]]
    faces = np.array([t for a, b, c, d in quads for t in ([a, b, c], [a, c, d])])
    return points, faces if out else faces[:, ::-1]


def test_outer_drops_a_second_sheet_facing_inwards_but_not_the_head_s():
    (p, f), (q, g) = cube(0.3), cube(0.29, out=False)
    points, faces = np.vstack([p, q]), np.vstack([f, g + 8])
    assert np.array_equal(plain.outer(points, faces, np.zeros(24, bool)), f)
    assert np.array_equal(plain.outer(points, faces, np.arange(24) >= 12), faces)


def test_normals_point_out_of_a_cube():
    points, faces = cube(0.5)
    assert (np.einsum("ij,ij->i", plain._normals(points, faces), points) > 0.5).all()


def test_mix_goes_from_shape_to_shape_with_age():
    assert mix(10) == {"child": 1.0}
    at_8 = mix(8)
    assert set(k for k, v in at_8.items() if v) == {"baby", "child"} and sum(at_8.values()) == pytest.approx(1)
    assert at_8["child"] > at_8["baby"]


def test_every_child_is_made_plain_and_has_published_sizes_to_meet():
    for group, both in GROUPS.items():
        assert set(both) == {"male", "female"}
        for want in both.values():
            assert want.plain == (want.age < 13) == bool(SIZES.get(group))


def test_the_plain_skin_of_a_smaller_body_is_the_same_skin_smaller():
    source = np.random.default_rng(0).random((30, 3))
    made = radial.fit(source, source + 0.05 * np.sin(9 * source))
    p = np.random.default_rng(1).random((50, 3))
    assert np.allclose(made.sized(0.6)(p * 0.6), made(p) * 0.6)


def test_as_one_keeps_a_piece_s_middle_whatever_its_size():
    around = np.random.default_rng(0).random((20, 3))
    piece = around[:6] * 0.2 + 0.4
    whole, small = (as_one(piece, around, around * 0.5 + 1, k) for k in (1.0, 0.7))
    assert np.allclose(whole, piece * 0.5 + 1)
    assert np.allclose(small.mean(0), whole.mean(0)) and np.allclose(np.ptp(small, axis=0), 0.7 * np.ptp(whole, axis=0))


@pytest.mark.parametrize(
    ("change", "says"),
    [({}, None), ({"hand": 15.0}, "hand"), ({"stature": 131.0}, "stature"), ({"torn": 0.01}, "torn"), ({"deep": 0.03}, "chest"), ({"folded": 0.05}, "folds")],
)
def test_check_refuses_a_body_that_is_off(monkeypatch, change, says):
    want = GROUPS["kid"]["male"]
    good = {**SIZES["kid"], "stature": want.height * 100}
    now = {**good, **{k: v for k, v in change.items() if k in good}}
    monkeypatch.setattr(check, "sizes", lambda sex, made=None: now)
    monkeypatch.setattr(check, "folds", lambda sex, made: {"skin": change.get("folded", 0.0)})
    monkeypatch.setattr(check, "skin_faces", lambda sex, made: (change.get("torn", 0.0), 2.0))

    class Front:
        def __init__(self, sex, made): ...
        def depth(self, skin):
            return change.get("deep", 0.013)

    class Made:
        skin = object()
        def on_the_skin(self, points):
            return points

    monkeypatch.setattr(check, "Front", Front)
    monkeypatch.setattr(check, "layer", lambda sex, name: type("L", (), {"points": np.zeros((3, 3)), "faces": np.zeros((1, 3), int), "without": lambda self, ids: self.faces})())
    wrong = check.check("kid", "male", want, Made())
    assert (wrong == []) if says is None else any(says in w for w in wrong), wrong
