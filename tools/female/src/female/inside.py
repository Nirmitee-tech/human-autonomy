"""What her CT shows between her skin and her bones, in her standing pose: where her muscle wall starts under the fat
of her trunk, and the surfaces of her organs. Both pin the map from his body to hers (`female.body`)."""

from __future__ import annotations

import csv
import json
import re
from collections.abc import Mapping
from pathlib import Path

import nibabel as nib
import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import cKDTree
from skimage import measure

from female import export
from female.body import SKIN_POINTS, Trunk, Warp, match_bone, spread
from female.frames import RAS_TO_BP3D, _apply
from female.own import LOBES
from female.warp import TOOLS

CURATION = TOOLS / "pipeline" / "curation"
ORGANS_GLB = TOOLS.parent / "packages" / "human-body" / "assets" / "male" / "young" / "organs.glb"
REPORT = TOOLS / "pipeline" / "out" / "report.json"
TRUNK = (790.0, 1390.0, 175.0)  # her trunk: from the crotch to the collarbones, and this far either side (posed RAS)
MUSCLE_HU, RUN_MM = 5.0, 5  # muscle: a run this long, on average at least this dense
WALL_MM = 70  # how deep under the skin to look for it
FRONT = np.radians(100)  # how far round from the middle of her front her belly goes
SKIN_OFF_MM = 60  # how far under the model's skin the scan's may lie: standing, her belly comes further forward
WALL_POINTS = 600  # control points on the wall
BEHIND_MM = 12  # further in than the outer quarter of the wall round it: the bowel
ON_BONE_MM = 40  # his muscle this near a bone lies on it, and so does hers:
PROUD_MM, PRESSED_MM = 15, 4  # what stands off it so much more is a gland; so much less, and the bone would show through
BONES = re.compile("vertebra|rib_|femur|hip|humerus|scapula|clavicula|sacrum|skull|sternum|costal|gluteus")
# TotalSegmentator's organs that his have a like for, and his BodyParts3D parts (names in curation/organs-parts.csv).
ORGANS = {
    "liver": ("Hepatovenous segment", "Caudate lobe of liver"),
    "spleen": ("Spleen",),
    "kidney_left": ("Left kidney",),
    "kidney_right": ("Right kidney",),
    "gallbladder": ("Gallbladder",),
    "stomach": ("Stomach",),
    "pancreas": ("Parenchyma of pancreas",),
    "duodenum": ("Duodenum",),
    "urinary_bladder": ("Urinary bladder",),
    "heart": ("Wall of ventricle", "Wall of right atrium", "Wall of left atrium"),
    "esophagus": ("Esophagus",),
    "rectum": ("Rectum",),  # HuBMAP's (female.own): the CT's colon label runs on into it
}
# What must stay clear of her uterus, cervix and vagina, which he has nothing like: the parts of his round them.
NEIGHBOURS = ("Rectum", "Descending colon", "Taenia libera", "Urinary bladder", "ileum", "jejunum", "Ileocecal", "Appendix")
CLEAR_MM = 1.5
ORGAN_PINS, LOBE_PINS = 60, 160  # control points an organ, and a lobe of a lung: his airways must stay in hers


def standing(derived: Path, report: Mapping) -> tuple[Warp, Warp]:
    """The maps from the CT's lying pose to her standing one and back, from how each bone of her trunk moved."""
    a, b = [], []
    for r in export.load_bones():
        if r.region == "Upper limb" or (r.region == "Lower limb" and r.source == "template"):
            continue
        p = np.asarray(trimesh.load(export.source_path(r, derived), process=False).vertices)
        p = p[spread(p, 24)]
        a.append(p)
        b.append(_apply(p, np.array(report["repose"]["transforms"][r.file_id])))
    a, b = np.vstack(a), np.vstack(b)
    return Warp(a, b), Warp(b, a)


