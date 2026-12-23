"""The female source zip: every bone of bones.csv, re-posed to the male stance, as a BodyParts3D-style OBJ.

Each step before this one leaves her bones as RAS-mm PLYs in its own directory (`source_path`). `run` loads all 270,
simplifies any over MAX_TRIANGLES (`decimate`), re-poses them to the male BodyParts3D skeleton (`female.repose`), moves
them into BodyParts3D's frame (`frames.RAS_TO_BP3D`: rigid, so its order against the re-pose does not matter) and
writes `out/vhf-skeleton-v2.zip` (`write_source`): one `<file_id>.obj` per bone, with the header the pipeline reads
(File ID, Concept ID, English name) and a normal per vertex, and `manifest.json` (each bone's part, source, source
IDs, method, dataset, licence, triangles and sha256). The entries are sorted and stamped with a fixed time, so the same
bones give the same bytes.

Three gates guard the zip, and nothing is written unless all pass:

- Sides: every sided bone's centroid on its own side (BodyParts3D: the patient's right is -X). Run on the re-posed
  bones: as she lay in the CT, her left big toe crossed the midline.
- Junctions (`junction_pairs`): where bones from different sources or steps meet (rib and costal cartilage, cartilage
  and sternum, rib and vertebra, the clavicle and the manubrium and scapula, the hips, shoulders, elbows, knees,
  patellae and ankles), the gap (`joints.joint_gaps`: the least signed distance; negative where they overlap) at most
  the pair's limit: the male template's own gap there, at her scale, plus joints.JUNCTION_SLACK_MM, and never under
  joints.JUNCTION_MIN_MM (`junction_limits`, `joints.junction_limit`).
- Scapulae (`scapula_rib_gate`): no scapula reaches more than joints.DEPTH_MM inside a rib. The re-pose turns each
  shoulder girdle over her ribcage (`repose.Clear`).

`export.json` also records the shoulders' numbers, hers and his (`shoulder_numbers`).
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import zipfile
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import trimesh
from scipy.spatial import cKDTree

from female import ctwarp, hubmap, repose
from female.frames import RAS_TO_BP3D, _apply
from female.joints import (
    DEPTH_MM,
    JUNCTION_MIN_MM,
    SignedDistance,
    _points,
    bone_end,
    joint_gaps,
    junction_limit,
)
from female.limbs import BONES_CSV, MALE_CSV, ORDINALS
from female.skull import SKULL_REGIONS
from female.warp import BP3D_DIR, TOOLS, load_bp3d

DERIVED_DIR = TOOLS / "female" / ".cache" / "derived"
OUT_DIR = TOOLS / "female" / "out"
ZIP_NAME = "vhf-skeleton-v2.zip"
ZIP_TIME = (1980, 1, 1, 0, 0, 0)  # every entry's timestamp: the zip's bytes depend on the bones alone
MIN_TRIANGLES = 2_000  # a bone is simplified (quadric decimation) to its male counterpart's triangles, at least
# this many (`triangle_caps`)
# her variants take the triangle count of his part they follow
VARIANT_MALE = {
    "variant:sixth-lumbar-vertebra": "Fifth lumbar vertebra",
    "variant:intervertebral-disk-of-sixth-lumbar-vertebra": "Intervertebral disk of fifth lumbar vertebra",
}
MIDLINE_MM = 10.0  # a sided bone whose male counterpart's centroid lies this near the midline...
CROSS_MM = 2.0  # ...may cross it by this much (the side gate)
# junctions at joints: a bone may reach at most joints.DEPTH_MM inside the other (the junctions' gap limits:
# joints.JUNCTION_MIN_MM, joints.JUNCTION_SLACK_MM)
JOINT_KINDS = ("hip", "shoulder", "sternoclavicular", "acromioclavicular", "elbow-radius", "elbow-ulna", "knee")
JOINT_KINDS += ("ankle-tibia", "ankle-fibula")
END_KINDS = ("acromioclavicular",)  # junctions measured from the bone's end (`joints.bone_end`), not its nearest point
HEAD_PERCENTILE = 88.0  # the humeral head's centre: the mean of the humerus's vertices from this height percentile up
VARIANT_NAMES = {
    "variant:sixth-lumbar-vertebra": "Sixth lumbar vertebra",
    "variant:intervertebral-disk-of-sixth-lumbar-vertebra": "Intervertebral disk of sixth lumbar vertebra",
}
# QC colours: her bones by side (a swapped side shows as a colour out of place against his), and in the overlay hers
# ivory over his blue
SIDE_COLOURS = {"left": (0.45, 0.65, 1.0), "right": (1.0, 0.55, 0.45), "midline": (0.92, 0.9, 0.82)}
HER_COLOUR, HIS_COLOUR = (0.95, 0.92, 0.8), (0.35, 0.55, 1.0)
QC_PIXEL_MM = 2.0


class ExportError(RuntimeError):
    """The bones cannot be exported: an input is missing, or a gate fails."""


@dataclass(frozen=True)
class BoneRow:
    """A row of bones.csv, with its male part's English name, side and region (from the male catalog; a `variant:`
    part, which has none, is named by VARIANT_NAMES and lies on the midline of the vertebral column) and his
    BodyParts3D file IDs (`male_ids`; none for a variant, nor for her coccyx)."""

    file_id: str
    part_id: str
    source: str
    source_key: str
    method: str
    dataset: str
    licence: str
    name: str
    side: str
    region: str
    male_ids: tuple[str, ...]


def load_bones(path: Path = BONES_CSV, male_csv: Path = MALE_CSV) -> list[BoneRow]:
    """The rows of bones.csv, in its order, each with its male part's name, side, region and mesh IDs."""
    with open(male_csv, newline="") as fh:
        male = {r["id"]: r for r in csv.DictReader(fh)}
    rows = []
    with open(path, newline="") as fh:
        for r in csv.DictReader(fh):
            fields = {k: r[k] for k in ("file_id", "part_id", "source", "source_key", "method", "dataset", "licence")}
            if r["part_id"] in VARIANT_NAMES:
                part = {"name": VARIANT_NAMES[r["part_id"]], "side": "midline", "region": "Vertebral column"}
                rows.append(BoneRow(**fields, **part, male_ids=()))
            elif r["part_id"] in male:
                m = male[r["part_id"]]
                part = {"name": m["name"], "side": m["side"], "region": m["region"]}
                rows.append(BoneRow(**fields, **part, male_ids=tuple(m["male_mesh_ids"].split())))
            else:
                raise ValueError(f"{r['file_id']}: part {r['part_id']!r} is in neither the male catalog nor a variant")
    return rows


