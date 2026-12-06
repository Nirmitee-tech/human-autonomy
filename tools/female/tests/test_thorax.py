import numpy as np
import pytest
import trimesh
from shapes import similarity

from female import export, joints, thorax
from female.frames import _apply


@pytest.fixture(scope="module")
def rows():
    return {r.name: r for r in export.load_bones()}


def _box(lo, hi, edge=4.0):
    return trimesh.creation.box(bounds=[lo, hi]).subdivide_to_size(max_edge=edge, max_iter=10)


def _rib_cage(rise_1, rise_10, back_12):
    """Three straight ribs along x (head at x = 0, anterior end at x = 200): rib 1 with a costal cartilage against its
    anterior end and rib 10 (whose cartilage is not its own) each with its vertebra `rise` mm above its head; rib 12
    (a floating rib) with its vertebra `back_12` mm beyond its head, along the rib, where no turn of it can reach."""
    return {
        "Right first rib": _box([0, -5, -5], [200, 5, 5]),
        "First thoracic vertebra": _box([-10, -10, 5 + rise_1], [10, 10, 30 + rise_1]),
        "Right first costal cartilage": _box([200.3, -4, -4], [240, 4, 4]),
        "Right tenth rib": _box([0, -5, -105], [200, 5, -95]),
        "Tenth thoracic vertebra": _box([-10, -10, -95 + rise_10], [10, 10, -70 + rise_10]),
        "Right twelfth rib": _box([0, -5, -205], [200, 5, -195]),
        "Twelfth thoracic vertebra": _box([-30 - back_12, -12, -212], [-back_12, 12, -188]),
    }


def test_seat_ribs_brings_each_rib_to_his_gap(rows):
    """Ribs 1-10 turn (at most 3 degrees) about their junction with their cartilage, or (8-10) about their far end;
    the floating ribs 11 and 12, with no anterior attachment to keep, move (at most 15 mm). Each ends at his gap to
    its vertebra."""
    names = list(_rib_cage(0, 0, 0))
    chosen = [rows[n] for n in names]
    her = {rows[n].file_id: m for n, m in _rib_cage(6.0, 7.0, 7.0).items()}
    his = {rows[n].file_id: m for n, m in _rib_cage(1.0, 2.5, 1.5).items()}
    seated, report = thorax.seat_ribs(her, chosen, his)
    assert set(report) == {"right 1", "right 10", "right 12"}
    one, ten, twelve = report["right 1"], report["right 10"], report["right 12"]
    assert (one["seat"], one["pivot"]) == ("turn", "cartilage") and (ten["seat"], ten["pivot"]) == ("turn", "far end")
    assert np.allclose(one["pivot_mm"], [200.15, 0, 0], atol=1.5) and np.allclose(
        ten["pivot_mm"], [200, 0, -100], atol=3
    )
    assert twelve["seat"] == "translation" and 4.0 < twelve["moved_mm"] <= joints.SEAT_MAX_MM
    assert [abs(r["target_mm"] - t) < 0.3 for r, t in ((one, 1.0), (ten, 2.5), (twelve, 1.5))] == [True] * 3
    for r in (one, ten, twelve):
        assert abs(r["residual_mm"]) < 0.3, r
    for r in (one, ten):
        assert 0 < r["turned_deg"] <= thorax.RIB_TURN_DEG
    assert seated[rows["First thoracic vertebra"].file_id] is her[rows["First thoracic vertebra"].file_id]
    moved = seated[rows["Right twelfth rib"].file_id].vertices - her[rows["Right twelfth rib"].file_id].vertices
    assert np.allclose(moved, moved[0])  # a translation, the whole rib alike
    rib = seated[rows["Right first rib"].file_id]
    gap = joints.joint_gaps({"v": (rib, her[rows["First thoracic vertebra"].file_id])})["v"]["gap_mm"]
    assert abs(gap - 1.0) < 0.3


def _tube(path, radius=4.0, n=60, sections=16):
    """A closed tube along a curve (`path`: t in 0..1 -> point), its cross-sections in planes across it."""
    t = np.linspace(0, 1, n)
    centre = np.array([path(x) for x in t])
    tangent = np.gradient(centre, axis=0)
    tangent /= np.linalg.norm(tangent, axis=1)[:, None]
    side = np.cross(tangent, [0.0, 0, 1])
    side /= np.linalg.norm(side, axis=1)[:, None]
    up = np.cross(side, tangent)
    a = np.linspace(0, 2 * np.pi, sections, endpoint=False)
    ring = centre[:, None, :] + radius * (
        np.cos(a)[None, :, None] * side[:, None, :] + np.sin(a)[None, :, None] * up[:, None, :]
    )
    v = np.vstack([ring.reshape(-1, 3), centre[[0, -1]]])
    faces = []
    for i in range(n - 1):
        for j in range(sections):
            a0, a1 = i * sections + j, i * sections + (j + 1) % sections
            b0, b1 = a0 + sections, a1 + sections
            faces += [[a0, b0, a1], [a1, b0, b1]]
    first, last = len(v) - 2, len(v) - 1
    for j in range(sections):
        faces.append([first, (j + 1) % sections, j])
        k = (n - 1) * sections
        faces.append([last, k + j, k + (j + 1) % sections])
    mesh = trimesh.Trimesh(v, np.array(faces), process=False)
    trimesh.repair.fix_normals(mesh)
    return mesh


