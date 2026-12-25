"""Smooth maps of space, in the form tools/pipeline's female-map.ts reads."""
from __future__ import annotations

import io
import json
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import scipy.linalg as la


@dataclass
class Radial:
    """p → p + Σ −|q − cᵢ| wᵢ + (1, q)·A, with q = (p − centre) / size."""

    centre: np.ndarray
    size: float
    centres: np.ndarray
    weights: np.ndarray

    def __call__(self, points: np.ndarray) -> np.ndarray:
        q = (np.asarray(points, float) - self.centre) / self.size
        n = len(self.centres)
        out = [
            -np.sqrt(np.maximum((x**2).sum(1)[:, None] + self._square - 2 * x @ self.centres.T, 0)) @ self.weights[:n] + np.c_[np.ones(len(x)), x] @ self.weights[n:]
            for x in np.array_split(q, max(1, len(q) // 4000))
        ]
        return points + np.vstack(out)

    def then(self, scale: float, shift: np.ndarray) -> Radial:
        """This map, then p → scale · p + shift."""
        w = self.weights * scale
        n = len(self.centres)
        w[n] += (scale - 1) * self.centre + shift
        w[n + 1 :] += (scale - 1) * self.size * np.eye(3)
        return Radial(self.centre, self.size, self.centres, w)

    def sized(self, k: float) -> Radial:
        """The same map for a body `k` times the size: p → k · map(p / k)."""
        return Radial(self.centre * k, self.size * k, self.centres, self.weights * k)

    @property
    def _square(self) -> np.ndarray:
        return (self.centres**2).sum(1)[None]


#: How far a map may miss its points to stay smooth, in general.
SLACK = 0.002


def fit(source: np.ndarray, target: np.ndarray, slack: float = SLACK) -> Radial:
    """The smooth map taking each source point to its target, within a little `slack`."""
    centre, size = source.mean(0), float(np.ptp(source, axis=0).max() / 2)
    c = ((source - centre) / size).astype(np.float32).astype(float)
    n = len(c)
    d = np.sqrt(np.maximum(((c[:, None] - c[None]) ** 2).sum(2), 0)) if n < 1500 else _distances(c)
    if (d + np.eye(n)).min() == 0:
        raise ValueError("two control points are in the same place")
    a = np.zeros((n + 4, n + 4))
    a[:n, :n] = -d + slack * np.eye(n)
    a[:n, n:] = np.c_[np.ones(n), c]
    a[n:, :n] = a[:n, n:].T
    return Radial(centre, size, c, la.solve(a, np.r_[target - source, np.zeros((4, 3))], assume_a="sym"))


def _distances(c: np.ndarray) -> np.ndarray:
    from scipy.spatial.distance import cdist

    return cdist(c, c)


def stretch(warp, points: np.ndarray, step: float = 0.0005) -> np.ndarray:
    """The map's local gradient at each point (n × 3 × 3)."""
    return np.stack([(warp(points + step * e) - warp(points - step * e)) / (2 * step) for e in np.eye(3)], 2)


@dataclass
class Reach:
    """One arm's part of space. Along it, t runs from 0 at the elbow to 1 at the wrist and on; `planes` part it from the
    trunk and leg: up to `until` along, points with p · normal > off are the arm's."""

    elbow: np.ndarray
    wrist: np.ndarray
    planes: list[tuple[float, np.ndarray, float]]

    def share(self, points: np.ndarray) -> np.ndarray:
        """How far each point goes by the arm's own map: 0 at the elbow's side, 1 from the wrist on."""
        along = (points - self.elbow) @ (self.wrist - self.elbow) / ((self.wrist - self.elbow) @ (self.wrist - self.elbow))
        s = np.clip((along - BLEND[0]) / (BLEND[1] - BLEND[0]), 0, 1)
        side, free = np.zeros(len(points), bool), np.ones(len(points), bool)
        for until, normal, off in self.planes:
            here = free & (along <= until)
            side[here] = points[here] @ normal > off
            free &= ~here
        return np.where(side, s * s * (3 - 2 * s), 0)


#: Where along the forearm the body's map gives way to the arm's.
BLEND = (0.3, 0.8)
#: Where along the arm the parting plane changes.
UNTIL = (0.6, 1.0, 1.2, 9.0)


@dataclass
class Split:
    """A map for the body and one for the arms, which may slide past the thighs."""

    body: Radial
    arms: Radial
    reach: list[Reach]

    def __call__(self, points: np.ndarray) -> np.ndarray:
        share = np.max([r.share(points) for r in self.reach], 0)
        out = np.empty_like(points, float)
        some, all_ = share < 1, share > 0
        out[some] = self.body(points[some])
        out[~some] = 0
        w = share[all_, None]
        out[all_] = (1 - w) * out[all_] + w * self.arms(points[all_])
        return out


def scaled(split: Split, scale: float, shift: np.ndarray) -> Split:
    return Split(split.body.then(scale, shift), split.arms.then(scale, shift), split.reach)


def parting(arm: np.ndarray, rest: np.ndarray, elbow: np.ndarray, wrist: np.ndarray) -> Reach:
    """The planes with the widest gap between an arm's skin and the rest of that side's."""
    from scipy.optimize import linprog

    axis = (wrist - elbow) / ((wrist - elbow) @ (wrist - elbow))
    ta, tr = (arm - elbow) @ axis, (rest - elbow) @ axis
    planes, start = [], BLEND[0]
    for until in UNTIL:
        a, b = (p[(t > start - 0.03) & (t < until + 0.03)] for p, t in ((arm, ta), (rest, tr)))
        rows = np.r_[np.c_[-a, np.ones(len(a)), np.ones(len(a))], np.c_[b, -np.ones(len(b)), np.ones(len(b))]]
        found = linprog([0, 0, 0, 0, -1], A_ub=rows, b_ub=np.zeros(len(rows)), bounds=[(-1, 1)] * 3 + [(None, None)] * 2, method="highs")
        n, off, gap = found.x[:3], found.x[3], found.x[4]
        if not gap > 0:
            raise ValueError(f"no plane parts the arm from the body before {until}")
        planes.append((until, n / np.linalg.norm(n), off / np.linalg.norm(n)))
        start = until
    return Reach(elbow, wrist, planes)


#: Ours are metres, y up; the files are millimetres, (x, −z, y). For row vectors: (x, y, z) @ TURN = (x, −z, y).
TURN = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], float)