# --- inputs ----------------------------------------------------------------------------------------------------------


def source_path(row: BoneRow, derived: Path = DERIVED_DIR) -> Path:
    """Where the step that makes a row's bone leaves it: `<source_key>.ply` (RAS mm) in
    `ctwarp/` (the ribs, clavicles, scapulae and humeri: the male bones warped onto her CT ones, `female.ctwarp`),
    `legs/` (every lower-limb bone: HuBMAP's leg bones refitted on the stitched CT, superseding the hubmap step's,
    and the feet), `hubmap-placed/` (HuBMAP's other bones), `skull/` (the head's templates), `limbs/` (the forearms'
    and hands') or `thorax/` (the costal cartilages fitted from the male's, `female.thorax`)."""
    if row.source == "ct":
        sub = "ctbones"
    elif row.source == "template" and ctwarp.target_key(row.name):
        sub = "ctwarp"
    elif row.region == "Lower limb" and row.source in ("hubmap", "template"):
        sub = "legs"
    elif row.source == "hubmap":
        sub = "hubmap-placed"
    elif row.source == "template" and row.region in SKULL_REGIONS:
        sub = "skull"
    elif row.source == "template" and row.region == "Upper limb":
        sub = "limbs"
    elif row.source == "template" and row.region == "Thoracic cage":
        sub = "thorax"
    else:
        raise ExportError(f"{row.file_id}: no step makes a {row.source} bone of the {row.region} region")
    return Path(derived) / sub / f"{row.source_key}.ply"


def source_ids(row: BoneRow) -> list[str]:
    """A row's IDs in the dataset its geometry comes from (the package's `PartModel.sourceIds`, the manifest's
    `source_ids`): a template's BodyParts3D 4.0 file IDs (`FJ...`, one per male mesh); a HuBMAP bone's united-GLB node
    names (`VH_F_...`: its own, then a femur's condyle patches, `hubmap.node_names`)."""
    if row.source == "ct":
        return [f"TotalSegmentator:{row.source_key}"]
    if row.source == "template":
        return row.source_key.split()
    if row.source == "hubmap":
        return hubmap.node_names(row.source_key)
    raise ExportError(f"{row.file_id}: unknown source {row.source!r}")


def source_paths(rows: Sequence[BoneRow], derived: Path = DERIVED_DIR) -> dict[str, Path]:
    """Each row's input (`source_path`), by file ID. Fails if one is missing or two rows share one."""
    paths = {r.file_id: source_path(r, derived) for r in rows}
    missing = [f"{r.file_id} ({paths[r.file_id]})" for r in rows if not paths[r.file_id].is_file()]
    if missing:
        raise ExportError(f"{len(missing)} input(s) missing: " + ", ".join(missing))
    if len(set(paths.values())) != len(paths):
        raise ExportError("two rows share one input")
    return paths


