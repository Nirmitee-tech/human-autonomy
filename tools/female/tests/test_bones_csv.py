import csv
import re
from pathlib import Path

HERE = Path(__file__).parent.parent
BONES = HERE / "bones.csv"
MALE = HERE.parent / "pipeline" / "curation" / "skeleton-parts.csv"

VARIANTS = {"variant:sixth-lumbar-vertebra", "variant:intervertebral-disk-of-sixth-lumbar-vertebra"}
METHODS = {"ct-segmentation", "template-fit", "registered-mesh"}
DATASETS = {"HuBMAP VH_F v1.10", "Denver VHF", "VHF CT"}
LICENCES = {"CC BY 4.0", "NLM Terms and Conditions"}

# file_id order: rows sorted by source (ct, denver, hubmap, template), then by part_id, numbered VF0001...
# The ids never change once assigned: add new bones at the end, never renumber.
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
        assert r["dataset"] in DATASETS, r
        assert r["licence"] in LICENCES, r
        assert r["source_key"], r


def test_both_variants_present():
    assert VARIANTS <= {r["part_id"] for r in rows()}


TRIPLES = {
    "hubmap": ("registered-mesh", "HuBMAP VH_F v1.10", "CC BY 4.0"),
    "ct": ("ct-segmentation", "VHF CT", "NLM Terms and Conditions"),
    "template": ("template-fit", "VHF CT", "NLM Terms and Conditions"),
    "denver": ("registered-mesh", "Denver VHF", "CC BY 4.0"),
}
RIGHT_HUMERUS = "FMA23130"
NO_FEMALE_ROW = {
    "FMA74050", "FMA74052", "FMA74048", "FMA74051", "FMA74053", "FMA74049",  # ear ossicles
    "FMA7488",  # xiphoid process
}
ORD = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth"]
TOES = {"big": 1, "second": 2, "third": 3, "fourth": 4, "little": 5}


def male():
    return {r["id"]: r for r in csv.DictReader(MALE.open())}


def test_source_determines_method_dataset_licence():
    for r in rows():
        expected = TRIPLES[r["source"]]
        if r["part_id"] == RIGHT_HUMERUS:
            assert r["source"] == "ct"
            expected = ("template-fit", "VHF CT", "NLM Terms and Conditions")
        assert (r["method"], r["dataset"], r["licence"]) == expected, r


def test_template_source_key_is_male_mesh_ids():
    m = male()
    template = [r for r in rows() if r["source"] == "template"]
    assert template
    for r in template:
        assert r["source_key"] == m[r["part_id"]]["male_mesh_ids"], r


def test_hubmap_source_keys_exist_in_manifest():
    import json

    import pytest

    manifest = HERE / ".cache" / "derived" / "hubmap-bones" / "manifest.json"
    if not manifest.exists():
        pytest.skip(f"{manifest} not present (local-only HuBMAP extract)")
    data = json.loads(manifest.read_text())
    nodes = {b["node"].removeprefix("VH_F_") for b in (data["bones"] if isinstance(data, dict) else data)}
    for r in rows():
        if r["source"] == "hubmap":
            assert r["source_key"] in nodes, r


def test_row_count_and_parts_without_female_row():
    rs = rows()
    assert len(rs) == 270
    covered = {r["part_id"] for r in rs}
    assert set(male()) - covered == NO_FEMALE_ROW


def _name_number(name):
    for i, w in enumerate(ORD, 1):
        if re.search(rf"\b{w}\b", name):
            return i
    for w, i in TOES.items():
        if re.search(rf"\b{w} toe\b", name):
            return i
    return None


KIND_WORDS = {  # source_key stem -> word that must appear in the catalog name
    "rib": "rib", "costal_cartilage": "costal cartilage", "clavicula": "clavicle", "scapula": "scapula",
    "humerus": "humerus", "femur": "femur", "patella": "patella", "tibia": "tibia", "fibula": "fibula",
    "sesamoid": "sesamoid", "navicular": "navicular", "calcaneus": "calcaneus", "cuboid": "cuboid",
    "intermediate_cuneiform": "intermediate cuneiform", "lateral_cuneiform": "lateral cuneiform",
    "medial_cuneiform": "medial cuneiform", "talus": "talus", "metatarsal": "metatarsal",
    "distal_phalanx_toe": "distal phalanx", "middle_phalanx_toe": "middle phalanx",
    "proximal_phalanx_toe": "proximal phalanx",
}


def test_ct_and_denver_keys_agree_with_catalog_name():
    m = male()
    checked = 0
    for r in rows():
        if r["source"] not in ("ct", "denver"):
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
    assert checked == 44 + 62
