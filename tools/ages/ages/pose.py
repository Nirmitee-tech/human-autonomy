"""Stands a free body the way ours stand: arms, hands, legs, feet and head turned at its own joints."""
from __future__ import annotations

import re
from dataclasses import dataclass, field

import numpy as np
from scipy.spatial import cKDTree

from .bodies import Layer
from .shapes import BODY_POINTS, Body

SIDES = (("Left", "L"), ("Right", "R"))
#: The rig bends the knee this far up the thigh from where thigh bone and shin bone meet, by its kneecap beside ours.
KNEE_UP = 0.058
_NTH = {1: "first", 2: "second", 3: "third", 4: "fourth", 5: "fifth"}
_FINGER = {1: "thumb", 2: "index finger", 3: "middle finger", 4: "ring finger", 5: "little finger"}


def joints(skeleton: Layer) -> dict[str, np.ndarray]:
    """Where our bones meet, by the free rig's joint names (and `knee`: the rig's own knee is a little above it)."""

    def meet(a: str, b: str, reach: float = 0.006) -> np.ndarray:
        p, q = skeleton.of(a), skeleton.of(b)
        dp, dq = cKDTree(q).query(p)[0], cKDTree(p).query(q)[0]
        reach = max(reach, dp.min() + 0.004)
        return (p[dp < reach].mean(0) + q[dq < reach].mean(0)) / 2

    j: dict[str, np.ndarray] = {}
    for side, s in SIDES:
        j[f"upperarm01.{s}"] = meet(f"{side} humerus", f"{side} scapula")
        j[f"lowerarm01.{s}"] = meet(f"{side} humerus", f"{side} (ulna|radius)")
        j[f"wrist.{s}"] = meet(f"{side} radius", f"{side} (scaphoid|lunate)")
        j[f"upperleg01.{s}"] = meet(f"{side} femur", f"{side} hip bone")
        j[f"lowerleg01.{s}"] = meet(f"{side} femur", f"{side} tibia", 0.012)
        j[f"foot.{s}"] = meet(f"{side} tibia", f"{side} talus")
        for n, f in _FINGER.items():
            # The rig's thumb starts at its metacarpal, the other fingers at their first phalanx.
            hand = f"{side} {_NTH[n]} metacarpal bone"
            first, middle, last = (f"{k} phalanx of {side} {f}" for k in ("proximal", "middle", "distal"))
            chain = [hand, first, middle, last] if n > 1 else [f"{side} trapezium", hand, first, last]
            for k in (1, 2, 3):
                j[f"finger{n}-{k}.{s}"] = meet(chain[k - 1], chain[k])
        for n, toe in ((1, "big"), (5, "little")):
            j[f"toe{n}-1.{s}"] = meet(f"{side} {_NTH[n]} metatarsal bone", f"proximal phalanx of {side} {toe} toe")
    for _, s in SIDES:
        j[f"knee.{s}"] = j[f"lowerleg01.{s}"]
        j[f"lowerleg01.{s}"] = j[f"knee.{s}"] + KNEE_UP * (j[f"upperleg01.{s}"] - j[f"knee.{s}"])
    return j


def unit(v: np.ndarray) -> np.ndarray:
    return v / np.linalg.norm(v)


def cross(v: np.ndarray) -> np.ndarray:
    return np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])


