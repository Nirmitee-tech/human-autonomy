import csv
import json
import re
import struct
from collections import Counter
from pathlib import Path

import pytest

HERE = Path(__file__).parent.parent
BONES = HERE / "bones.csv"
MALE = HERE.parent / "pipeline" / "curation" / "skeleton-parts.csv"

VARIANTS = {"variant:sixth-lumbar-vertebra", "variant:intervertebral-disk-of-sixth-lumbar-vertebra"}
METHODS = {"ct-segmentation", "template-fit", "registered-mesh"}
# each dataset's licence (the pipeline's female-source.ts PROVENANCE): the only dataset/licence pairs a row may have
LICENCE_OF = {"VHF CT": "NLM Terms and Conditions", "HuBMAP VH_F v1.10": "CC BY 4.0", "BodyParts3D 4.0": "CC BY 4.0"}

# file_id order: the ids were first numbered VF0001... with the rows sorted by source and then part_id; VF0045-VF0106
# were the rows planned for the Denver meshes, which never came, and are now HuBMAP's leg bones and the male template's
# feet, at the same ids. The ids never change once assigned: add new bones at the end, never renumber.
PINNED = [
    ("VF0001", "FMA13322", "ct", "clavicula_right"),
    ("VF0002", "FMA13323", "ct", "clavicula_left"),
    ("VF0003", "FMA13395", "ct", "scapula_right"),
    ("VF0004", "FMA13396", "ct", "scapula_left"),
    ("VF0005", "FMA23130", "ct", "humerus_right"),
]


def rows():
    return list(csv.DictReader(BONES.open()))


def test_part_ids_exist_in_male_catalog():
    male = {r["id"] for r in csv.DictReader(MALE.open())}
    for r in rows():
        assert r["part_id"] in male | VARIANTS, r


def test_file_ids_unique_and_well_formed():
    ids = [r["file_id"] for r in rows()]
    assert len(ids) == len(set(ids))
    assert all(re.fullmatch(r"VF\d{4}", i) for i in ids)
    assert len({r["part_id"] for r in rows()}) == len(ids)


def test_file_ids_are_pinned():
    assert [(r["file_id"], r["part_id"], r["source"], r["source_key"]) for r in rows()[: len(PINNED)]] == PINNED
    assert len(PINNED) == 5


def test_constrained_strings():
    for r in rows():
        assert r["method"] in METHODS, r
        assert r["dataset"] in LICENCE_OF, r
        assert r["licence"] == LICENCE_OF[r["dataset"]], r
        assert r["source_key"], r


def test_both_variants_present():
    assert VARIANTS <= {r["part_id"] for r in rows()}


# Ruling R43: a row's dataset and licence are those of the data its geometry comes from. A template's geometry is
# BodyParts3D's male bone (method template-fit: fitted to her CT), so it is BodyParts3D 4.0 under CC BY 4.0.
TRIPLES = {
    "hubmap": ("registered-mesh", "HuBMAP VH_F v1.10", "CC BY 4.0"),
    "ct": ("ct-segmentation", "VHF CT", "NLM Terms and Conditions"),
    "template": ("template-fit", "BodyParts3D 4.0", "CC BY 4.0"),
}  # every source a row may have (no Denver rows: their files never came)
RIGHT_HUMERUS = "FMA23130"
# The one exception: her right humerus is a template fit, but its template is her own CT-segmented left humerus,
# mirrored (`ctbones.mirror_fit`), not a BodyParts3D bone. It keeps the CT's dataset and licence.
RIGHT_HUMERUS_TRIPLE = ("template-fit", "VHF CT", "NLM Terms and Conditions")
NO_FEMALE_ROW = {
    "FMA74050", "FMA74052", "FMA74048", "FMA74051", "FMA74053", "FMA74049",  # ear ossicles
    "FMA7488",  # xiphoid process
}
ORD = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth"]
LEG_BONES = ("femur", "patella", "tibia", "fibula")


def male():
    return {r["id"]: r for r in csv.DictReader(MALE.open())}


def test_source_determines_method_dataset_licence():
    for r in rows():
        expected = TRIPLES[r["source"]]
        if r["part_id"] == RIGHT_HUMERUS:
            assert (r["file_id"], r["source"], r["source_key"]) == ("VF0005", "ct", "humerus_right")
            expected = RIGHT_HUMERUS_TRIPLE
        assert (r["method"], r["dataset"], r["licence"]) == expected, r


def test_template_fits_are_bodyparts3d_but_the_right_humerus():
    """The 168 template-fit rows: the 167 male BodyParts3D templates (skull bones, teeth, hyoid, forearms, hands, feet,
    costal cartilages 6-7), BodyParts3D 4.0 / CC BY 4.0; and her right humerus, the mirrored copy of her own left
    humerus, VHF CT / NLM Terms and Conditions."""
    fits = [r for r in rows() if r["method"] == "template-fit"]
    assert len(fits) == 168
    bp3d = [r for r in fits if r["dataset"] == "BodyParts3D 4.0"]
    assert len(bp3d) == 167 and all(r["source"] == "template" and r["licence"] == "CC BY 4.0" for r in bp3d)
    (own,) = [r for r in fits if r["dataset"] != "BodyParts3D 4.0"]
    assert (own["part_id"], own["source"], own["source_key"], own["dataset"], own["licence"]) == (
        RIGHT_HUMERUS, "ct", "humerus_right", "VHF CT", "NLM Terms and Conditions",
    )
    m = male()
    regions = Counter(m[r["part_id"]]["region"] for r in bp3d)
    assert regions == {"Skull": 22, "Teeth": 28, "Neck": 1, "Upper limb": 58, "Lower limb": 54, "Thoracic cage": 4}


