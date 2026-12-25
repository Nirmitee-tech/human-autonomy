"""The maps' own arithmetic, on made-up points."""
import json
import zipfile

import numpy as np
import pytest

from ages import radial

rng = np.random.default_rng(3)
CLOUD = rng.uniform(-1, 1, (60, 3))
BENT = CLOUD * [1.1, 0.8, 0.9] + 0.03 * np.sin(4 * CLOUD[:, ::-1]) + [0.1, 0.2, 0]


def reach() -> radial.Reach:
    """An arm hanging from the elbow at 1 m to the wrist at 0.8 m, at x > 0.1."""
    return radial.Reach(np.array([0.2, 1.0, 0]), np.array([0.2, 0.8, 0]), [(9.0, np.array([1.0, 0, 0]), 0.1)])


def test_fit_puts_each_point_on_its_target_and_carries_far_points_by_the_affine_part():
    warp = radial.fit(CLOUD, BENT, 1e-9)
    assert np.abs(warp(CLOUD) - BENT).max() < 1e-6
    straight = radial.fit(CLOUD, CLOUD * 0.7 + [0, 0.1, 0])
    assert np.allclose(straight(CLOUD * 5), CLOUD * 3.5 + [0, 0.1, 0], atol=1e-6)


def test_fit_refuses_two_points_in_one_place():
    with pytest.raises(ValueError, match="same place"):
        radial.fit(np.vstack([CLOUD, CLOUD[:1]]), np.vstack([BENT, BENT[:1]]))


def test_then_scales_and_shifts_what_the_map_gives():
    warp = radial.fit(CLOUD, BENT)
    shift = np.array([0.3, -0.1, 0.2])
    assert np.allclose(warp.then(0.8, shift)(CLOUD * 1.3), warp(CLOUD * 1.3) * 0.8 + shift, atol=1e-9)


def test_stretch_is_the_map_s_gradient():
    straight = radial.fit(CLOUD, CLOUD * [2.0, 0.5, 1.0])
    assert np.allclose(straight(CLOUD), CLOUD * [2.0, 0.5, 1.0], atol=1e-6)
    assert np.allclose(radial.stretch(straight, CLOUD[:3]), np.diag([2.0, 0.5, 1.0]), atol=1e-6)


def test_the_forearm_goes_over_from_the_body_s_map_to_the_arm_s():
    body, arms = radial.fit(CLOUD, CLOUD), radial.fit(CLOUD, CLOUD + [0, 0, 0.01])
    split = radial.Split(body, arms, [reach()])
    middle = 1.0 - 0.2 * sum(radial.BLEND) / 2
    out = split(np.array([[0.2, 0.98, 0], [0.2, middle, 0], [0.2, 0.7, 0], [0.05, 0.7, 0]]))
    assert np.allclose(out[:, 2], [0, 0.005, 0.01, 0], atol=1e-6)  # elbow, half way, hand; the thigh beside the hand stays


def test_parting_finds_the_gap_between_arm_and_thigh_and_refuses_when_there_is_none():
    y = np.repeat(np.linspace(0.6, 1.0, 40), 5)
    arm, thigh = (np.c_[x + 0.01 * np.tile(range(5), 40), y, np.zeros(200)] for x in (0.2, 0.05))
    found = radial.parting(arm, thigh, np.array([0.22, 1.0, 0]), np.array([0.22, 0.8, 0]))
    assert (found.share(arm[y < 0.8]) == 1).all() and (found.share(thigh) == 0).all()
    with pytest.raises(ValueError, match="no plane parts"):
        radial.parting(arm, arm + [0.005, 0, 0], np.array([0.22, 1.0, 0]), np.array([0.22, 0.8, 0]))


def test_write_gives_the_pipeline_s_form_the_same_bytes_each_time(tmp_path):
    split = radial.Split(radial.fit(CLOUD, BENT), radial.fit(CLOUD[:30], BENT[:30]), [reach()])
    skin = radial.fit(CLOUD[:20], BENT[:20])
    for name in ("a.zip", "b.zip"):
        radial.write(split, skin, tmp_path / name, {"group": "kid", "sex": "male"})
    assert (tmp_path / "a.zip").read_bytes() == (tmp_path / "b.zip").read_bytes()
    with zipfile.ZipFile(tmp_path / "a.zip") as z:
        head = json.loads(z.read("map.json"))
        centres = np.frombuffer(z.read("centres.f32"), "<f4").reshape(-1, 3)
        weights = np.frombuffer(z.read("weights.f64"), "<f8").reshape(-1, 3)
    assert (head["group"], head["maps"][0]["centres"], head["arms"]["centres"], head["skin"]["centres"]) == ("kid", 60, 30, 20)
    # Read back as the pipeline does, in (x, −z, y) millimetres, the first map does what the map does.
    n, p = 60, np.array([[0.2, 0.9, -0.3]])
    q = (p @ radial.TURN * 1000 - head["maps"][0]["centre"]) / head["maps"][0]["size"]
    moved = p @ radial.TURN * 1000 - np.linalg.norm(q - centres[:n], axis=1) @ weights[:n] + np.r_[1, q[0]] @ weights[n : n + 4]
    assert np.allclose(moved @ radial.TURN.T / 1000, split.body(p), atol=1e-6)
