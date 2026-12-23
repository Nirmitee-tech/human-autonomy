import hashlib
import json
import re
import zipfile
from collections import Counter

import numpy as np
import pytest
import trimesh
from shapes import box

from female import export, joints

# The pipeline's OBJ header rule (tools/pipeline/src/obj.ts readHeader): the leading '#' lines, each `# key : value`.
HEADER_LINE = re.compile(r"^#\s*([^:]+?)\s*:\s*(.*?)\s*$")
HEADER_KEYS = {"file id": "fileId", "concept id": "conceptId", "english name": "name"}


def read_header(text):
    out = {"fileId": "", "conceptId": "", "name": ""}
    for line in text.splitlines():
        if not line.startswith("#"):
            break
        m = HEADER_LINE.match(line)
        if m and m.group(1).lower() in HEADER_KEYS:
            out[HEADER_KEYS[m.group(1).lower()]] = m.group(2)
    return out


@pytest.fixture(scope="module")
def rows():
    return {r.name: r for r in export.load_bones()}


def test_load_bones_names_every_row(rows):
    every = export.load_bones()
    assert len(every) == 270 and len(rows) == 270
    assert rows["Sixth lumbar vertebra"].part_id == "variant:sixth-lumbar-vertebra"
    assert rows["Intervertebral disk of sixth lumbar vertebra"].side == "midline"
    assert rows["Right first rib"].side == "right" and rows["Right first rib"].file_id == "VF0007"
    sesamoid = rows["Sesamoid bone of right foot"]
    assert sesamoid.source_key == "FJ3372 FJ3376" and sesamoid.male_ids == ("FJ3372", "FJ3376")