def triangle_caps(rows: Sequence[BoneRow], male_faces: Mapping[str, int]) -> dict[str, int]:
    """Each row's triangle cap: its male counterpart's triangles (`male_faces`: BodyParts3D file ID -> triangles, summed
    over the part's meshes), at least MIN_TRIANGLES. A variant takes the part of his it follows (VARIANT_MALE); a part
    he has not (her coccyx) the floor."""
    by_name = {r.name: r for r in rows}
    caps = {}
    for r in rows:
        ids = by_name[VARIANT_MALE[r.part_id]].male_ids if r.part_id in VARIANT_MALE else r.male_ids
        caps[r.file_id] = max(sum(male_faces[i] for i in ids), MIN_TRIANGLES)
    return caps


def decimate(mesh: trimesh.Trimesh, max_triangles: int) -> trimesh.Trimesh:
    """The mesh if it has at most `max_triangles`, else a quadric-decimated copy with that many, its coincident
    corners welded first (`triangle_caps`: the pipeline simplifies every mesh again by a ratio, so a bone larger than
    his would weigh more in the GLB)."""
    if len(mesh.faces) <= max_triangles:
        return mesh
    welded = trimesh.Trimesh(np.array(mesh.vertices, float), np.array(mesh.faces, np.int64), process=False)
    welded.merge_vertices()  # a mesh whose triangles keep their own corners (HuBMAP's discs) cannot be simplified
    welded.remove_unreferenced_vertices()
    out = welded.simplify_quadric_decimation(face_count=max_triangles)
    if len(out.faces) > max_triangles:
        raise ExportError(f"decimation left {len(out.faces)} triangles, over {max_triangles}")
    return trimesh.Trimesh(out.vertices, out.faces, process=False)


def to_bp3d(meshes: Mapping[str, trimesh.Trimesh], frame: np.ndarray = RAS_TO_BP3D) -> dict[str, trimesh.Trimesh]:
    """RAS-mm meshes moved into BodyParts3D's frame (`frames.RAS_TO_BP3D`, a rotation: faces keep their winding)."""
    return {
        k: trimesh.Trimesh(_apply(m.vertices, frame), m.faces.copy(), process=False) for k, m in meshes.items()
    }


# --- gates -----------------------------------------------------------------------------------------------------------


def side_gate(
    bones: Mapping[str, trimesh.Trimesh], rows: Sequence[BoneRow], male_x: Mapping[str, float] | None = None
) -> dict[str, dict]:
    """Every sided bone's centroid (BodyParts3D frame) on its side: a right bone's at X < 0, a left one's at X > 0. A
    bone whose male counterpart's centroid (`male_x`: file ID -> his X, mm) lies within MIDLINE_MM of the midline
    may also cross it by up to CROSS_MM (a left incisor, a nasal bone); without `male_x`, none may."""
    out = {}
    for r in rows:
        if r.side not in ("left", "right"):
            continue
        x = float(bones[r.file_id].centroid[0])
        his = None if male_x is None else male_x.get(r.file_id)
        tolerance = CROSS_MM if his is not None and abs(his) <= MIDLINE_MM else 0.0
        out[r.file_id] = {
            "side": r.side,
            "centroid_x_mm": round(x, 2),
            "male_x_mm": None if his is None else round(his, 2),
            "tolerance_mm": tolerance,
            "passed": bool(x < tolerance if r.side == "right" else x > -tolerance),
        }
    return out


def junction_pairs(rows: Collection[BoneRow]) -> dict[str, tuple[str, tuple[str, ...]]]:
    """The junctions between bones of different sources or steps, among `rows`: name -> (a bone, the bones it meets),
    as file IDs. A pair is left out unless all its bones are among `rows`.

    Per side: rib k with thoracic vertebra k (1-12) and, for k = 1-7, with costal cartilage k; costal cartilage k (1-7)
    with the sternum and manubrium (whichever is nearer); the femur's head with the hip bone; the humerus's head with
    the scapula; the clavicle with the manubrium (sternoclavicular) and, from its acromial end, with the scapula
    (acromioclavicular: `junction_gaps`); the radius and the ulna with the humerus; the tibia and the patella with the
    femur; the talus with the tibia and with the fibula."""
    by_name = {r.name: r.file_id for r in rows}
    spec = {}
    for side in ("right", "left"):
        S = side.capitalize()
        for k, o in enumerate(ORDINALS, 1):
            spec[f"rib-vertebra {side} {k}"] = (f"{S} {o} rib", (f"{o.capitalize()} thoracic vertebra",))
            if k <= 7:
                spec[f"rib-cartilage {side} {k}"] = (f"{S} {o} rib", (f"{S} {o} costal cartilage",))
                spec[f"cartilage-sternum {side} {k}"] = (f"{S} {o} costal cartilage", ("Body of sternum", "Manubrium"))
        spec[f"hip {side}"] = (f"{S} femur", (f"{S} hip bone",))
        spec[f"shoulder {side}"] = (f"{S} humerus", (f"{S} scapula",))
        spec[f"sternoclavicular {side}"] = (f"{S} clavicle", ("Manubrium",))
        spec[f"acromioclavicular {side}"] = (f"{S} clavicle", (f"{S} scapula",))  # from its acromial end
        spec[f"elbow-radius {side}"] = (f"{S} radius", (f"{S} humerus",))
        spec[f"elbow-ulna {side}"] = (f"{S} ulna", (f"{S} humerus",))
        spec[f"knee {side}"] = (f"{S} tibia", (f"{S} femur",))
        spec[f"patella {side}"] = (f"{S} patella", (f"{S} femur",))
        spec[f"ankle-tibia {side}"] = (f"{S} talus", (f"{S} tibia",))
        spec[f"ankle-fibula {side}"] = (f"{S} talus", (f"{S} fibula",))
    return {
        name: (by_name[bone], tuple(by_name[f] for f in meets))
        for name, (bone, meets) in spec.items()
        if bone in by_name and all(f in by_name for f in meets)
    }


