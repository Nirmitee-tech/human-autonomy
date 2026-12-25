"""MakeHuman's free body shapes (CC0), as packaged in Anny: one mesh whose points mean the same place at every age."""
from __future__ import annotations

import gzip
import hashlib
import json
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import scipy.sparse as sp
from scipy.sparse.csgraph import connected_components
import scipy.sparse as sp

COMMIT = "8f35dc2df1c4062fd2fae86734f9705de50c0c2b"
BASE = f"https://raw.githubusercontent.com/naver/anny/{COMMIT}/src/anny/data/mpfb2/"
CACHE = Path(__file__).resolve().parents[1] / ".cache"
#: Every file used, with its sha256. Only this folder of Anny is CC0 throughout; its SMPL-X data is not used.
FILES: dict[str, str] = json.loads((Path(__file__).with_name("shapes.json")).read_text())
#: The body's own points come first in the mesh; the rest are helpers (eyes, joints, clothes).
BODY_POINTS = 13_380
PEOPLES = ("african", "asian", "caucasian")


def fetch(name: str) -> Path:
    """The file, downloaded once and checked."""
    path = CACHE / name.rsplit("/", 1)[-1]
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(BASE + name, timeout=120) as r:
            path.write_bytes(r.read())
    got = hashlib.sha256(path.read_bytes()).hexdigest()
    if got != FILES[name]:
        raise ValueError(f"{path} has sha256 {got}, expected {FILES[name]}: delete it and run again")
    return path


def _named(end: str) -> Path:
    return fetch(next(n for n in FILES if n.endswith(end)))


def mix(age: float) -> dict[str, float]:
    """How much of each shape makes a body of `age` years: baby at 1, child at 10, young at 25, old at 90."""
    stops = [(1, "baby"), (10, "child"), (25, "young"), (90, "old")]
    if age <= 1:
        return {"baby": 1.0}
    for (a, x), (b, y) in zip(stops, stops[1:]):
        if age <= b:
            t = (age - a) / (b - a)
            return {k: w for k, w in ((x, 1 - t), (y, t)) if w > 0}
    return {"old": 1.0}


@dataclass
class Body:
    """The mesh every shape shares: its triangles, joints and skin weights."""

    rest: np.ndarray
    faces: np.ndarray
    groups: dict[str, np.ndarray]
    rig: dict[str, dict]
    #: Joints in an order that puts each after its parent.
    order: list[str]
    #: Points by joints, each row adding to 1.
    weights: sp.csr_matrix

    def shape(self, sex: str, parts: dict[str, float]) -> np.ndarray:
        """The points of a body (metres, y up, his left at +x), evenly mixed from the three peoples' shapes."""
        points = self.rest.copy()
        for age, w in parts.items():
            for people in PEOPLES:
                with gzip.open(_named(f"{people}-{sex}-{age}.target.gz"), "rt") as f:
                    d = np.array([line.split() for line in f if line[:1].isdigit()], float)
                points[d[:, 0].astype(int)] += w / len(PEOPLES) * d[:, 1:]
        return points * 0.1

    def joint(self, points: np.ndarray, name: str) -> np.ndarray:
        head = self.rig[name]["head"]
        how = head["strategy"]
        if how == "CUBE":
            return points[self.groups[head["cube_name"]]].mean(0)
        if how == "VERTEX":
            return points[head["vertex_index"]]
        return points[head["vertex_indices"]].mean(0)

    def share(self, names: list[str]) -> np.ndarray:
        """How much each point hangs on these joints (0 to 1)."""
        at = [self.order.index(n) for n in names]
        return np.asarray(self.weights[:, at].sum(1)).ravel()

    def under(self, name: str) -> list[str]:
        """A joint and every joint below it."""
        found = [name]
        for n in self.order:
            if self.rig[n]["parent"] in found and n not in found:
                found.append(n)
        return found


def load() -> Body:
    rest, faces, groups, group = [], [], {}, ""
    for line in _named("base.obj").read_text().splitlines():
        if line.startswith("v "):
            rest.append([float(x) for x in line.split()[1:4]])
        elif line.startswith("g "):
            group = line[2:].strip()
            groups.setdefault(group, set())
        elif line.startswith("f "):
            face = [int(t.split("/")[0]) - 1 for t in line.split()[1:]]
            groups[group].update(face)
            if group == "body":
                faces += [[face[0], face[i], face[i + 1]] for i in range(1, len(face) - 1)]
    rig = json.loads(_named("rig.default.json").read_text())
    rig = rig.get("bones", rig)
    order: list[str] = []
    while len(order) < len(rig):
        order += [b for b in rig if b not in order and (not rig[b]["parent"] or rig[b]["parent"] in order)]
    w = sp.lil_matrix((BODY_POINTS, len(rig)))
    for name, pairs in json.loads(_named("weights.default.json").read_text())["weights"].items():
        for v, x in pairs:
            if v < BODY_POINTS and name in rig:
                w[v, order.index(name)] = x
    w = w.tocsr()
    faces = np.array(faces)
    if faces.max() != BODY_POINTS - 1:
        raise ValueError("the body's points are not the first of the mesh")
    return Body(np.array(rest), faces, {k: np.array(sorted(v)) for k, v in groups.items()}, rig, order, sp.diags(1 / np.asarray(w.sum(1)).ravel()) @ w)


def hidden(points: np.ndarray, faces: np.ndarray, of: np.ndarray, reach: float = 0.06) -> np.ndarray:
    """Which of the points `of` face another part of the surface close by: the mouth's inside, the eye sockets, the nostrils."""
    near = faces[np.isin(faces, of).any(1)]
    a, b, c = (points[near[:, k]] for k in range(3))
    n = np.zeros_like(points)
    cross = np.cross(b - a, c - a)
    for k in range(3):
        np.add.at(n, near[:, k], cross)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-15)
    out = np.zeros(len(points), bool)
    for v in of:  # a ray along the normal, against every nearby triangle (Möller and Trumbore)
        d, o = n[v], points[v] + 0.0005 * n[v]
        p = np.cross(d, c - a)
        det = np.einsum("ij,ij->i", b - a, p)
        ok = np.abs(det) > 1e-14
        inv = np.where(ok, 1 / np.where(ok, det, 1), 0)
        s = o - a
        u = np.einsum("ij,ij->i", s, p) * inv
        q = np.cross(s, b - a)
        w = q @ d * inv
        t = np.einsum("ij,ij->i", c - a, q) * inv
        out[v] = (ok & (u >= 0) & (w >= 0) & (u + w <= 1) & (t > 0) & (t < reach)).any()
    # A gap in a lining is still lining: close the gaps, then keep only the outside, which the crown belongs to.
    e = np.vstack([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]])
    n = len(points)
    near = sp.coo_matrix((np.ones(2 * len(e)), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n)).tocsr()
    near.data[:] = 1
    count = np.maximum(np.asarray(near.sum(1)).ravel(), 1)
    here = np.zeros(n, bool)
    here[of] = True
    for _ in range(12):
        out |= here & (near @ out.astype(float) / count > 0.5)
    open_ = np.flatnonzero(~out)
    _, piece = connected_components(near[open_][:, open_], directed=False)
    outside = piece[points[open_, 1].argmax()]
    out[open_[(piece != outside) & here[open_]]] = True
    return out