def between(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """The least turn taking direction `a` to `b`."""
    a, b = unit(a), unit(b)
    k = cross(np.cross(a, b))
    return np.eye(3) + k + k @ k / (1 + a @ b)


def best_turn(a: np.ndarray, b: np.ndarray, about: int | None = 0) -> np.ndarray:
    """The turn that best takes the points `a` to `b`, about their point `about` (their middles when None)."""
    a, b = a - (a.mean(0) if about is None else a[about]), b - (b.mean(0) if about is None else b[about])
    u, _, vt = np.linalg.svd(a.T @ b)
    return vt.T @ np.diag([1, 1, np.sign(np.linalg.det(vt.T @ u.T))]) @ u.T


def part_of(turn: np.ndarray, share: float) -> np.ndarray:
    """`share` of a turn, about the same axis."""
    angle = np.arccos(np.clip((np.trace(turn) - 1) / 2, -1, 1))
    if angle < 1e-9:
        return np.eye(3)
    k = cross(np.array([turn[2, 1] - turn[1, 2], turn[0, 2] - turn[2, 0], turn[1, 0] - turn[0, 1]]) / (2 * np.sin(angle)))
    return np.eye(3) + np.sin(share * angle) * k + (1 - np.cos(share * angle)) * k @ k


@dataclass
class Posed:
    points: np.ndarray
    joints: dict[str, np.ndarray]
    turns: dict[str, np.ndarray]


#: The rig's bones that make up one stiff length, and where it ends.
SEGMENTS = {"upperarm": "lowerarm01", "lowerarm": "wrist", "upperleg": "lowerleg01", "lowerleg": "foot"}


def segment(name: str) -> tuple[str, str, str] | None:
    """The segment a bone belongs to: its name, the joint it starts from and the one it ends at."""
    k, _, s = name.partition(".")
    if k[:-2] in SEGMENTS and k[-2:] in ("01", "02"):
        return k[:-2], f"{k[:-2]}01.{s}", f"{SEGMENTS[k[:-2]]}.{s}"
    m = re.fullmatch(r"finger(\d)-(\d)", k)
    if m and m[2] in "12":
        return "finger", name, f"finger{m[1]}-{int(m[2]) + 1}.{s}"
    return None


@dataclass
class Stance:
    """What to match: our joints, and how our head is held (a turn from upright)."""

    ours: dict[str, np.ndarray]
    head: np.ndarray = field(default_factory=lambda: np.eye(3))
    #: Put each joint exactly on ours, each segment as long as ours; otherwise only the directions are matched.
    exact: bool = False
    #: A segment's length beside the shape's own (`lowerarm`: 1.05), and the size of the hands or feet (`wrist`, `foot`).
    lengthen: dict[str, float] = field(default_factory=dict)


def pose(body: Body, points: np.ndarray, to: Stance) -> Posed:
    at = {b: body.joint(points, b) for b in body.order}
    ours, turns, place, form = to.ours, {}, {}, {}
    out = np.zeros((BODY_POINTS, 3))
    for i, b in enumerate(body.order):
        parent = body.rig[b]["parent"]
        base = turns[parent] if parent else np.eye(3)
        k, _, s = b.partition(".")

        def toward(c: str) -> np.ndarray:
            return between(base @ (at[c] - at[b]), ours[c] - ours[b]) @ base

        seg = segment(b)
        if k in ("lowerarm02", "wrist"):
            hand = [f"wrist.{s}"] + [f"finger{n}-1.{s}" for n in (2, 3, 4, 5)]
            whole = best_turn(np.array([at[n] for n in hand]), np.array([ours[n] for n in hand]))
            if k == "wrist":
                turns[b] = whole
            else:  # the forearm takes half the hand's roll, about its own length
                axis = unit(ours[f"wrist.{s}"] - ours[f"lowerarm01.{s}"])
                d = whole @ base.T
                roll = np.arctan2(axis @ np.array([d[2, 1] - d[1, 2], d[0, 2] - d[2, 0], d[1, 0] - d[0, 1]]) / 2, (np.trace(d) - axis @ d @ axis) / 2) / 2
                turns[b] = (np.eye(3) + np.sin(roll) * cross(axis) + (1 - np.cos(roll)) * cross(axis) @ cross(axis)) @ base
        elif seg and seg[1] == b:
            turns[b] = toward(seg[2])
        elif k == "foot":
            foot = [f"foot.{s}", f"toe1-1.{s}", f"toe5-1.{s}"]
            turns[b] = best_turn(np.array([at[n] for n in foot]), np.array([ours[n] for n in foot]))
        elif k == "head":
            turns[b] = to.head
        elif re.fullmatch(r"neck0[1-3]", k):
            turns[b] = part_of(to.head, int(k[-1]) / 4)
        else:
            turns[b] = base
        # `form`: how the bone's own surroundings are drawn out, before turning.
        form[b] = np.eye(3)
        if seg:
            name, a, c = seg
            longer = np.linalg.norm(ours[c] - ours[a]) / np.linalg.norm(at[c] - at[a]) if to.exact else to.lengthen.get(name, 1.0)
            axis = unit(at[c] - at[a])
            form[b] = np.eye(3) + (longer - 1) * np.outer(axis, axis)
        if not to.exact:
            form[b] = form[b] * _size(body, b, to.lengthen)
        if to.exact and b in ours:
            place[b] = ours[b]
        elif parent:
            place[b] = turns[parent] @ form[parent] @ (at[b] - at[parent]) + place[parent]
        else:
            place[b] = at[b]
        w = np.asarray(body.weights[:, i].todense()).ravel()
        m = w > 0
        out[m] += w[m, None] * ((points[:BODY_POINTS][m] - at[b]) @ (turns[b] @ form[b]).T + place[b])
    return Posed(out, place, turns)


def _size(body: Body, bone: str, sizes: dict[str, float]) -> float:
    """The size set for the hand or foot the bone is in."""
    b: str | None = bone
    while b:
        k = b.partition(".")[0]
        if k in ("wrist", "foot"):
            return sizes.get(k, 1.0)
        b = body.rig[b]["parent"]
    return 1.0
