"""His body mapped onto hers: one smooth warp of space, pinned at every bone and at the skin.

Muscles, vessels and organs her own data does not hold are BodyParts3D's (the male's), carried through this map, so
they keep their attachments: a point on one of his bones goes to the same point of hers, a point of his skin to hers.

Frames: both in RAS axes, mm: his as `warp.load_bp3d` gives it, hers the standing skeleton's (posed RAS).
"""

from __future__ import annotations

import json
import pickle
from collections.abc import Mapping
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import numpy as np
import scipy.linalg
import trimesh
from scipy.spatial import cKDTree

from female import export
from female.frames import _apply, icp
from female.skin import diffuse
from female.warp import nonrigid_fit, outer_points, similarity_fit

SKIN = "FJ2810"
SKIN_POINTS = 4000  # control points on his skin
SKIN_RAYS = 12_000  # and points of it to look for the muscle wall under
SKIN_REACH = 45.0  # mm: his skin, carried by the bones, looks this far for hers
NEAR_BONE, FAR_BONE = 30.0, 60.0  # mm: skin nearer a bone than the first goes by the bones, further than the last by `belly`
SMOOTH_MM = 0.4  # how readily the map misses a control point rather than bend: a kernel's length
SQUASH, STRETCH = 0.3, 1.5  # how far neighbouring control points may squash or shear what lies between them
# Bones whose own fits may slide along them, or that sit differently on their neighbours: matched after the others.
LOOSE = ("rib", "costal cartilage", "scapula", "clavicle", "patella", "hyoid")
CHUNK = 4096
MAP_ZIP = "vhf-body-map-v1.zip"
SOFT_MM = 4.0  # how loosely the soft parts' control points hold
STEP_MM, STEPS = 3.0, 12  # the soft parts' steps: at least this far each (or all the way), evenly


class BodyError(RuntimeError):
    pass


def spread(points: np.ndarray, n: int, seed: int = 0) -> np.ndarray:
    """Indices of `n` points spread evenly over `points` (farthest-point sampling)."""
    if len(points) <= n:
        return np.arange(len(points))
    chosen = [int(np.random.default_rng(seed).integers(len(points)))]
    d = np.linalg.norm(points - points[chosen[0]], axis=1)
    while len(chosen) < n:
        chosen.append(int(d.argmax()))
        d = np.minimum(d, np.linalg.norm(points - points[chosen[-1]], axis=1))
    return np.array(chosen)


class Warp:
    """The smoothest map (biharmonic: kernel |r|, with an affine part) taking `a` to `b`, loosened by `smooth` mm."""

    def __init__(self, a: np.ndarray, b: np.ndarray, smooth: float | np.ndarray = SMOOTH_MM):
        self.centre, self.size = a.mean(0), float(np.ptp(a, axis=0).max())
        self.a = ((a - self.centre) / self.size).astype(np.float32).astype(float)  # as the pipeline reads them
        n = len(a)
        P = np.c_[np.ones(n), self.a]
        K = -self._distance(self.a, self.a)
        K[np.diag_indices(n)] += smooth / self.size
        # K is positive definite on the vectors with no affine part: the saddle system has one solution.
        M = np.block([[K, P], [P.T, np.zeros((4, 4))]])
        self.w = scipy.linalg.solve(M, np.vstack([b - a, np.zeros((4, 3))]), assume_a="gen", overwrite_a=True, check_finite=False)

    @staticmethod
    def _distance(p: np.ndarray, q: np.ndarray) -> np.ndarray:
        d = (p**2).sum(1)[:, None] + (q**2).sum(1)[None] - 2 * p @ q.T
        return np.sqrt(np.maximum(d, 0, out=d), out=d)

    def __call__(self, points: np.ndarray) -> np.ndarray:
        points = np.asarray(points, float)
        out = np.empty_like(points)
        for s in range(0, len(points), CHUNK):
            q = (points[s : s + CHUNK] - self.centre) / self.size
            shift = -self._distance(q, self.a) @ self.w[:-4] + np.c_[np.ones(len(q)), q] @ self.w[-4:]
            out[s : s + CHUNK] = points[s : s + CHUNK] + shift
        return out