def _cartilage_scene():
    """His sternum (in front, +y), his rib's anterior end and his costal cartilage between them: a curved tube from
    inside the rib's end to inside the sternum's side."""
    sternum = _box([-15, 92, -75], [15, 108, 75])
    rib = _box([60, 55, -60], [160, 75, -40])
    a, c, b = np.array([62.0, 65, -50]), np.array([45.0, 105, -75]), np.array([13.0, 100, -40])
    cartilage = _tube(lambda t: (1 - t) ** 2 * a + 2 * t * (1 - t) * c + t**2 * b)
    return sternum, rib, cartilage


def test_fit_cartilage_maps_his_cartilage_between_her_rib_and_sternum():
    """Her rib, sternum and a lateral piece of her cartilage are his, scaled 1.1, turned and moved: the fitted
    template lies on his cartilage so moved, meeting her rib and her sternum."""
    sternum, rib, cartilage = _cartilage_scene()
    S = similarity(1.1, [6.0, -8.0, 10.0], [5.0, -20.0, 300.0])
    her_sternum, her_rib, her_whole = (m.copy().apply_transform(S) for m in (sternum, rib, cartilage))
    lateral = cartilage.triangles_center[:, 0] > 40  # her own piece stops short of the sternum
    piece = trimesh.Trimesh(her_whole.vertices, her_whole.faces[lateral], process=False)
    fitted, report = thorax.fit_cartilage(cartilage, rib, sternum, her_rib, her_sternum, piece)
    assert len(fitted.faces) == len(cartilage.faces)
    d = np.linalg.norm(fitted.vertices - her_whole.vertices, axis=1)
    assert d.mean() < 2.0 and d.max() < 5.0, (d.mean(), d.max())
    assert abs(report["scale"] - 1.1) < 0.08
    gaps = joints.joint_gaps({"rib": (fitted, her_rib), "sternum": (fitted, her_sternum)})
    assert gaps["rib"]["gap_mm"] < 1.0 and gaps["sternum"]["gap_mm"] < 1.0
    assert report["piece_p95_mm"] < 2.0
    # ruling S5: thorax.json records each fit's scale, turn and her piece's p50 and p95
    assert {"scale", "roll_deg", "piece_p50_mm", "piece_p95_mm"} <= set(report)


def test_fit_cartilage_turns_about_its_ends_to_her_piece():
    """Started a half turn off about the line between its ends (her piece curving the other way), the fit still
    finds her piece's side."""
    sternum, rib, cartilage = _cartilage_scene()
    a, b = joints.contact_centre(cartilage, rib), joints.contact_centre(cartilage, sternum)  # his ends
    u = (b - a) / np.linalg.norm(b - a)
    flip = similarity(1.0, np.rad2deg(np.pi) * u, [0, 0, 0])
    flip[:3, 3] = a - flip[:3, :3] @ a
    flipped = cartilage.copy().apply_transform(flip)  # his cartilage bulging the other way
    lateral = flipped.triangles_center[:, 0] > 40
    piece = trimesh.Trimesh(flipped.vertices, flipped.faces[lateral], process=False)
    fitted, report = thorax.fit_cartilage(cartilage, rib, sternum, rib, sternum, piece)
    d = np.linalg.norm(fitted.vertices - flipped.vertices, axis=1)
    assert d.mean() < 2.0, d.mean()
    assert abs(abs(report["roll_deg"]) - 180) < 10


def test_cartilage_rows_are_templates(rows):
    """Every costal cartilage (1-7 of both sides) is a male template fitted between her rib and sternum: BodyParts3D's
    geometry, so BodyParts3D 4.0 under CC BY 4.0 (ruling R43), read from the thorax step's output."""
    for side in ("Right", "Left"):
        for o in ("first", "second", "third", "fourth", "fifth", "sixth", "seventh"):
            r = rows[f"{side} {o} costal cartilage"]
            assert (r.source, r.method, r.dataset, r.licence) == (
                "template",
                "template-fit",
                "BodyParts3D 4.0",
                "CC BY 4.0",
            )
            assert r.source_key.split() == list(r.male_ids)
            assert export.source_path(r, export.DERIVED_DIR).parent.name == "thorax"
    assert thorax.TEMPLATE_CARTILAGES == (1, 2, 3, 4, 5, 6, 7)
    chosen = thorax.cartilage_rows(rows.values())
    assert sorted(r.name for r in chosen) == sorted(
        f"{s} {o} costal cartilage"
        for s in ("Right", "Left")
        for o in ("first", "second", "third", "fourth", "fifth", "sixth", "seventh")
    )


def test_cartilage_template_keeps_his_shape():
    """The fit is a similarity of his mesh: its own shape, scaled."""
    sternum, rib, cartilage = _cartilage_scene()
    S = similarity(0.9, [0, 0, 20.0], [10.0, 0, 0])
    fitted, _ = thorax.fit_cartilage(
        cartilage,
        rib,
        sternum,
        rib.copy().apply_transform(S),
        sternum.copy().apply_transform(S),
        cartilage.copy().apply_transform(S),
    )
    from female.frames import kabsch

    T = kabsch(cartilage.vertices, fitted.vertices, scale=True)
    assert np.abs(_apply(cartilage.vertices, T) - fitted.vertices).max() < 1e-6