def junction_gaps(
    bones: Mapping[str, trimesh.Trimesh], pairs: Mapping[str, tuple[str, tuple[str, ...]]]
) -> dict[str, dict]:
    """Each pair's gap and depth (`joints.joint_gaps`: the bone to the union of the bones it meets). At a joint
    (JOINT_KINDS) the depth is measured both ways and the deeper taken. A one-way check can miss a head that
    passes through a thin wall. The gap stays the first way's.

    An END_KINDS pair is measured from the bone's end nearer the other (`joints.bone_end`): the acromioclavicular
    joint from the clavicle's acromial end, its lateral 15 mm. The clavicle's nearest approach to the scapula may lie
    elsewhere, at the coracoid, some 35 mm medial of the joint."""
    fixed = {meets: trimesh.util.concatenate([bones[k] for k in meets]) for _, meets in pairs.values()}

    def moving(name: str) -> trimesh.Trimesh:
        bone, meets = pairs[name]
        return bone_end(bones[bone], fixed[meets]) if name.split()[0] in END_KINDS else bones[bone]

    joint = {n for n in pairs if n.split()[0] in JOINT_KINDS}
    one = {n: (moving(n), fixed[m]) for n, (b, m) in pairs.items() if n not in joint}
    out = joint_gaps(one)
    for name, g in joint_gaps({n: (moving(n), fixed[pairs[n][1]]) for n in joint}, both=True).items():
        out[name] = {
            "gap_mm": g["forward_gap_mm"],
            "depth_mm": g["depth_mm"],
            "forward_gap_mm": g["forward_gap_mm"],
            "reverse_gap_mm": g["reverse_gap_mm"],
            "forward_depth_mm": round(max(0.0, -g["forward_gap_mm"]), 3),
            "reverse_depth_mm": round(max(0.0, -g["reverse_gap_mm"]), 3),
        }
    return {n: out[n] for n in pairs}


def junction_limits(male_gaps: Mapping[str, dict], scales: Mapping[str, float] | None = None) -> dict[str, float]:
    """Each pair's gap limit: the male template's gap there (`male_gaps`, `junction_gaps` of his bones) times her
    scale for the pair (`scales`; 1 if not given: her own bones, not a scaled template), plus JUNCTION_SLACK_MM, and at
    least JUNCTION_MIN_MM."""
    scales = scales or {}
    return {name: junction_limit(g["gap_mm"], scales.get(name, 1.0)) for name, g in male_gaps.items()}


def junction_gate(gaps: Mapping[str, dict], limits: Mapping[str, float]) -> dict[str, dict]:
    """Each pair's gap at most its limit (`limits`, else JUNCTION_MIN_MM); at a joint (JOINT_KINDS) its depth also at
    most joints.DEPTH_MM."""
    out = {}
    for name, g in gaps.items():
        limit = limits.get(name, JUNCTION_MIN_MM)
        depth_limit = DEPTH_MM if name.split()[0] in JOINT_KINDS else None
        passed = g["gap_mm"] <= limit and (depth_limit is None or g["depth_mm"] <= depth_limit)
        out[name] = {**g, "limit_mm": limit, "depth_limit_mm": depth_limit, "passed": bool(passed)}
    return out