def match_bone(his: np.ndarray, hers: np.ndarray, start: np.ndarray) -> tuple[np.ndarray, float]:
    """Where each of his bone's vertices lies on hers (vertex samples of both), and the median distance left (mm)."""
    T, _ = similarity_fit(his, hers, init=start, symmetric=True)
    placed = _apply(his, T)
    size = float(np.linalg.norm(np.ptp(hers, axis=0)))
    moved = placed
    for wide, lam in ((6, 1.0), (12, 0.3)):
        moved = nonrigid_fit(moved, hers, beta=max(size / wide, 6.0), lam=lam, iters=60, n_max=900)(moved)
    return moved, float(np.median(cKDTree(hers).query(moved)[0]))


def _match(job: tuple) -> tuple[str, np.ndarray, float]:
    name, his, hers, start = job
    return name, *match_bone(his, hers, start)


def bone_pairs(derived: Path, bp3d: Path, report: Mapping) -> tuple[dict, dict, dict]:
    """For each bone both have: his vertices and where each one lies on hers; for the loose ones, his vertices and
    points all over hers; and the fits' misses."""
    # A disc is nearly round: its fit could turn on the spot. The vertebrae either side carry it.
    rows = [r for r in export.load_bones() if r.male_ids and "disk" not in r.name.lower()]
    his = export.load_bp3d(sorted({i for r in rows for i in r.male_ids}), bp3d)
    pose = {k: np.array(v) for k, v in report["repose"]["transforms"].items()}
    pairs, jobs, loose = {}, [], {}
    for r in rows:
        mesh = trimesh.load(export.source_path(r, derived), process=False)
        a = np.vstack([his[i].vertices for i in r.male_ids])
        b = _apply(np.asarray(mesh.vertices), pose[r.file_id])
        if is_loose(r.name):
            loose[r.name] = (a, _apply(np.asarray(trimesh.sample.sample_surface(mesh, 6000, seed=0)[0]), pose[r.file_id]))
            continue
        if r.source == "template" and len(a) == len(b):  # his own mesh, bent: vertex for vertex
            pairs[r.name] = (a, b)
            continue
        dense = trimesh.sample.sample_surface(mesh, 20_000, seed=0)[0]
        start = np.eye(4)
        start[:3, 3] = b.mean(0) - a.mean(0)
        source = np.vstack([a, *(trimesh.sample.sample_surface(his[i], 1500, seed=0)[0] for i in r.male_ids)])
        jobs.append((r.name, source, _apply(np.asarray(dense), pose[r.file_id]), start))
    misses = {}
    with ProcessPoolExecutor(6) as pool:
        for (name, a, *_), (_, moved, miss) in zip(jobs, pool.map(_match, jobs)):
            pairs[name], misses[name] = (a, moved), round(miss, 2)
    return pairs, loose, misses


def controls(pairs: Mapping[str, tuple[np.ndarray, np.ndarray]]) -> tuple[np.ndarray, np.ndarray]:
    """Control points spread over every bone, more on the large ones, those that pull against each other left out."""
    a, b, bone = [], [], []
    for n, (his, hers) in enumerate(pairs.values()):
        size = float(np.linalg.norm(np.ptp(his, axis=0)))
        i = spread(his, int(np.clip(size / 3, 14, 90)))
        a.append(his[i])
        b.append(hers[i])
        bone.append(np.full(len(i), n))
    a, b = np.vstack(a), np.vstack(b)
    keep = agree(a, b, np.concatenate(bone))
    return a[keep], b[keep]


def is_loose(name: str) -> bool:
    return any(w in name.lower() for w in LOOSE)