def test_template_source_key_is_male_mesh_ids():
    m = male()
    template = [r for r in rows() if r["source"] == "template"]
    assert template
    for r in template:
        assert r["source_key"] == m[r["part_id"]]["male_mesh_ids"], r


def test_hubmap_source_keys_are_the_placed_bones():
    """On the real data (skipped without it): the hubmap step's placement.json places exactly the HuBMAP rows' bones."""
    placement = HERE / ".cache" / "derived" / "hubmap-placed" / "placement.json"
    if not placement.exists():
        pytest.skip(f"{placement} not present (git-ignored: `python -m female hubmap` writes it)")
    placed = set(json.loads(placement.read_text())["bones"])
    assert {r["source_key"] for r in rows() if r["source"] == "hubmap"} == placed


def _glb_mesh_nodes(path):
    """The names of a GLB's nodes that carry a mesh, from its JSON chunk alone."""
    with open(path, "rb") as f:
        f.read(12)
        length, _ = struct.unpack("<II", f.read(8))
        nodes = json.loads(f.read(length))["nodes"]
    return {n["name"] for n in nodes if "mesh" in n and "name" in n}


def test_hubmap_source_ids_are_united_glb_nodes():
    """On the real data (skipped without it): every HuBMAP row's source IDs are mesh nodes of the united GLB, and the
    femur patches the extract merges (CONDYLE_PATCH) are exactly FEMUR_PATCHES."""
    from female import export, hubmap

    glb = HERE / ".cache" / "hubmap-vh-f" / "3d-vh-f-united.glb"
    if not glb.exists():
        pytest.skip(f"{glb} not present (git-ignored: `python -m female fetch .cache` downloads it)")
    nodes = _glb_mesh_nodes(glb)
    for r in export.load_bones():
        if r.source == "hubmap":
            assert set(export.source_ids(r)) <= nodes, r
    patches = {n for n in nodes if hubmap.CONDYLE_PATCH.match(n)}
    assert patches == {p for ps in hubmap.FEMUR_PATCHES.values() for p in ps}


def test_row_count_and_parts_without_female_row():
    rs = rows()
    assert len(rs) == 270
    counts = {}
    for r in rs:
        counts[r["source"]] = counts.get(r["source"], 0) + 1
    # no Denver rows (the files never came); costal cartilages 6 and 7 of each side are male templates (R32): her
    # segmented ones stop short of her sternum
    assert counts == {"ct": 44 - 4, "hubmap": 55 + 8, "template": 109 + 54 + 4}
    covered = {r["part_id"] for r in rs}
    assert set(male()) - covered == NO_FEMALE_ROW


def _name_number(name):
    for i, w in enumerate(ORD, 1):
        if re.search(rf"\b{w}\b", name):
            return i
    return None


KIND_WORDS = {  # source_key stem -> word that must appear in the catalog name
    "rib": "rib", "costal_cartilage": "costal cartilage", "clavicula": "clavicle", "scapula": "scapula",
    "humerus": "humerus", "femur": "femur", "patella": "patella", "tibia": "tibia", "fibula": "fibula",
}


def _leg_row(r):
    return r["source"] == "hubmap" and r["source_key"].rsplit("_", 1)[0] in LEG_BONES


def test_ct_and_leg_keys_agree_with_catalog_name():
    m = male()
    checked = 0
    for r in rows():
        if r["source"] != "ct" and not _leg_row(r):
            continue
        name, key = m[r["part_id"]]["name"].lower(), r["source_key"]
        parsed = re.fullmatch(r"([a-z_]+?)(?:_(left|right))?(?:_(\d+))?(?:_([LR]))?", key)
        stem, side_word, number, side_letter = parsed.groups()
        side = side_word or {"L": "left", "R": "right"}[side_letter]
        assert side in name, r
        assert m[r["part_id"]]["side"] == side, r
        assert KIND_WORDS[stem] in name, r
        if number:
            n = int(number)
            expected = _name_number(name)
            assert expected == n, r
        checked += 1
    assert checked == 40 + 8


def test_costal_cartilages_6_and_7_are_templates():
    """Her segmented costal cartilages 6 and 7 stop 17-70 mm short of her sternum: those four rows are the male
    cartilages fitted between her rib and sternum (`female.thorax`), at the same file_id and part_id."""
    m = male()
    rs = {r["file_id"]: r for r in rows()}
    for fid, part in (("VF0028", "FMA8194"), ("VF0030", "FMA8221"), ("VF0032", "FMA8248"), ("VF0034", "FMA8275")):
        r = rs[fid]
        assert r["part_id"] == part and r["source"] == "template", r
        assert r["source_key"] == m[part]["male_mesh_ids"] and "costal cartilage" in m[part]["name"].lower()
        assert _name_number(m[part]["name"].lower()) in (6, 7)
    ct_cartilage = [r for r in rows() if r["source"] == "ct" and r["source_key"].startswith("costal_cartilage")]
    assert sorted(int(r["source_key"].rsplit("_", 1)[1]) for r in ct_cartilage) == [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]


def test_lower_limb_rows():
    """The leg bones are HuBMAP's (refitted on the stitched CT); every foot bone is the male template's."""
    m = male()
    lower = [r for r in rows() if r["part_id"] in m and m[r["part_id"]]["region"] == "Lower limb"]
    assert len(lower) == 62
    legs = [r for r in lower if _leg_row(r)]
    assert sorted(r["source_key"] for r in legs) == sorted(f"{b}_{s}" for b in LEG_BONES for s in "LR")
    feet = [r for r in lower if not _leg_row(r)]
    assert len(feet) == 54 and all(r["source"] == "template" for r in feet)
    assert {r["source_key"] for r in feet if "sesamoid" in m[r["part_id"]]["name"].lower()} == {
        "FJ3372 FJ3376", "FJ3266 FJ3270",
    }