def scapula_rib_gate(bones: Mapping[str, trimesh.Trimesh], rows: Collection[BoneRow]) -> dict[str, dict]:
    """Per side whose scapula and ribs are among `rows`: how deep the scapula's points (its vertices and dense surface
    samples, as `joints.depth_inside`) reach inside each of that side's ribs (`joints.SignedDistance`, 0 if not at
    all). It passes if the deepest is at most joints.DEPTH_MM. Returns, per side, the scapula, the deepest rib it
    enters (None if none) and its depth, every rib it enters (file ID -> mm), the limit and the verdict."""
    by_name = {r.name: r.file_id for r in rows}
    out = {}
    for side in ("right", "left"):
        S = side.capitalize()
        scapula = by_name.get(f"{S} scapula")
        ribs = [by_name[n] for n in (f"{S} {o} rib" for o in ORDINALS) if n in by_name]
        if scapula is None or not ribs:
            continue
        points = _points(bones[scapula])
        depth = {k: round(max(0.0, -float(SignedDistance(bones[k])(points).min())), 3) for k in ribs}
        deepest = max(depth, key=depth.get)
        out[side] = {
            "scapula": scapula,
            "rib": deepest if depth[deepest] > 0 else None,
            "depth_mm": depth[deepest],
            "ribs_entered_mm": {k: d for k, d in depth.items() if d > 0},
            "limit_mm": DEPTH_MM,
            "passed": bool(depth[deepest] <= DEPTH_MM),
        }
    return out


def shoulder_numbers(bones: Mapping[str, trimesh.Trimesh], rows: Collection[BoneRow]) -> dict[str, dict]:
    """The shoulders' numbers, per side, in BodyParts3D's frame (mm; +X the patient's left, +Y posterior, +Z up):

    - the clavicle's axis, the principal axis of its vertices pointing laterally: its elevation, atan2(z, hypot(x,
      y)), and its sweep backwards, atan2(y, |x|) (degrees);
    - heights over the sternal notch (the manubrium's highest vertex): the humeral head's centre (the mean of the
      humerus's vertices from its HEAD_PERCENTILE height percentile up), and the scapula's top and bottom."""
    by_name = {r.name: r.file_id for r in rows}
    notch = float(bones[by_name["Manubrium"]].vertices[:, 2].max())
    out = {}
    for side, lateral in (("right", -1.0), ("left", 1.0)):
        S = side.capitalize()
        v = np.asarray(bones[by_name[f"{S} clavicle"]].vertices, float)
        axis = np.linalg.svd(v - v.mean(0), full_matrices=False)[2][0]
        axis = axis if axis[0] * lateral > 0 else -axis
        humerus = np.asarray(bones[by_name[f"{S} humerus"]].vertices, float)
        head = humerus[humerus[:, 2] >= np.percentile(humerus[:, 2], HEAD_PERCENTILE)].mean(0)
        scapula = np.asarray(bones[by_name[f"{S} scapula"]].vertices, float)[:, 2]
        out[side] = {
            "clavicle_elevation_deg": round(float(np.rad2deg(np.arctan2(axis[2], np.hypot(axis[0], axis[1])))), 2),
            "clavicle_sweep_deg": round(float(np.rad2deg(np.arctan2(axis[1], abs(axis[0])))), 2),
            "humeral_head_above_notch_mm": round(float(head[2] - notch), 2),
            "scapula_top_above_notch_mm": round(float(scapula.max() - notch), 2),
            "scapula_bottom_above_notch_mm": round(float(scapula.min() - notch), 2),
            "sternal_notch_z_mm": round(notch, 2),
        }
    return out


def shoulders(
    her: Mapping[str, trimesh.Trimesh],
    his: Mapping[str, trimesh.Trimesh],
    rows: Collection[BoneRow],
    segments: Mapping[str, dict],
) -> dict[str, dict]:
    """Per side, hers re-posed and his (`her`, `his`: file ID -> mesh in BodyParts3D's frame):

    - the shoulders' numbers (`shoulder_numbers`), the scapula's deepest reach inside a rib (`scapula_rib_gate`) and
      the acromioclavicular gap and depth, from the clavicle's acromial end (`joints.bone_end`), as the junction gate
      measures them;
    - her clavicle's elevation and humeral head's height off his;
    - from `repose`'s log (`segments`): her shoulder girdle's turn; whether, after it, a limit was past; her scapula's
      seat on the clavicle and turn about the acromioclavicular joint; the girdle's move; and her elbow's seat, how
      far it moved the forearm and its limit."""
    by_name = {r.name: r.file_id for r in rows}
    numbers = {"female": shoulder_numbers(her, rows), "male": shoulder_numbers(his, rows)}
    ribs = {"female": scapula_rib_gate(her, rows), "male": scapula_rib_gate(his, rows)}
    out = {}
    for side in ("right", "left"):
        S = side.capitalize()
        both = {}
        for who, bones in (("female", her), ("male", his)):
            clavicle, scapula = bones[by_name[f"{S} clavicle"]], bones[by_name[f"{S} scapula"]]
            ac = joint_gaps({"ac": (bone_end(clavicle, scapula), scapula)}, both=True)["ac"]
            both[who] = numbers[who][side] | {
                "scapula_rib_depth_mm": ribs[who][side]["depth_mm"],
                "acromioclavicular_gap_mm": ac["forward_gap_mm"],
                "acromioclavicular_depth_mm": ac["depth_mm"],
            }
        girdle = segments.get(f"shoulder girdle {side}", {})
        clear = girdle.get("clear", {})
        seat, turn = clear.get("seat") or {}, clear.get("turn") or {}
        elbow = segments.get(f"forearm {side}", {}).get("seat", {})
        out[side] = {
            **both,
            "clavicle_elevation_off_male_deg": round(
                both["female"]["clavicle_elevation_deg"] - both["male"]["clavicle_elevation_deg"], 2
            ),
            "humeral_head_off_male_mm": round(
                both["female"]["humeral_head_above_notch_mm"] - both["male"]["humeral_head_above_notch_mm"], 2
            ),
            "girdle": {
                "turn_deg": girdle.get("turn_deg"),
                "axis_off_deg": girdle.get("axis_off_deg"),
                "out_of_limits_after_turn": clear.get("needed"),
                "acromioclavicular_seat_mm": seat.get("translation_mm"),
                "acromioclavicular_seat_moved_mm": seat.get("moved_mm", 0.0),
                "acromioclavicular_turn_deg": turn.get("turned_deg", 0.0),
                "acromioclavicular_rotation_deg": turn.get("rotation_deg"),
                "acromioclavicular_turn_limit_deg": turn.get("limit_deg"),
                "translation_mm": clear.get("translation_mm"),
                "moved_mm": clear.get("moved_mm"),
                "passed": clear.get("passed"),
            },
            "elbow_seat": {"moved_mm": elbow.get("moved_mm"), "limit_mm": elbow.get("limit_mm")},
        }
    return out