def settle(his: np.ndarray, hers: np.ndarray, warp: Warp, whole: bool) -> tuple[np.ndarray, np.ndarray]:
    """Where a loose bone's points lie on hers, and which of them have a place there. They are carried by the other
    bones' map, moved as one piece onto her bone, bent, and each put on the nearest point of it. A `whole` bone is laid
    on hers end to end; a rib only sideways, since a scan can cut hers short."""
    carried = warp(his)
    start = np.eye(4)
    if whole:
        start[:3, 3] = (hers.min(0) + hers.max(0) - carried.min(0) - carried.max(0)) / 2
        moved, _ = match_bone(carried, hers, start)
        d, k = cKDTree(hers).query(moved)
        return hers[k], d < 6
    T, _ = icp(carried, hers, start, iterations=80, trim=0.75)
    moved = _apply(carried, T)
    tree = cKDTree(hers)
    near = cKDTree(his).query(his, k=min(40, len(his)))[1]
    for _ in range(6):  # its bends, evenly along it
        d, k = tree.query(moved)
        pull = np.where((d < 25)[:, None], hers[k] - moved, 0)
        moved = moved + pull[near].mean(1)
    d, k = tree.query(moved)
    return hers[k], d < 4


def agree(a: np.ndarray, b: np.ndarray, bone: np.ndarray, reach: float = 30.0, rank: np.ndarray | None = None) -> np.ndarray:
    """Which control points to keep so that no two within `reach` mm crush or tear what lies between them (`SQUASH`,
    `STRETCH`, as shares of their distance). Of two at odds, the one whose bone (`bone`: a number per point) has more
    points left goes, so that a small bone is not left loose; on one bone, the one at odds with more others. With `rank`
    (a number per `bone`), the lower rank goes first."""
    rank = np.zeros(int(bone.max()) + 1) if rank is None else np.asarray(rank)
    pairs = cKDTree(a).query_pairs(reach, output_type="ndarray")
    was, now = a[pairs[:, 0]] - a[pairs[:, 1]], b[pairs[:, 0]] - b[pairs[:, 1]]
    d = np.maximum(np.linalg.norm(was, axis=1), 5.0)
    ahead = 1 + ((now - was) * was).sum(1) / d**2
    aside = np.linalg.norm(now - was, axis=1) / d
    bad = np.flatnonzero((ahead < SQUASH) | (aside > STRETCH))
    pairs = pairs[bad[np.argsort(ahead[bad] - aside[bad])]]  # the worst first
    count = np.bincount(pairs.ravel(), minlength=len(a))
    left = np.bincount(bone)
    keep = np.ones(len(a), bool)
    for i, j in pairs:
        if keep[i] and keep[j]:
            if bone[i] == bone[j]:
                out = i if count[i] >= count[j] else j
            elif rank[bone[i]] != rank[bone[j]]:
                out = i if rank[bone[i]] < rank[bone[j]] else j
            else:
                out = i if left[bone[i]] >= left[bone[j]] else j
            keep[out] = False
            left[bone[out]] -= 1
    return keep