def surface(mask: np.ndarray, affine: np.ndarray, blur: float = 1.2) -> trimesh.Trimesh:
    """A label's smooth surface (its largest piece), in the CT's frame."""
    where = ndimage.find_objects(mask)[0]
    lo = np.maximum([s.start - 4 for s in where], 0)
    part = mask[tuple(slice(a, s.stop + 4) for a, s in zip(lo, where))]
    labels, n = ndimage.label(part)
    if n > 1:
        part = labels == np.argmax(np.bincount(labels.ravel())[1:]) + 1
    V, F, _, _ = measure.marching_cubes(np.pad(ndimage.gaussian_filter(part.astype(np.float32), blur), 2), 0.5)
    out = trimesh.Trimesh(_apply(V - 2 + lo, affine), F, process=False)
    out.merge_vertices()
    trimesh.smoothing.filter_taubin(out, iterations=12)
    if out.volume < 0:
        out.invert()
    return out


def organs(derived: Path, stand: Warp, names: Mapping[int, str]) -> dict[str, trimesh.Trimesh]:
    """Every organ and vessel TotalSegmentator found, in her standing pose."""
    image = nib.load(derived / "totalseg-370.nii.gz")
    seg = np.asarray(image.dataobj)
    out = {}
    boxes = ndimage.find_objects(seg.astype(np.int32))
    for k, box in enumerate(boxes, 1):
        if box is None or BONES.search(names[k]):
            continue
        lo = np.maximum([s.start - 6 for s in box], 0)
        cut = tuple(slice(a, s.stop + 6) for a, s in zip(lo, box))
        move = np.eye(4)
        move[:3, 3] = lo
        mesh = surface((seg[cut] == k).astype(np.uint8), image.affine @ move)
        mesh = export.decimate(mesh, 20_000)
        mesh.vertices = stand(np.asarray(mesh.vertices))
        out[names[k]] = mesh
    return out


