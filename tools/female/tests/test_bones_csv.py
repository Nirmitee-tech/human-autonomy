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
# The first five were CT-segmented bones; since 2026-12-06 they are the male bones warped onto her CT ones (`ctwarp`):
# their file and part IDs stay, their source and key change.
PINNED = [
    ("VF0001", "FMA13322", "template", "FJ3362"),
    ("VF0002", "FMA13323", "template", "FJ3237"),
    ("VF0003", "FMA13395", "template", "FJ3384"),
    ("VF0004", "FMA13396", "template", "FJ3279"),
    ("VF0005", "FMA23130", "template", "FJ3368"),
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
NO_FEMALE_ROW = {
    "FMA74050", "FMA74052", "FMA74048", "FMA74051", "FMA74053", "FMA74049",  # ear ossicles
    "FMA7488",  # xiphoid process
}
ORD = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth"]
LEG_BONES = ("femur", "patella", "tibia", "fibula")


def male():
    return {r["id"]: r for r in csv.DictReader(MALE.open())}


def test_source_determines_method_dataset_licence():
    """No exception: the right humerus was one (her own left humerus mirrored, VHF CT), but since 2026-12-06 it is the
    male right humerus warped onto that mirrored bone (`ctwarp`), so BodyParts3D's like every template."""
    for r in rows():
        assert (r["method"], r["dataset"], r["licence"]) == TRIPLES[r["source"]], r
    (right,) = [r for r in rows() if r["part_id"] == RIGHT_HUMERUS]
    assert (right["file_id"], right["source"], right["source_key"]) == ("VF0005", "template", "FJ3368")


def test_template_fits_are_all_bodyparts3d():
    """The 207 template-fit rows, all male BodyParts3D bones fitted to her CT, BodyParts3D 4.0 / CC BY 4.0: the skull
    bones, teeth, hyoid, forearms, hands and feet; and (`ctwarp`, `thorax`) the ribs, all 14 costal cartilages, the
    clavicles, scapulae and humeri."""
    fits = [r for r in rows() if r["method"] == "template-fit"]
    assert len(fits) == 207
    assert all(
        (r["source"], r["dataset"], r["licence"]) == ("template", "BodyParts3D 4.0", "CC BY 4.0") for r in fits
    )
    m = male()
    regions = Counter(m[r["part_id"]]["region"] for r in fits)
    assert regions == {
        "Skull": 22, "Teeth": 28, "Neck": 1, "Upper limb": 58 + 2, "Lower limb": 54, "Thoracic cage": 24 + 14,
        "Pectoral girdle": 4,
    }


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
    # no Denver rows (the files never came); no CT rows since 2026-12-06: the 44 bones traced from her CT (ribs,
    # costal cartilages, clavicles, scapulae, humeri) are male templates fitted to them
    assert counts == {"hubmap": 55 + 8, "template": 109 + 54 + 44}
    covered = {r["part_id"] for r in rs}
    assert set(male()) - covered == NO_FEMALE_ROW


def _name_number(name):
    for i, w in enumerate(ORD, 1):
        if re.search(rf"\b{w}\b", name):
            return i
    return None


def _leg_row(r):
    return r["source"] == "hubmap" and r["source_key"].rsplit("_", 1)[0] in LEG_BONES


def test_leg_keys_agree_with_catalog_name():
    """A HuBMAP leg bone's key (`femur_L`) names the male part's bone and side."""
    m = male()
    legs = [r for r in rows() if _leg_row(r)]
    for r in legs:
        bone, letter = r["source_key"].rsplit("_", 1)
        name, side = m[r["part_id"]]["name"].lower(), {"L": "left", "R": "right"}[letter]
        assert bone in name and side in name and m[r["part_id"]]["side"] == side, r
    assert len(legs) == 8


def test_costal_cartilages_are_templates():
    """Every costal cartilage (1-7 of each side) is the male cartilage fitted between her rib and sternum
    (`female.thorax`), at the same file_id and part_id: 6 and 7 because hers stop 17-70 mm short of her sternum (R32),
    1-5 (since 2026-12-06) because hers are rough CT traces."""
    m = male()
    cartilages = [r for r in rows() if "costal cartilage" in m[r["part_id"]]["name"].lower()]
    assert len(cartilages) == 14
    for r in cartilages:
        assert r["source"] == "template" and r["source_key"] == m[r["part_id"]]["male_mesh_ids"], r
    assert sorted(_name_number(m[r["part_id"]]["name"].lower()) for r in cartilages) == sorted(2 * list(range(1, 8)))
    fixed = {"VF0028": "FMA8194", "VF0030": "FMA8221", "VF0032": "FMA8248", "VF0034": "FMA8275"}  # 6 and 7, R32
    assert {r["file_id"]: r["part_id"] for r in cartilages if r["file_id"] in fixed} == fixed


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
