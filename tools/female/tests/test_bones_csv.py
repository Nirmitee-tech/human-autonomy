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