def her_wall(skin: np.ndarray, inward: np.ndarray, ct: Path, stand: Warp, lie: Warp) -> np.ndarray:
    """Where her muscle starts under each point of her trunk's skin, going `inward` (posed RAS); NaN where the CT shows
    none within WALL_MM."""
    image = nib.load(ct)
    steps = np.arange(-25, SKIN_OFF_MM + WALL_MM + 1.0)  # the scan's skin may lie a little outside the model's too
    rays = skin[:, None] + steps[None, :, None] * inward[:, None]
    ijk = _apply(lie(rays.reshape(-1, 3)), np.linalg.inv(image.affine))
    lo = np.maximum(np.floor(ijk.min(0)).astype(int) - 2, 0)
    hi = np.minimum(np.ceil(ijk.max(0)).astype(int) + 3, image.shape)
    data = ndimage.gaussian_filter(np.asarray(image.dataobj[tuple(slice(a, b) for a, b in zip(lo, hi))], np.float32), 0.7)
    hu = ndimage.map_coordinates(data, (ijk - lo).T, order=1, cval=-1000).reshape(len(skin), -1)
    out = np.full((len(skin), 3), np.nan)
    for n, line in enumerate(hu):
        inside = np.flatnonzero(line > -300)
        if not len(inside) or inside[0] < 3:  # no skin on the line, or it starts within her
            continue
        run = np.convolve(line, np.ones(RUN_MM) / RUN_MM, "valid")
        low = -ndimage.maximum_filter1d(-line, RUN_MM)[RUN_MM // 2 : RUN_MM // 2 + len(run)]
        deep = np.arange(len(run)) - inside[0]
        at = np.flatnonzero((run > MUSCLE_HU) & (low > -45) & (deep > 3) & (deep <= WALL_MM))
        if len(at):
            out[n] = rays[n, at[0]]
    return out


def cover(meshes, every: float = 3.0) -> np.ndarray:
    """Points all over the meshes, some `every` mm apart: a flat muscle's corners can lie far from each other."""
    return np.vstack([np.asarray(trimesh.sample.sample_surface(m, int(m.area / every**2) + 1, seed=0)[0]) for m in meshes])


def his_wall(skin: np.ndarray, inward: np.ndarray, muscles: np.ndarray) -> np.ndarray:
    """Where his muscle (`cover` of its meshes) starts under each point of his skin; NaN where there is none."""
    tree, out = cKDTree(muscles), np.full((len(skin), 3), np.nan)
    for n, near in enumerate(tree.query_ball_point(skin, WALL_MM)):
        rel = muscles[near] - skin[n]
        deep = rel @ inward[n]
        beside = np.linalg.norm(rel - deep[:, None] * inward[n], axis=1)
        hit = deep[(beside < 5) & (deep > 0)]
        if len(hit) > 3:
            out[n] = skin[n] + np.partition(hit, 3)[3] * inward[n]
    return out


def off_bone(his: np.ndarray, hers: np.ndarray, his_bones: np.ndarray, her_bones: np.ndarray) -> np.ndarray:
    """How much further her wall's points stand off her bones than his off his (mm); 0 where his lie off any bone."""
    out = np.zeros(len(his))
    i = np.flatnonzero(np.isfinite(his).all(1) & np.isfinite(hers).all(1))
    near = cKDTree(his_bones).query(his[i])[0]
    out[i] = np.where(near < ON_BONE_MM, cKDTree(her_bones).query(hers[i])[0] - near, 0)
    return out


def even(at: np.ndarray, skin: np.ndarray, inward: np.ndarray, reach: float = 45.0, trunk: Trunk | None = None) -> np.ndarray:
    """The wall's depths, each replaced by the median round it: a vein or a gland in the fat is not the wall. With
    `trunk` (and `inward` its), it is the wall's distance from the spine that is evened: the skin may stand off it by
    very different amounts; and what lies well inside the outer ones round it, the bowel behind a thin stretch, is
    left out."""
    if trunk is not None:
        axis = skin + trunk.round(skin)[1][:, None] * inward
        depth = ((at - axis) * inward).sum(1)
    else:
        axis, depth = skin, ((at - skin) * inward).sum(1)
    known = np.flatnonzero(np.isfinite(depth))
    if trunk is not None and len(known):
        near = cKDTree(skin[known]).query_ball_point(skin[known], reach)
        known = known[depth[known] < np.array([np.percentile(depth[known[k]], 25) for k in near]) + BEHIND_MM]
    near = cKDTree(skin[known]).query_ball_point(skin, reach)
    level = np.array([np.median(depth[known[k]]) if len(k) > 4 else np.nan for k in near])
    return axis + level[:, None] * inward


def his_lobes(ids, glb: Path = ORGANS_GLB, report: Path = REPORT) -> dict[str, np.ndarray]:
    """The vertices of his lungs' lobes (RAS mm), from the package's own organs: BodyParts3D has none, the pipeline
    fits HuBMAP's male ones round his airways."""
    offset = np.array(json.loads(report.read_text())["placement"]["offset"])
    data = glb.read_bytes()
    size = int.from_bytes(data[12:16], "little")
    head, body = json.loads(data[20 : 20 + size]), data[28 + size :]

    def read(i: int) -> np.ndarray:
        a = head["accessors"][i]
        v = head["bufferViews"][a["bufferView"]]
        kind = {5120: "i1", 5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[a["componentType"]]
        n = {"SCALAR": 1, "VEC3": 3}[a["type"]]
        width = np.dtype(kind).itemsize * n
        start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        rows = np.lib.stride_tricks.as_strided(
            np.frombuffer(body, "u1", offset=start), (a["count"], width), (v.get("byteStride", width), 1)
        )
        out = np.frombuffer(rows.tobytes(), kind).reshape(-1, n).astype(float)
        return out / np.iinfo(kind).max if a.get("normalized") else out

    node = next(n for n in head["nodes"] if "mesh" in n)
    table = node["extras"]["humanBody"]["parts"]
    points, part = [], []
    for p in head["meshes"][node["mesh"]]["primitives"]:
        points.append(read(p["attributes"]["POSITION"]))
        part.append(read(p["attributes"]["_PART"])[:, 0])
    points, part = np.vstack(points), np.concatenate(part)
    points = (points * node.get("scale", [1, 1, 1]) + node.get("translation", [0, 0, 0]) - offset) * 1000
    bp3d = np.c_[points[:, 0], -points[:, 2], points[:, 1]]  # the pipeline's toYUpMeters, undone
    return {k: _apply(bp3d[part == table.index(k)], np.linalg.inv(RAS_TO_BP3D)) for k in ids}


def organ_pairs(his: Mapping[str, np.ndarray], hers: Mapping[str, trimesh.Trimesh], warp: Warp):
    """His organs' points and where they lie on hers, for the organs both have: carried by `warp`, then bent on."""
    a, b, misses = [], [], {}
    for name, p in his.items():
        q = np.asarray(trimesh.sample.sample_surface(hers[name], 8000, seed=0)[0])
        i = spread(p, 700)
        carried = warp(p[i])
        start = np.eye(4)
        start[:3, 3] = q.mean(0) - carried.mean(0)
        moved, miss = match_bone(carried, q, start)
        k = spread(p[i], LOBE_PINS if name in LOBES else ORGAN_PINS)
        a.append(p[i][k])
        b.append(q[cKDTree(q).query(moved[k])[1]])
        misses[name] = round(miss, 1)
    return a, b, misses


def part_meshes(layer: str, bp3d: Path, wanted=lambda name: True) -> dict[str, list[trimesh.Trimesh]]:
    """His parts' meshes by name, from the pipeline's list of a layer."""
    with open(CURATION / f"{layer}-parts.csv") as f:
        rows = [r for r in csv.DictReader(line for line in f if not line.startswith("#")) if wanted(r["name"])]
    ids = {r["name"]: [i for i in re.split(r"[;| ]+", r["male_mesh_ids"]) if i.startswith("FJ")] for r in rows}
    meshes = export.load_bp3d(sorted({i for v in ids.values() for i in v}), bp3d)
    return {n: [meshes[i] for i in v] for n, v in ids.items() if v}


def part_points(layer: str, bp3d: Path, wanted=lambda name: True, step: int = 1) -> dict[str, np.ndarray]:
    """His parts' vertices by name."""
    return {n: np.vstack([m.vertices[::step] for m in v]) for n, v in part_meshes(layer, bp3d, wanted).items()}


def push_out(points: np.ndarray, hull: trimesh.Trimesh, by: float = CLEAR_MM) -> tuple[np.ndarray, np.ndarray]:
    """Which points lie inside a convex hull (or within `by` mm of it), and all points with those set `by` mm off it."""
    planes, i = np.unique(np.round(hull.face_normals, 6), axis=0, return_index=True)
    level = (hull.triangles[i][:, 0] * planes).sum(1)
    over = points @ planes.T - level  # above each plane
    k = over.argmax(1)
    worst = over[np.arange(len(points)), k]
    hit = worst < by
    return hit, points + np.where(hit, by - worst, 0)[:, None] * planes[k]


def clear(points: np.ndarray, hulls, most: int = 60) -> tuple[np.ndarray, np.ndarray]:
    """Which of the points inside the hulls to move (up to `most` a hull), and where to, off them."""
    index, to = [np.zeros(0, int)], [np.zeros((0, 3))]
    for hull in hulls:
        hit, out = push_out(points, hull)
        i = np.flatnonzero(hit)
        if len(i):
            i = i[spread(points[i], most)]
            index.append(i)
            to.append(out[i])
    return np.concatenate(index), np.vstack(to)


def wall_pairs(derived: Path, bp3d: Path, stand: Warp, lie: Warp, rays: tuple, middle: tuple[Trunk, Trunk], bones: tuple) -> tuple[np.ndarray, np.ndarray]:
    """His muscle wall under the skin points `rays` (as `skin_pairs` gives them), and hers. The belly's is looked for
    towards the spine, so that what is as far round in both stays so; the rest straight in from the skin."""
    muscles = cover([m for v in part_meshes("muscles", bp3d).values() for m in v])
    wide = middle[1]
    front = (np.abs(wide.round(rays[1])[0]) < FRONT) & (rays[1][:, 2] > wide.front[0, 2]) & (rays[1][:, 2] < wide.front[-1, 2])
    out = []
    for part, trunks in ((front, middle), (~front, (None, None))):
        a, b, na, nb = (r[part] for r in rays)
        if trunks[0]:
            na, nb = trunks[0].inward(a), trunks[1].inward(b)
        his, hers = his_wall(a, na, muscles), her_wall(b, nb, derived / "ct" / "vhf-ct-370.nii.gz", stand, lie)
        hers[off_bone(his, hers, *bones) > PROUD_MM] = np.nan
        his, hers = even(his, a, na, 25.0, trunks[0]), even(hers, b, nb, 45.0, trunks[1])
        ok = np.isfinite(his).all(1) & np.isfinite(hers).all(1) & (off_bone(his, hers, *bones) > -PRESSED_MM)
        out.append((his[ok], hers[ok]))
    return np.vstack([h for h, _ in out]), np.vstack([h for _, h in out])


def inner_pairs(
    derived: Path, bp3d: Path, report: Mapping, skin: tuple, warp, mine: Mapping, middle: tuple[Trunk, Trunk], bones: tuple
) -> tuple[np.ndarray, ...]:
    """Control points under the skin of the trunk: the muscle wall's, in place of the skin's own there, and the organs'.
    `skin` is `skin_pairs`: the first SKIN_POINTS of it are control points, and the wall is looked for under all;
    `warp(a, b)` makes the map with more points; `middle` is his trunk's and hers, `bones` their bones' control points.
    Returns the skin points to keep, the wall's pairs, the organs', and the
    organs' misses."""
    sa, sb, na, nb = skin
    trunk = np.flatnonzero((sb[:, 2] > TRUNK[0]) & (sb[:, 2] < TRUNK[1]) & (np.abs(sb[:, 0]) < TRUNK[2]))
    stand, lie = standing(derived, report)
    wa, wb = wall_pairs(derived, bp3d, stand, lie, (sa[trunk], sb[trunk], na[trunk], nb[trunk]), middle, bones)
    few = spread(wa, WALL_POINTS)
    wa, wb = wa[few], wb[few]
    keep = np.setdiff1d(np.arange(min(len(sa), SKIN_POINTS)), trunk)
    his = part_points("organs", bp3d, lambda n: any(n.startswith(w) for v in ORGANS.values() for w in v))
    his = {k: np.vstack([p for n, p in his.items() if n.startswith(v)]) for k, v in ORGANS.items()}
    hers = {k: mine["rectum"] if k == "rectum" else trimesh.load(derived / "organs" / f"{k}.ply", process=False) for k in ORGANS}
    lobes = his_lobes(LOBES)
    his.update(lobes)
    hers.update({k: mine[k] for k in lobes})
    oa, ob, misses = organ_pairs(his, hers, warp(wa, wb, keep))
    return keep, wa, wb, oa, ob, misses


def write(derived: Path, report: Mapping) -> dict:
    from totalsegmentator.map_to_binary import class_map

    stand, _ = standing(derived, report)
    out = derived / "organs"
    out.mkdir(exist_ok=True)
    found = organs(derived, stand, class_map["total"])
    for name, mesh in found.items():
        mesh.export(out / f"{name}.ply")
    volumes = {n: round(float(m.volume) / 1000, 1) for n, m in found.items()}
    (out / "organs.json").write_text(json.dumps(volumes, indent=2))
    return volumes
