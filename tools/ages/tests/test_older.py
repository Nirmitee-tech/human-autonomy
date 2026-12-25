"""The bend of an old body's back, on a made-up spine, and what its check refuses."""
import re

import numpy as np
import pytest

from ages import check, older
from ages.groups import GROUPS, KEPT

NTH = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth".split()
SPINE = [f"{n} lumbar vertebra" for n in NTH[4::-1]] + [f"{n} thoracic vertebra" for n in NTH[::-1]] + [f"{n} cervical vertebra" for n in NTH[6:1:-1]]


class Bones:
    """Disks one above the other from 1.0 to 1.5 m, the lower half of the back curving forward, and the atlas at 1.55 m."""

    def of(self, name: str) -> np.ndarray:
        if name == "Atlas":
            return np.array([[0, 1.55, -0.03]])
        i = SPINE.index(re.sub(r"^Intervertebral dis\[ck\] of ", "", name))
        return np.array([[0, 1.0 + 0.5 * i / (len(SPINE) - 1), -0.03 + 0.02 * np.sin(i / 7)]])


@pytest.fixture
def spine(monkeypatch) -> older.Spine:
    monkeypatch.setattr(older, "layer", lambda sex, name: Bones())
    return older.Spine("male")


def turned(spine: older.Spine, y: float, **at) -> float:
    """How far a short upright stick beside the spine at `y` leans forward (degrees)."""
    a, b = spine(np.array([[0, y, 0], [0, y + 0.001, 0]]), **at)
    return float(np.degrees(np.arctan2(b[2] - a[2], b[1] - a[1])))


def test_a_spine_that_is_not_bent_moves_nothing(spine):
    p = np.random.default_rng(1).uniform([-0.2, 0, -0.2], [0.2, 1.7, 0.2], (200, 3))
    assert np.abs(spine(p) - p).max() < 2e-4  # the bend is summed up in steps of half a millimetre


def test_the_chest_leans_forward_the_neck_takes_most_of_it_back_and_the_hips_stay(spine):
    spine.bend(20, 1, 0.2)
    assert turned(spine, spine.chest) == pytest.approx(20, abs=0.5)
    assert turned(spine, 1.7) == pytest.approx(4, abs=0.1)
    hips = np.array([[0.1, 0.9, 0.1], [0, 0.2, 0]])
    assert np.array_equal(spine(hips), hips)
    crown = np.array([[0, 1.7, 0.0]])
    assert spine(crown)[0, 2] > 0.05 and spine(crown)[0, 1] < 1.7


def test_shortening_brings_the_neck_down_by_that_share_of_the_back(spine):
    whole = spine.chest - spine.sacrum
    top = np.array([[0, spine.chest, 0]])
    spine.bend(0, 0.9, 0)
    assert spine.chest - spine(top)[0, 1] == pytest.approx(0.1 * whole, abs=0.1 * 0.03 + 1e-3)


def test_at_moves_all_the_points_as_one_piece(spine):
    spine.bend(20, 0.95, 0.2)
    p = np.random.default_rng(2).uniform([-0.1, 1.45, -0.1], [0.1, 1.7, 0.1], (50, 3))
    far = lambda q: np.linalg.norm(q[:, None] - q[None], axis=2)
    assert np.allclose(far(spine(p, spine.skull)), far(p), atol=1e-9)
    assert not np.allclose(far(spine(p)), far(p), atol=1e-3)


@pytest.mark.parametrize(
    ("change", "says"),
    [({}, None), ({"forearm": 20.0}, "forearm"), ({"stature": 172.0}, "stature"), ({"curve": 34.0}, "rounds"), ({"folded": 0.05}, "folds"), ({"torn": 0.01}, "torn")],
)
def test_check_refuses_an_old_body_whose_bones_height_or_back_are_off(monkeypatch, change, says):
    want = GROUPS["old"]["male"]
    adult = {**{k: 25.0 for k in KEPT}, "stature": 172.0}
    now = {**adult, "stature": 172.0 - want.loss * 100, **{k: v for k, v in change.items() if k in adult}}
    monkeypatch.setattr(check, "sizes", lambda sex, made=None: now if made else adult)
    monkeypatch.setattr(check, "curve", lambda sex, made=None: change.get("curve", 30.0 + want.round) if made else 30.0)
    monkeypatch.setattr(check, "folds", lambda sex, made: {"skin": change.get("folded", 0.0)})
    monkeypatch.setattr(check, "skin_faces", lambda sex, made: (change.get("torn", 0.0), 1.0))
    wrong = check.check("old", "male", want, object())
    assert (wrong == []) if says is None else any(says in w for w in wrong), wrong