# --- writing ---------------------------------------------------------------------------------------------------------


def vertex_normals(mesh: trimesh.Trimesh) -> np.ndarray:
    """Unit normals per vertex (trimesh's: the mean of its faces'). Where those cancel (a fin of two opposite
    triangles) or no face uses the vertex, an adjacent face's normal is taken, else the nearest good vertex's."""
    normals = np.nan_to_num(np.asarray(mesh.vertex_normals, float))
    bad = np.linalg.norm(normals, axis=1) < 0.5
    if bad.any():
        faces = mesh.face_normals
        for v in np.flatnonzero(bad):
            for f in mesh.vertex_faces[v]:
                if f >= 0 and np.linalg.norm(faces[f]) > 0.5:
                    normals[v], bad[v] = faces[f], False
                    break
    if bad.any() and (~bad).any():
        near = cKDTree(mesh.vertices[~bad]).query(mesh.vertices[bad])[1]
        normals[bad] = normals[~bad][near]
    return normals


def obj_bytes(row: BoneRow, mesh: trimesh.Trimesh) -> bytes:
    """A bone as an OBJ in BodyParts3D's style: a `#` header (File ID, Concept ID, English name, and the row's
    source, source IDs, method, dataset and licence), then `v`, `vn` (one per vertex) and `f a//a b//b c//c` lines."""
    header = {
        "File ID": row.file_id,
        "Concept ID": row.part_id,
        "English name": row.name,
        "Source": f"{row.source} {row.source_key}",
        "Source IDs": " ".join(source_ids(row)),
        "Method": row.method,
        "Dataset": row.dataset,
        "Licence": row.licence,
        "Frame": "BodyParts3D mm (+X patient left, -Y anterior, +Z superior)",
    }
    return mesh_obj(header, mesh)


def mesh_obj(header: Mapping[str, str], mesh: trimesh.Trimesh) -> bytes:
    """Encode a posed mesh with the header fields read by the TypeScript pipeline."""
    buf = io.StringIO()
    buf.write("".join(f"# {k} : {v}\n" for k, v in header.items()))
    normals = vertex_normals(mesh)
    np.savetxt(buf, np.asarray(mesh.vertices, float), fmt="v %.4f %.4f %.4f")
    np.savetxt(buf, normals, fmt="vn %.6f %.6f %.6f")
    np.savetxt(buf, np.repeat(np.asarray(mesh.faces) + 1, 2, axis=1), fmt="f %d//%d %d//%d %d//%d")
    return buf.getvalue().encode()