def test_every_row_resolves_to_one_input(tmp_path, rows):
    """Each bones.csv row is found in exactly one place: its source's step's output. HuBMAP's own leg bones (the hubmap
    step's) are superseded by the legs step's."""
    every = list(rows.values())
    for row in every:
        path = export.source_path(row, tmp_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    for key in ("femur_L", "tibia_R", "patella_L", "fibula_R"):  # the hubmap step's fallbacks, still on disk
        (tmp_path / "hubmap-placed" / f"{key}.ply").touch()
    paths = export.source_paths(every, tmp_path)
    assert len(set(paths.values())) == 270 and all(p.is_file() for p in paths.values())
    assert Counter(p.parent.name for p in paths.values()) == {
        "ctwarp": 30,  # the ribs, clavicles, scapulae and humeri: the male bones warped onto her CT ones
        "hubmap-placed": 53,
        "ctbones": 2,
        "legs": 62,
        "skull": 51,
        "limbs": 58,
        "thorax": 14,  # every costal cartilage
    }
    assert paths[rows["Left femur"].file_id] == tmp_path / "legs" / "femur_L.ply"
    assert paths[rows["Sesamoid bone of left foot"].file_id] == tmp_path / "legs" / "FJ3266 FJ3270.ply"
    assert paths[rows["Right first rib"].file_id] == tmp_path / "ctwarp" / "FJ3334.ply"
    assert paths[rows["Right humerus"].file_id] == tmp_path / "ctwarp" / "FJ3368.ply"
    assert paths[rows["Right first costal cartilage"].file_id] == tmp_path / "thorax" / "FJ3333.ply"
    paths[rows["Right first rib"].file_id].unlink()
    with pytest.raises(export.ExportError, match="FJ3334"):
        export.source_paths(every, tmp_path)


def _midline(rows):
    """Two midline bones (BodyParts3D frame): the sacrum and her sixth lumbar vertebra (a variant)."""
    return {
        rows["Sacrum"].file_id: box([80, 50, 90], [0, 20, 900]),
        rows["Sixth lumbar vertebra"].file_id: box([50, 40, 28], [0, 0, 970]),
    }, [rows["Sacrum"], rows["Sixth lumbar vertebra"]]


def test_export_obj_roundtrip(tmp_path, rows):
    bones, chosen = _midline(rows)
    path = export.write_source(bones, chosen, tmp_path)
    assert path == tmp_path / "vhf-skeleton-v2.zip"
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        assert names == sorted(names) == ["VF0145.obj", "VF0161.obj", "manifest.json"]
        manifest = json.loads(z.read("manifest.json"))
        for row in chosen:
            data = z.read(f"{row.file_id}.obj")
            text = data.decode()
            header = read_header(text)
            assert header == {"fileId": row.file_id, "conceptId": row.part_id, "name": row.name}
            lines = text.splitlines()
            v = np.array([[float(x) for x in s.split()[1:]] for s in lines if s.startswith("v ")])
            vn = np.array([[float(x) for x in s.split()[1:]] for s in lines if s.startswith("vn ")])
            f = [s.split()[1:] for s in lines if s.startswith("f ")]
            mesh = bones[row.file_id]
            assert len(v) == len(vn) == len(mesh.vertices) and len(f) == len(mesh.faces)
            assert np.abs(v - mesh.vertices).max() < 1e-3
            assert np.allclose(np.linalg.norm(vn, axis=1), 1.0, atol=1e-4)
            faces = np.array([[int(c.split("//")[0]) - 1 for c in corners] for corners in f])
            assert (faces == mesh.faces).all()
            entry = manifest[row.file_id]
            assert entry == {
                "part_id": row.part_id,
                "source": row.source,
                "source_ids": export.source_ids(row),
                "method": row.method,
                "dataset": row.dataset,
                "licence": row.licence,
                "triangles": len(mesh.faces),
                "sha256": hashlib.sha256(data).hexdigest(),
            }


def test_obj_header_carries_the_provenance(rows):
    """Below the three lines the pipeline reads, the header names the row's source, its source IDs, method, dataset
    and licence: a template's are BodyParts3D's (ruling R43)."""
    row = rows["Sesamoid bone of right foot"]
    text = export.obj_bytes(row, box([5, 5, 5], [0, 0, 0])).decode()
    assert text.splitlines()[:8] == [
        f"# File ID : {row.file_id}",
        f"# Concept ID : {row.part_id}",
        "# English name : Sesamoid bone of right foot",
        "# Source : template FJ3372 FJ3376",
        "# Source IDs : FJ3372 FJ3376",
        "# Method : template-fit",
        "# Dataset : BodyParts3D 4.0",
        "# Licence : CC BY 4.0",
    ]


def test_source_ids_name_each_bone_in_its_own_dataset(rows):
    """Ruling R43: `source_ids` are the IDs of the data a bone's geometry comes from, in that dataset's own terms (the
    package's `PartModel.sourceIds`): BodyParts3D file IDs for a template (one per male mesh), united-GLB node names
    for HuBMAP (a femur's condyle patches after its own node). The bones once traced from her CT are male templates
    warped onto it (`ctwarp`, `thorax`), so BodyParts3D's."""
    ids = lambda name: export.source_ids(rows[name])  # noqa: E731
    assert ids("Sesamoid bone of right foot") == ["FJ3372", "FJ3376"]
    assert ids("Right first rib") == ["FJ3334"]
    assert ids("Left clavicle") == ["FJ3237"]
    assert ids("Right third costal cartilage") == ["FJ3337"]
    assert ids("Right hip bone") == ["TotalSegmentator:hip_right"]
    assert ids("Sacrum") == ["VH_F_sacrum"]
    assert ids("Sixth lumbar vertebra") == ["VH_F_lumbar_vertebra_6"]
    assert ids("Left femur") == [
        "VH_F_femur_L",
        "VH_F_distal_most_point_of_medial_condyle_L",
        "VH_F_lateral_condyle_of_femur_frontal_L",
        "VH_F_lateral_condyle_of_femur_inf_L",
        "VH_F_lateral_condyle_of_femur_sup_L",
        "VH_F_medial_condyle_of_left_femur_inf",
        "VH_F_medial_condyle_of_left_femur_sup",
    ]
    assert ids("Right tibia") == ["VH_F_tibia_R"]
    # No exception any more: her right humerus is the male right humerus warped onto her left one mirrored.
    right = rows["Right humerus"]
    assert ids("Right humerus") == ["FJ3368"]
    assert (right.method, right.dataset, right.licence) == ("template-fit", "BodyParts3D 4.0", "CC BY 4.0")
    assert ids("Left humerus") == ["FJ3262"]
    # Every row: a template's are its male mesh IDs, a HuBMAP bone's start with its node.
    forms = {"ct": r"TotalSegmentator:hip_(left|right)", "template": r"FJ\d+", "hubmap": r"VH_F_\w+"}
    for row in rows.values():
        got = export.source_ids(row)
        assert got and all(re.fullmatch(forms[row.source], i) for i in got), row
        if row.source == "template":
            assert tuple(got) == row.male_ids, row
        elif row.source == "hubmap":
            assert got[0] == f"VH_F_{row.source_key}", row
    all_ids = [i for row in rows.values() for i in export.source_ids(row)]
    assert len(all_ids) == len(set(all_ids))


def test_export_zip_is_reproducible(tmp_path, rows):
    bones, chosen = _midline(rows)
    a = export.write_source(bones, chosen, tmp_path / "a")
    b = export.write_source({k: m.copy() for k, m in bones.items()}, list(reversed(chosen)), tmp_path / "b")
    assert a.read_bytes() == b.read_bytes()


def _rib(rows, x_shift=0.0, gap=1.0):
    """Her right first rib and its costal cartilage (BodyParts3D frame: the patient's right is -x), `gap` mm apart."""
    rib = box([60, 10, 10], [-60.0 + x_shift, 0, 1200])
    cartilage = box([30, 8, 8], [-30.0 + gap + 15 + x_shift, 0, 1200])
    chosen = [rows["Right first rib"], rows["Right first costal cartilage"]]
    return {chosen[0].file_id: rib, chosen[1].file_id: cartilage}, chosen


def test_export_side_gate(tmp_path, rows):
    bones, chosen = _rib(rows)
    export.write_source(bones, chosen, tmp_path / "ok")
    crossed = dict(bones, **{chosen[0].file_id: box([60, 10, 10], [60.0, 0, 1200])})  # centroid X > 0: the left
    with pytest.raises(export.ExportError, match="VF0007"):
        export.write_source(crossed, chosen, tmp_path / "crossed")
    assert not (tmp_path / "crossed" / "vhf-skeleton-v2.zip").exists()


def test_export_junction_gate(tmp_path, rows):
    bones, chosen = _rib(rows, gap=1.0)
    report = {}
    export.write_source(bones, chosen, tmp_path / "near", report=report)
    gate = report["junctions"]["rib-cartilage right 1"]
    assert gate["passed"] and abs(gate["gap_mm"] - 1.0) < 0.3 and gate["limit_mm"] == export.JUNCTION_MIN_MM
    bones, chosen = _rib(rows, gap=9.0)
    with pytest.raises(export.ExportError, match="rib-cartilage right 1"):
        export.write_source(bones, chosen, tmp_path / "far")
    with pytest.raises(export.ExportError):  # a limit given for the pair still holds it
        export.write_source(bones, chosen, tmp_path / "far", limits={"rib-cartilage right 1": 5.0})
    export.write_source(bones, chosen, tmp_path / "far", limits={"rib-cartilage right 1": 10.0})


def test_junction_limits():
    """Each pair's limit: the male template's gap at her scale plus 2 mm, but never under 3 mm."""
    male = {"elbow-radius left": {"gap_mm": 4.2}, "hip left": {"gap_mm": -1.5}, "knee left": {"gap_mm": 1.2}}
    limits = export.junction_limits(male, {"elbow-radius left": 0.95})
    assert limits == {"elbow-radius left": round(4.2 * 0.95 + 2.0, 3), "hip left": 3.0, "knee left": 3.2}


def test_junction_pairs_cover_bones_csv(rows):
    pairs = export.junction_pairs(list(rows.values()))
    kinds = Counter(name.split()[0] for name in pairs)
    assert kinds == {
        "rib-vertebra": 24,
        "rib-cartilage": 14,
        "cartilage-sternum": 14,
        "hip": 2,
        "shoulder": 2,
        "sternoclavicular": 2,
        "acromioclavicular": 2,
        "elbow-radius": 2,
        "elbow-ulna": 2,
        "knee": 2,
        "patella": 2,
        "ankle-tibia": 2,
        "ankle-fibula": 2,
    }
    moving, fixed = pairs["cartilage-sternum left 1"]
    assert moving == rows["Left first costal cartilage"].file_id
    assert set(fixed) == {rows["Body of sternum"].file_id, rows["Manubrium"].file_id}
    assert pairs["rib-vertebra right 12"] == (
        rows["Right twelfth rib"].file_id,
        (rows["Twelfth thoracic vertebra"].file_id,),
    )
    assert pairs["sternoclavicular left"] == (rows["Left clavicle"].file_id, (rows["Manubrium"].file_id,))
    assert pairs["acromioclavicular right"] == (rows["Right clavicle"].file_id, (rows["Right scapula"].file_id,))


def test_decimate_keeps_small_meshes_and_shrinks_large_ones():
    small = trimesh.creation.icosphere(subdivisions=2)
    assert export.decimate(small, max_triangles=500) is small
    large = trimesh.creation.icosphere(subdivisions=5, radius=20.0)
    out = export.decimate(large, max_triangles=2000)
    assert len(out.faces) <= 2000 and out.is_watertight
    assert np.abs(np.linalg.norm(out.vertices, axis=1) - 20.0).max() < 0.5
    loose = trimesh.Trimesh(
        large.triangles.reshape(-1, 3), np.arange(3 * len(large.faces)).reshape(-1, 3), process=False
    )
    out = export.decimate(loose, max_triangles=2000)  # every triangle its own corners (HuBMAP's discs): welded first
    assert len(out.faces) <= 2000 and out.is_watertight


def test_side_gate_lets_a_near_midline_bone_cross_by_2_mm(rows):
    """A sided bone whose male counterpart lies within 10 mm of the midline may cross it by up to 2 mm; any other
    sided bone may not cross at all."""
    nasal, rib = rows["Left nasal bone"], rows["Left first rib"]
    chosen = [nasal, rib]

    def gate(nasal_x, rib_x, male_x):
        bones = {nasal.file_id: box([6, 6, 20], [nasal_x, -90, 1600]), rib.file_id: box([60, 10, 10], [rib_x, 0, 1300])}
        return export.side_gate(bones, chosen, male_x)

    near = {nasal.file_id: 2.0, rib.file_id: 60.0}
    out = gate(-1.5, 60.0, near)
    assert out[nasal.file_id]["passed"] and out[nasal.file_id]["tolerance_mm"] == 2.0
    assert not gate(-2.5, 60.0, near)[nasal.file_id]["passed"]
    assert not gate(-1.5, 60.0, {nasal.file_id: 15.0, rib.file_id: 60.0})[nasal.file_id]["passed"]
    assert not gate(5.0, -1.0, near)[rib.file_id]["passed"]  # his rib is far from the midline: strict
    assert not gate(-1.5, 60.0, None)[nasal.file_id]["passed"]  # no male centroids given: strict


def test_junction_gate_limits_joint_penetration():
    """At the hips, shoulders (and the clavicle's two joints), elbows, knees and ankles a bone may reach at most 1 mm
    inside the other; elsewhere only the gap is limited."""
    gaps = {
        "hip left": {"gap_mm": -2.0, "depth_mm": 2.0},
        "knee left": {"gap_mm": -0.8, "depth_mm": 0.8},
        "elbow-ulna right": {"gap_mm": -1.2, "depth_mm": 1.2},
        "sternoclavicular left": {"gap_mm": -1.2, "depth_mm": 1.2},
        "acromioclavicular right": {"gap_mm": 2.0, "depth_mm": 0.5},
        "rib-vertebra left 3": {"gap_mm": -2.0, "depth_mm": 2.0},
        "cartilage-sternum left 1": {"gap_mm": -5.0, "depth_mm": 5.0},
    }
    gate = export.junction_gate(gaps, {})
    assert {k: g["passed"] for k, g in gate.items()} == {
        "hip left": False,
        "knee left": True,
        "elbow-ulna right": False,
        "sternoclavicular left": False,
        "acromioclavicular right": True,
        "rib-vertebra left 3": True,
        "cartilage-sternum left 1": True,
    }
    assert gate["hip left"]["depth_limit_mm"] == 1.0 and gate["rib-vertebra left 3"]["depth_limit_mm"] is None


def test_triangle_caps(rows):
    """Each bone's cap: its male counterpart's triangles (all his meshes of the part), at least 2,000; her sixth lumbar
    vertebra and its disc take his fifth's; her coccyx, which he has not, the floor."""
    every = list(rows.values())
    male = {i: 3000 for r in every for i in r.male_ids}
    male |= {"FJ3168": 9000, "FJ3217": 2500, "FJ3372": 700, "FJ3376": 900, rows["Right first rib"].male_ids[0]: 1500}
    caps = export.triangle_caps(every, male)
    assert len(caps) == 270
    assert caps[rows["Sixth lumbar vertebra"].file_id] == 9000
    assert caps[rows["Intervertebral disk of sixth lumbar vertebra"].file_id] == 2500
    assert caps[rows["Coccyx"].file_id] == 2000
    assert caps[rows["Sesamoid bone of right foot"].file_id] == 2000  # 700 + 900, under the floor
    assert caps[rows["Right first rib"].file_id] == 2000 and caps[rows["Left femur"].file_id] == 3000


def _hollow_hip(centre, radius=25.0, wall=1.24):
    outer = trimesh.creation.icosphere(subdivisions=4, radius=radius)
    inner = trimesh.creation.icosphere(subdivisions=4, radius=radius - wall)
    inner.invert()
    return trimesh.util.concatenate([outer, inner]).apply_translation(centre)


def test_junction_gate_sees_a_femur_through_a_hollow_hip_bone(rows):
    """Her hip bone is a hollow cortical shell: a femoral head 5 mm into it reads under 1 mm deep from the femur's
    side (its deepest points are in the hollow), 5 mm from the hip bone's. At a joint the gate takes the deeper."""
    femur, hip = rows["Left femur"], rows["Left hip bone"]
    centre = np.array([100.0, -80, 900])
    bones = {
        hip.file_id: _hollow_hip(centre),
        femur.file_id: trimesh.creation.icosphere(subdivisions=3, radius=10.0).apply_translation(centre + [30.0, 0, 0]),
    }
    gaps = export.junction_gaps(bones, export.junction_pairs([femur, hip]))
    g = gaps["hip left"]
    assert g["forward_depth_mm"] < 1.0 and abs(g["reverse_depth_mm"] - 5.0) < 0.3 and abs(g["depth_mm"] - 5.0) < 0.3
    assert g["gap_mm"] == g["forward_gap_mm"]
    gate = export.junction_gate(gaps, {})
    assert not gate["hip left"]["passed"]
    rib, cartilage = rows["Left first rib"], rows["Left first costal cartilage"]  # not a joint: one way
    one = export.junction_gaps(
        {rib.file_id: box([60, 10, 10], [60, 0, 1200]), cartilage.file_id: box([30, 8, 8], [14, 0, 1200])},
        export.junction_pairs([rib, cartilage]),
    )
    assert set(one["rib-cartilage left 1"]) == {"gap_mm", "depth_mm"}


def test_run_removes_a_stale_zip_first(tmp_path):
    """A run that fails before it writes (here: no inputs) leaves no zip of an earlier run behind."""
    out = tmp_path / "out"
    out.mkdir()
    (out / export.ZIP_NAME).write_bytes(b"stale")
    with pytest.raises(export.ExportError):
        export.run(tmp_path / "derived", out_dir=out, qc_dir=tmp_path / "qc")
    assert not (out / export.ZIP_NAME).exists()


def test_obj_normals_are_never_zero(rows):
    """A vertex whose faces' normals cancel (a fin of two opposite triangles) or that no face uses gets an adjacent
    face's normal, or its nearest vertex's: never `vn 0 0 0`."""
    ball = trimesh.creation.icosphere(subdivisions=2, radius=10.0)
    n = len(ball.vertices)
    fin = np.array([[n, n + 1, n + 2], [n, n + 2, n + 1]])
    vertices = np.vstack([ball.vertices, [[20, 0, 0], [30, 0, 0], [20, 10, 0]], [[0, 0, 15.0]]])  # last: unused
    mesh = trimesh.Trimesh(vertices, np.vstack([ball.faces, fin]), process=False)
    assert (np.linalg.norm(mesh.vertex_normals, axis=1) < 0.5).sum() >= 3
    text = export.obj_bytes(rows["Sacrum"], mesh).decode()
    vn = np.array([[float(x) for x in s.split()[1:]] for s in text.splitlines() if s.startswith("vn ")])
    assert len(vn) == len(vertices) and np.allclose(np.linalg.norm(vn, axis=1), 1.0, atol=1e-4)


def _scapula_on_rib(rows, depth):
    """Her right scapula (a plate behind the rib, BodyParts3D frame: +Y is posterior) reaching `depth` mm into her
    right third rib."""
    scapula, rib = rows["Right scapula"], rows["Right third rib"]
    bones = {
        rib.file_id: box([60, 10, 10], [-80.0, 0, 1300]),
        scapula.file_id: box([40, 6, 60], [-80.0, 8.0 - depth, 1300]),
    }
    return bones, [scapula, rib]


def test_scapula_rib_gate(tmp_path, rows):
    """No scapula may reach more than 1 mm inside a rib: pushed 3 mm into one, the zip is not written; 0.5 mm in, it
    is. Each side's deepest rib is recorded."""
    bones, chosen = _scapula_on_rib(rows, 3.0)
    report = {}
    with pytest.raises(export.ExportError, match="scapula-rib gate: right"):
        export.write_source(bones, chosen, tmp_path / "in", report=report)
    right = report["scapula_ribs"]["right"]
    assert not right["passed"] and abs(right["depth_mm"] - 3.0) < 0.3 and right["limit_mm"] == 1.0
    assert right["rib"] == rows["Right third rib"].file_id and right["scapula"] == rows["Right scapula"].file_id
    assert not (tmp_path / "in" / export.ZIP_NAME).exists()
    bones, chosen = _scapula_on_rib(rows, 0.5)
    report = {}
    export.write_source(bones, chosen, tmp_path / "on", report=report)
    right = report["scapula_ribs"]["right"]
    assert right["passed"] and abs(right["depth_mm"] - 0.5) < 0.3 and set(report["scapula_ribs"]) == {"right"}
    bones, chosen = _scapula_on_rib(rows, -2.0)  # 2 mm clear of the rib: no rib is entered
    clear = export.scapula_rib_gate(bones, chosen)["right"]
    assert clear["passed"] and clear["depth_mm"] == 0.0 and clear["rib"] is None and clear["ribs_entered_mm"] == {}


def _clavicle(side, elevation_deg, sweep_deg):
    """A clavicle (a long thin box) from (+-30, 0, 1395) outwards, rising `elevation_deg` and swept back (+Y)
    `sweep_deg`."""
    s = 1.0 if side == "left" else -1.0
    e, w = np.deg2rad(elevation_deg), np.deg2rad(sweep_deg)
    d = np.array([s * np.cos(e) * np.cos(w), np.cos(e) * np.sin(w), np.sin(e)])
    frame = np.c_[d, np.cross([0, 0, 1.0], d) / np.linalg.norm(np.cross([0, 0, 1.0], d))]
    frame = np.c_[frame, np.cross(frame[:, 0], frame[:, 1])]
    T = np.eye(4)
    T[:3, :3], T[:3, 3] = frame, [s * 30.0, 0, 1395] + 60 * d
    return box([120, 12, 8], [0, 0, 0]).apply_transform(T)


def test_shoulder_numbers(rows):
    """The shoulders' numbers in BodyParts3D's frame: each clavicle's elevation and backward sweep (of its principal
    axis, laterally), and the heights over the sternal notch (the manubrium's top) of the humeral head's centre (the
    mean of the humerus's vertices from its 88th height percentile up) and of the scapula's top and bottom."""
    bones = {rows["Manubrium"].file_id: box([50, 20, 50], [0, -60, 1375])}  # its top, the notch: z = 1400
    for side, s, elevation, sweep in (("left", 1, 20.0, 30.0), ("right", -1, 12.0, 35.0)):
        S = side.capitalize()
        bones[rows[f"{S} clavicle"].file_id] = _clavicle(side, elevation, sweep)
        # an unsubdivided box: its four top corners are the vertices from the 88th percentile up
        bones[rows[f"{S} humerus"].file_id] = trimesh.creation.box([20, 20, 300]).apply_translation(
            [s * 170, 0, 1405 - 150]
        )
        bones[rows[f"{S} scapula"].file_id] = box([80, 10, 180], [s * 110, 60, 1430 - 90])
    out = export.shoulder_numbers(bones, list(rows.values()))
    assert set(out) == {"left", "right"}
    for side, elevation, sweep in (("left", 20.0, 30.0), ("right", 12.0, 35.0)):
        n = out[side]
        assert abs(n["clavicle_elevation_deg"] - elevation) < 0.1 and abs(n["clavicle_sweep_deg"] - sweep) < 0.1, n
        assert abs(n["humeral_head_above_notch_mm"] - 5.0) < 1e-6
        assert abs(n["scapula_top_above_notch_mm"] - 30.0) < 1e-6
        assert abs(n["scapula_bottom_above_notch_mm"] + 150.0) < 1e-6
        assert n["sternal_notch_z_mm"] == 1400.0


def _clavicle_and_scapula(rows, ac_gap):
    """Her left clavicle (a bar from x = 20 to 160 mm, BodyParts3D frame) and her left scapula: its acromion `ac_gap`
    mm beyond the clavicle's lateral end, and its coracoid 1 mm under the clavicle 50 mm medial of that end."""
    clavicle, scapula = rows["Left clavicle"], rows["Left scapula"]
    acromion = box([20, 20, 12], [160 + ac_gap + 10, 0, 1400])
    coracoid = box([12, 12, 20], [110, 0, 1400 - 6 - 1 - 10])
    blade = box([60, 6, 120], [150, 40, 1320])
    bones = {
        clavicle.file_id: box([140, 12, 12], [90, 0, 1400]),
        scapula.file_id: trimesh.util.concatenate([acromion, coracoid, blade]),
    }
    return bones, [clavicle, scapula]


def test_acromioclavicular_gap_is_measured_at_the_clavicles_acromial_end(tmp_path, rows):
    """The AC junction is judged from the clavicle's acromial end (its lateral 15 mm), not from its nearest approach
    to the scapula: a coracoid 1 mm under the clavicle's middle does not pass an acromion 8 mm off its end."""
    bones, chosen = _clavicle_and_scapula(rows, 8.0)
    gaps = export.junction_gaps(bones, export.junction_pairs(chosen))
    assert abs(gaps["acromioclavicular left"]["gap_mm"] - 8.0) < 0.3
    whole = joints.joint_gaps({"ac": (bones[chosen[0].file_id], bones[chosen[1].file_id])})["ac"]
    assert abs(whole["gap_mm"] - 1.0) < 0.3  # the clavicle's nearest approach: the coracoid
    with pytest.raises(export.ExportError, match="acromioclavicular left"):
        export.write_source(bones, chosen, tmp_path / "open")
    bones, chosen = _clavicle_and_scapula(rows, 2.0)
    report = {}
    export.write_source(bones, chosen, tmp_path / "closed", report=report)
    assert abs(report["junctions"]["acromioclavicular left"]["gap_mm"] - 2.0) < 0.3