class Trunk:
    """The middle of a trunk by height (z): a line up its spine, and one up its front, from the pubic bones to the
    sternum. Each is given by its points, the lowest first."""

    def __init__(self, spine: np.ndarray, front: np.ndarray):
        self.spine, self.front = np.asarray(spine, float), np.asarray(front, float)

    @staticmethod
    def _at(line: np.ndarray, z: np.ndarray) -> np.ndarray:
        return np.c_[np.interp(z, line[:, 2], line[:, 0]), np.interp(z, line[:, 2], line[:, 1])]

    def round(self, points: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Each point's angle round the spine from the middle of the front (radians), and its distance from the spine."""
        middle = self._at(self.spine, points[:, 2])
        x, y = (points[:, :2] - middle).T
        fx, fy = (self._at(self.front, points[:, 2]) - middle).T
        return np.arctan2(x * fy - y * fx, x * fx + y * fy), np.hypot(x, y)

    def point(self, angle: np.ndarray, radius: np.ndarray, z: np.ndarray) -> np.ndarray:
        """`round`, undone."""
        middle = self._at(self.spine, z)
        way = self._at(self.front, z) - middle
        way /= np.linalg.norm(way, axis=1)[:, None]
        c, s = np.cos(angle), np.sin(angle)
        return np.c_[middle + radius[:, None] * np.c_[c * way[:, 0] + s * way[:, 1], c * way[:, 1] - s * way[:, 0]], z]

    def inward(self, points: np.ndarray) -> np.ndarray:
        """The level way from each point to the spine."""
        way = np.c_[self._at(self.spine, points[:, 2]) - points[:, :2], np.zeros(len(points))]
        return way / np.linalg.norm(way, axis=1)[:, None]


def trunks(pairs: Mapping[str, tuple[np.ndarray, np.ndarray]]) -> tuple[Trunk, Trunk]:
    """His trunk's middle and hers, from the matched bones."""
    out = []
    for k in (0, 1):
        spine = np.array([v[k].mean(0) for n, v in pairs.items() if n == "Sacrum" or n.endswith(("lumbar vertebra", "thoracic vertebra"))])
        # The two pubic bones where they meet, and the lower end of the sternum's body.
        pubis = np.mean([v[k][np.argsort(np.abs(v[0][:, 0]))[:40]].mean(0) for v in (pairs["Right hip bone"], pairs["Left hip bone"])], axis=0)
        his, sternum = pairs["Body of sternum"][0], pairs["Body of sternum"][k]
        front = np.array([pubis, sternum[his[:, 2] < his[:, 2].min() + 15].mean(0)])
        out.append(Trunk(spine[np.argsort(spine[:, 2])], front))
    return out[0], out[1]


def belly(his: np.ndarray, carried: np.ndarray, bone: np.ndarray, slim: Trunk, wide: Trunk, skin: np.ndarray) -> np.ndarray:
    """Where to start matching his skin (`his`, and `carried` by the bones' map) to hers (`skin`: points all over it).
    The bones say little about a belly: they can leave his far under hers, and turned. So the skin of the trunk's front
    that lies far from any bone (`bone`: how far, mm) starts on her skin instead, at the height the bones give it and as
    far round from the middle of her front as it is from his."""
    lo, hi = wide.front[0, 2], wide.front[-1, 2]
    fade = lambda x, a, b: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1))  # noqa: E731
    angle, _ = slim.round(his)
    z = carried[:, 2]
    w = fade(bone, NEAR_BONE, FAR_BONE) * fade(-np.abs(angle), -np.radians(110), -np.radians(80)) * fade(z, lo - 30, lo + 30) * fade(-z, -hi - 30, -hi + 30)
    i = np.flatnonzero(w)
    on = skin[(skin[:, 2] > lo - 60) & (skin[:, 2] < hi + 60)]
    round_her, radius = wide.round(on)
    size = float(np.median(radius))
    k = cKDTree(np.c_[round_her * size, on[:, 2]]).query(np.c_[angle[i] * size, z[i]], k=6)[1]
    out = carried.copy()
    # The nearest of the few beside the line: an arm or a hand may lie further out on it.
    out[i] += w[i, None] * (wide.point(angle[i], radius[k].min(1), z[i]) - carried[i])
    return out


def skin_pairs(his: trimesh.Trimesh, hers: trimesh.Trimesh, warp: Warp, start: np.ndarray | None = None) -> tuple[np.ndarray, ...]:
    """SKIN_RAYS of his outer skin's points, spread evenly (as any first ones of them are), where each lies on hers, and
    the inward directions at both. `warp` is the
    bones' map: his skin is carried by it (or put at `start`), then drawn onto hers, evenly along the surface, over ever
    shorter reaches."""
    from female import inside

    carried = warp(np.asarray(his.vertices)) if start is None else start
    moved = trimesh.Trimesh(carried, his.faces, process=False)
    where, face = trimesh.sample.sample_surface(hers, 400_000, seed=0)
    samples, facing = cKDTree(where), hers.face_normals[face]
    # Seen from outside among points all over it: its corners alone lie too far apart to hide its inner layer.
    outer = outer_points(np.vstack([his.vertices, inside.cover([his], 2.5)]), pixel=2.5)[: len(his.vertices)]
    V = carried
    for reach in (40.0, 25.0, 15.0, 8.0):
        d, i = samples.query(V, workers=-1)
        normals = trimesh.Trimesh(V, his.faces, process=False).vertex_normals
        good = outer & (d < SKIN_REACH) & ((normals * facing[i]).sum(1) > 0.6)
        pull = diffuse(moved, np.c_[np.where(good[:, None], where[i] - V, 0), good], np.full(len(V), reach))
        V = V + pull[:, :3] / np.maximum(pull[:, 3:], 1e-2)
    d, i = samples.query(V, workers=-1)
    good = np.flatnonzero(outer & (d < 4))
    pick = good[spread(np.asarray(his.vertices)[good], SKIN_RAYS)]
    return np.asarray(his.vertices)[pick], where[i[pick]], -np.asarray(his.vertex_normals)[pick], -facing[i[pick]]