def _zip(path: Path, entries: Mapping[str, bytes]) -> None:
    """Write `entries` (name -> bytes) as a zip, sorted, each stamped ZIP_TIME, through a temporary file."""
    tmp = path.with_suffix(".tmp")
    with zipfile.ZipFile(tmp, "w") as z:
        for name in sorted(entries):
            info = zipfile.ZipInfo(name, date_time=ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o644 << 16
            z.writestr(info, entries[name], compresslevel=9)
    os.replace(tmp, path)


def write_source(
    bones: Mapping[str, trimesh.Trimesh],
    rows: Sequence[BoneRow],
    out_dir: Path = OUT_DIR,
    limits: Mapping[str, float] | None = None,
    report: dict | None = None,
    male_x: Mapping[str, float] | None = None,
) -> Path:
    """Gate and write the source zip (`out_dir/ZIP_NAME`): one `<file_id>.obj` (`obj_bytes`) per row, from `bones`
    (file ID -> mesh in BodyParts3D's frame, one per row), and `manifest.json`. The gates (`side_gate`, then
    `junction_gate` of `junction_pairs`, each pair's limit from `limits` or JUNCTION_MIN_MM, then `scapula_rib_gate`)
    must pass first: all are run, and every failure is named. `male_x` (file ID -> his centroid's X) lets near-midline
    bones cross by CROSS_MM (`side_gate`). A zip of an earlier run is removed either way. Given a `report`, the gates'
    results go in it. Returns the zip's path."""
    rows = sorted(rows, key=lambda r: r.file_id)
    if set(bones) != {r.file_id for r in rows}:
        raise ExportError("the bones are not the rows' bones, one each")
    path = Path(out_dir) / ZIP_NAME
    path.unlink(missing_ok=True)
    sides = side_gate(bones, rows, male_x)
    pairs = junction_pairs(rows)
    gate = junction_gate(junction_gaps(bones, pairs), limits or {})
    scapulae = scapula_rib_gate(bones, rows)
    if report is not None:
        report["sides"] = sides
        report["junctions"] = {name: {**g, "bones": [pairs[name][0], *pairs[name][1]]} for name, g in gate.items()}
        report["scapula_ribs"] = scapulae
    failed = [
        f"side gate: {k} ({s['side']}, centroid X {s['centroid_x_mm']} mm)" for k, s in sides.items() if not s["passed"]
    ]
    failed += [
        f"junction gate: {n} (gap {g['gap_mm']} mm, limit {g['limit_mm']}; depth {g['depth_mm']} mm, limit "
        f"{g['depth_limit_mm']})"
        for n, g in gate.items()
        if not g["passed"]
    ]
    failed += [
        f"scapula-rib gate: {side} ({s['scapula']} {s['depth_mm']} mm inside {s['rib']}, limit {s['limit_mm']})"
        for side, s in scapulae.items()
        if not s["passed"]
    ]
    if failed:
        raise ExportError(f"{len(failed)} gate failure(s): " + "; ".join(failed))
    entries, manifest = {}, {}
    for r in rows:
        data = obj_bytes(r, bones[r.file_id])
        entries[f"{r.file_id}.obj"] = data
        manifest[r.file_id] = {
            "part_id": r.part_id,
            "source": r.source,
            "source_ids": source_ids(r),
            "method": r.method,
            "dataset": r.dataset,
            "licence": r.licence,
            "triangles": len(bones[r.file_id].faces),
            "sha256": hashlib.sha256(data).hexdigest(),
        }
    entries["manifest.json"] = (json.dumps(manifest, indent=1, sort_keys=True) + "\n").encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    _zip(path, entries)
    return path


# --- the run ---------------------------------------------------------------------------------------------------------


def template_scales(derived: Path) -> dict[str, float]:
    """Her scale for each scaled male template group, as the steps that built them recorded it: the arms'
    (`limbs/limbs.json`) and the feet's (`legs/legs.json`)."""
    arm = json.loads((Path(derived) / "limbs" / "limbs.json").read_text())["scale"]["value"]
    foot = json.loads((Path(derived) / "legs" / "legs.json").read_text())["scale"]["value"]
    return {"arm": arm, "foot": foot}


def pair_scales(pairs: Collection[str], scales: Mapping[str, float]) -> dict[str, float]:
    """The scale of each junction pair whose bone is a scaled male template (`template_scales`): an elbow's (radius,
    ulna) the arms', an ankle's (talus) the feet's."""
    kinds = {"elbow-radius": "arm", "elbow-ulna": "arm", "ankle-tibia": "foot", "ankle-fibula": "foot"}
    return {name: scales[kinds[name.split()[0]]] for name in pairs if name.split()[0] in kinds}


def render_qc(
    her: Mapping[str, trimesh.Trimesh],
    his: Mapping[str, trimesh.Trimesh],
    rows: Sequence[BoneRow],
    qc_dir: Path,
    pixel: float = QC_PIXEL_MM,
) -> list[Path]:
    """Front, side and back pictures (`qc_dir/export-<view>.png`) of her re-posed skeleton (RAS mm) beside his: hers
    and his coloured by side (SIDE_COLOURS), then the two drawn together (hers ivory, his blue)."""
    from female import qc

    side = {r.file_id: r.side for r in rows}
    his_side = {i: r.side for r in rows for i in r.male_ids}
    every = np.vstack([m.bounds for m in (*her.values(), *his.values())])
    bounds = np.array([every.min(0), every.max(0)])
    qc_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    for view in ("front", "side", "back"):
        screen = qc.Screen(view, bounds, pixel=pixel)
        panels = [
            ("female", [(m, SIDE_COLOURS[side[k]]) for k, m in her.items()]),
            ("male", [(m, SIDE_COLOURS[his_side[k]]) for k, m in his.items()]),
            (
                "both (her ivory)",
                [(m, HER_COLOUR) for m in her.values()] + [(m, HIS_COLOUR) for m in his.values()],
            ),
        ]
        path = qc_dir / f"export-{view}.png"
        qc.save_panels([(f"{view}: {title}", qc.draw(items, screen)[0]) for title, items in panels], path)
        paths.append(path)
    return paths


def run(
    derived: Path = DERIVED_DIR, bp3d_dir: Path = BP3D_DIR, out_dir: Path = OUT_DIR, qc_dir: Path | None = None
) -> dict:
    """Build the source zip:

    - load every bone (`source_paths`) and simplify each to its male counterpart's triangles (`triangle_caps`,
      `decimate`);
    - seat each rib on its vertebra (`thorax.seat_ribs`);
    - re-pose them to the male (`repose.repose` on `repose.skeleton_chains`: the pelvis, the spine's bends, the limbs);
    - draw the QC pictures, then gate and write the zip in BodyParts3D's frame (`write_source`: each junction's limit
      from the male's own gap, `junction_limits`; near-midline bones judged against his centroids).

    Writes `export.json` (the triangles, the rib seats, the re-pose, the shoulders' numbers, the gates, the zip's
    sha256) to `qc_dir` (default `<derived>/export`), whether or not the gates pass. Returns that report."""
    from female import thorax

    (Path(out_dir) / ZIP_NAME).unlink(missing_ok=True)  # a run that fails, however early, leaves no stale zip
    qc_dir = Path(qc_dir) if qc_dir is not None else Path(derived) / "export"
    qc_dir.mkdir(parents=True, exist_ok=True)
    rows = load_bones()
    paths = source_paths(rows, derived)
    loaded = {fid: trimesh.load(p, process=False) for fid, p in paths.items()}
    his = load_bp3d(sorted({i for r in rows for i in r.male_ids}), bp3d_dir)
    caps = triangle_caps(rows, {k: len(m.faces) for k, m in his.items()})
    her = {fid: decimate(m, caps[fid]) for fid, m in loaded.items()}
    his_bones = {r.file_id: trimesh.util.concatenate([his[i] for i in r.male_ids]) for r in rows if r.male_ids}
    her, ribs = thorax.seat_ribs(her, rows, his_bones)
    scales = template_scales(derived)
    log: dict = {}
    posed = repose.repose(her, his, repose.skeleton_chains(rows, scales["arm"]), log)
    pairs = junction_pairs(rows)
    male_gaps = junction_gaps(his_bones, pairs)
    limits = junction_limits(male_gaps, pair_scales(pairs, scales))
    male_x = {fid: float(_apply(m.centroid[None], RAS_TO_BP3D)[0, 0]) for fid, m in his_bones.items()}
    # The pelvis fit sets the pose in the template's coordinates. Set our lateral origin on the
    # donor's axial skeleton, midway between the upper cervical spine and sacrum.
    axial = [posed[r.file_id].centroid[0] for r in rows if r.name in ("Atlas", "Sacrum")]
    frame = RAS_TO_BP3D.copy()
    frame[0, 3] = np.mean(axial)
    posed_bp3d = to_bp3d(posed, frame)
    capped = [name for name, b in log["bends"].items() if b["capped"]]
    report = {
        "inputs": {fid: str(p.relative_to(derived)) for fid, p in paths.items()},
        "triangles": {
            fid: {"input": len(loaded[fid].faces), "cap": caps[fid], "exported": len(her[fid].faces)}
            for fid in sorted(her)
        },
        "triangles_total": sum(len(m.faces) for m in her.values()),
        "male_triangles_total": sum(len(m.faces) for m in his.values()),
        "min_triangles": MIN_TRIANGLES,
        "posed_ras_to_bp3d": frame.tolist(),
        "rib_seats": ribs,
        "repose": log,
        "warnings": [
            f"bend {n}: {log['bends'][n]['per_level_deg']} deg a level, over the {log['bends'][n]['cap_deg']} deg cap "
            "(applied in full)"
            for n in capped
        ],
        "male_junction_gaps": male_gaps,
        "scales": scales,
        "shoulders": shoulders(posed_bp3d, to_bp3d(his_bones), rows, log["segments"]),
        "qc": [str(p) for p in render_qc(posed, his, rows, qc_dir)],
    }
    gates: dict = {}
    try:
        zip_path = write_source(posed_bp3d, rows, out_dir, limits, gates, male_x)
        data = zip_path.read_bytes()
        report |= {"zip": str(zip_path), "zip_bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        report["passed"] = True
    except ExportError as e:
        report |= {"passed": False, "error": str(e)}
        raise
    finally:
        report["gates"] = gates
        (qc_dir / "export.json").write_text(json.dumps(report, indent=1))
    return report