def write(split: Split, skin: Radial | None, path: Path, notes: dict) -> None:
    """The zip the pipeline reads: the same bytes for the same maps."""
    head, centres, weights = [], [], []
    for m in (split.body, split.arms, *([skin] if skin else [])):
        head.append({"centres": len(m.centres), "centre": (m.centre @ TURN * 1000).tolist(), "size": m.size * 1000})
        centres.append((m.centres @ TURN).astype("<f4"))
        w = m.weights @ TURN * 1000
        w[-3:] = TURN.T @ w[-3:]
        weights.append(w.astype("<f8"))
    arms = {
        **head[1],
        "blend": BLEND,
        "reach": [
            {
                "elbow": (r.elbow @ TURN * 1000).tolist(),
                "wrist": (r.wrist @ TURN * 1000).tolist(),
                "planes": [{"until": u, "normal": (n @ TURN).tolist(), "off": off * 1000} for u, n, off in r.planes],
            }
            for r in split.reach
        ],
    }
    files = {
        "map.json": json.dumps({"maps": head[:1], "arms": arms, **({"skin": head[2]} if skin else {}), "shift": [0, 0, 0], **notes}, indent=1).encode(),
        "centres.f32": np.vstack(centres).tobytes(),
        "weights.f64": np.vstack(weights).tobytes(),
    }
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name, data in files.items():
            z.writestr(zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0)), data, zipfile.ZIP_DEFLATED, 9)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(out.getvalue())