class Flow:
    """Maps applied one after another."""

    def __init__(self, maps: list[Warp]):
        self.maps = maps

    def __call__(self, points: np.ndarray) -> np.ndarray:
        for m in self.maps:
            points = m(points)
        return np.asarray(points)


def flow(first: Warp, still: np.ndarray, a: np.ndarray, b: np.ndarray, near: np.ndarray, hulls) -> Flow:
    """`first` (his bones and skin onto hers), then his soft parts to their places in steps too small to fold what lies
    between them: `a` to `b`, and `near` (his bowel and bladder) off the `hulls` (her uterus, cervix and vagina). The
    points `still` (hers: bones and skin) stay where `first` puts them."""
    from female import inside

    goal = np.vstack([still, b])
    at = np.vstack([still, first(np.vstack([a, near]))])
    smooth = np.r_[np.full(len(still), SMOOTH_MM), np.full(len(b), SOFT_MM)]
    maps = [first]
    for step in range(STEPS):
        i, to = inside.clear(at[len(goal) :], hulls)
        points = np.vstack([at[: len(goal)], at[len(goal) :][i]])
        shift = np.vstack([goal, to]) - points
        length = np.linalg.norm(shift, axis=1)
        shift *= np.minimum(1, np.maximum(STEP_MM / np.maximum(length, 1e-9), 1 / (STEPS - step)))[:, None]
        maps.append(Warp(points, points + shift, np.r_[smooth, np.full(len(i), SOFT_MM)]))
        at = maps[-1](at)
    return Flow(maps)


def build(derived: Path, bp3d: Path, glb: Path) -> tuple[Warp, dict, dict]:
    """The map from his body to hers, how well it lands, and her own parts (`female.own`), which it keeps clear of.
    The map and its numbers also go to `<derived>/body/`."""
    report = json.loads((derived / "export" / "export.json").read_text())
    from female import inside, own

    with ThreadPoolExecutor(2) as pool:
        organs = pool.submit(inside.write, derived, report)
        parts = pool.submit(lambda: own.load(glb, own.standing(derived, report)))
        pairs, loose, misses = bone_pairs(derived, bp3d, report)
        organs.result()
        mine = parts.result()
    warp = Warp(*controls(pairs))
    for name, (p, q) in loose.items():
        i = spread(p, 400)
        on, there = settle(p[i], q, warp, whole="rib" not in name.lower())
        pairs[name] = (p[i][there], on[there])
    a, b = controls(pairs)
    his = export.load_bp3d([SKIN], bp3d)[SKIN]
    his.merge_vertices()
    hers = trimesh.load(derived / "skin" / "skin.ply", process=False)

    bones = Warp(a, b)
    points = np.asarray(his.vertices)
    middle = trunks(pairs)
    start = belly(points, bones(points), cKDTree(a).query(points)[0], *middle,
                  np.asarray(trimesh.sample.sample_surface(hers, 200_000, seed=0)[0]))
    skin = skin_pairs(his, hers, bones, start)
    keep, wa, wb, oa, ob, organ_misses = inside.inner_pairs(
        derived, bp3d, report, skin, lambda p, q, k: Warp(np.vstack([a, skin[0][k], p]), np.vstack([b, skin[1][k], q])),
        mine, middle, (a, b),
    )
    ca, cb = np.vstack([a, skin[0][keep]]), np.vstack([b, skin[1][keep]])
    kind = np.repeat([0, 1], [len(a), len(keep)])
    k = agree(ca, cb, kind, reach=12.0, rank=np.array([1, 0]))
    ca, cb, kind = ca[k], cb[k], kind[k]
    trunk = (cb[:, 2] > 740) & (np.abs(cb[:, 0]) < 200)  # what the soft parts' moves can reach; the limbs need few
    still = np.vstack([cb[k][spread(cb[k], n)] for k, n in
                       (((kind == 0) & trunk, 2000), ((kind == 0) & ~trunk, 250), ((kind == 1) & trunk, 350), ((kind == 1) & ~trunk, 150))])
    discs = export.load_bp3d(sorted({i for r in export.load_bones() if "disk" in r.name.lower() for i in r.male_ids}), bp3d)
    first = Warp(ca, cb)
    still = np.vstack([still, first(np.vstack([d.vertices[spread(d.vertices, 10)] for d in discs.values()]))])
    near = np.vstack(list(inside.part_points("organs", bp3d, lambda n: any(w in n for w in inside.NEIGHBOURS), step=4).values()))
    sa, sb = np.vstack([wa, *oa]), np.vstack([wb, *ob])
    warp = flow(first, still, sa, sb, near, [mine[k].convex_hull for k in own.WOMB])
    soft = np.linalg.norm(warp(sa) - sb, axis=1)
    left = {n: float(np.percentile(np.linalg.norm(warp(p) - q, axis=1), 95)) for n, (p, q) in pairs.items()}
    result = {
        "controls": {"bones": int((kind == 0).sum()), "skin": int((kind == 1).sum()), "wall": len(wa), "organs": len(sa) - len(wa)},
        "steps": len(warp.maps) - 1,
        "wall_miss_mm": np.percentile(soft[: len(wa)], [50, 95]).round(1).tolist(),
        "organ_miss_mm": np.percentile(soft[len(wa) :], [50, 95]).round(1).tolist(),
        "organ_fit_median_mm": organ_misses,
        "bone_fit_median_mm": dict(sorted(misses.items(), key=lambda kv: -kv[1])[:8]),
        "bone_miss_p95_mm": {k: round(v, 2) for k, v in sorted(left.items(), key=lambda kv: -kv[1])[:12]},
        "bone_miss_p95_median_mm": round(float(np.median(list(left.values()))), 2),
    }
    (derived / "body").mkdir(exist_ok=True)
    (derived / "body" / "map.pkl").write_bytes(pickle.dumps(warp))
    (derived / "body" / "body.json").write_text(json.dumps(result, indent=2))
    return warp, result, mine


def write(warp: Flow, report: Mapping, output: Path) -> None:
    """The maps as the pipeline reads them: from his BodyParts3D millimetres to her skeleton's. `map.json` lists each
    map's count, centre and size; `centres.f32` and `weights.f64` hold their centres (x, y, z, normalised) and weights
    (three to a centre, then the affine part's four rows) one after another, little-endian."""
    turn = export.RAS_TO_BP3D[:3, :3]  # its own inverse, so the maps between the two shifts are turned, not refitted
    last = np.array(report["posed_ras_to_bp3d"])
    if not np.allclose(last[:3, :3], turn) or not np.allclose(export.RAS_TO_BP3D[:3, 3], 0):
        raise BodyError("the frames of his bones and hers are no longer the same turn apart")
    head, centres, weights = [], [], []
    for m in warp.maps:
        w = m.w @ turn.T
        w[-3:] = turn @ w[-3:]
        head.append({"centres": len(m.a), "centre": (turn @ m.centre).tolist(), "size": m.size})
        centres.append((m.a @ turn.T).astype("<f4").tobytes())
        weights.append(np.round(w, 9).astype("<f8").tobytes())
    entries = {
        "skeleton.sha256": report["sha256"].encode(),
        "map.json": json.dumps({"maps": head, "shift": last[:3, 3].tolist()}).encode(),
        "centres.f32": b"".join(centres),
        "weights.f64": b"".join(weights),
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    export._zip(output, entries)


def run(derived: Path, bp3d: Path, glb: Path, out: Path) -> dict:
    """Builds the map and her own parts, and writes their zips: MAP_ZIP and `own.ZIP`."""
    from female import own

    report = json.loads((derived / "export" / "export.json").read_text())
    warp, result, mine = build(derived, bp3d, glb)
    write(warp, report, out / MAP_ZIP)
    own.write(mine, report, out / own.ZIP)
    return result
