import nibabel as nib
import numpy as np
import pytest
from scipy.spatial.transform import Rotation
from shapes import box, sample

from female import chain
from female.ctbones import surface
from female.frames import _apply, kabsch

# --- the articulated fit -------------------------------------------------------------------------------------------

# A three-segment finger along -z: (length, rx, ry) per segment, 2 mm joint gaps. Each segment is an elliptic
# capsule with a knob on its back (+y) near its base, so that its pose is fully determined.
SEGMENTS = {"proximal": (40.0, 5.0, 4.0), "middle": (26.0, 4.5, 3.6), "distal": (18.0, 4.0, 3.2)}
GAP = 2.0


def _bases(segs=SEGMENTS):
    out, z = {}, 0.0
    for key, (length, _, _) in segs.items():
        out[key] = z
        z -= length + GAP
    return out


def _inside(points, key, segs=SEGMENTS):
    """Which template-frame points lie inside segment `key` (straight, its base tip at _bases()[key])."""
    length, rx, ry = segs[key]
    p = points - [0, 0, _bases(segs)[key]]
    zc = np.clip(p[:, 2], -(length - ry), -ry)
    core = (p[:, 0] / rx) ** 2 + (p[:, 1] / ry) ** 2 + ((p[:, 2] - zc) / ry) ** 2 <= 1
    knob = np.linalg.norm(p - [0, ry, -ry - 2.5], axis=1) <= 2.2
    return core | knob


def _template(segs=SEGMENTS):
    """Straight segments as meshes, each meshed from its own fine voxel grid."""
    out = {}
    for key, (length, rx, _) in segs.items():
        lo = np.array([-rx - 4, -rx - 4, _bases(segs)[key] - length - 4])
        shape = (np.array([2 * rx + 8, 2 * rx + 8, length + 8]) / 0.5).astype(int)
        affine = np.diag([0.5, 0.5, 0.5, 1.0])
        affine[:3, 3] = lo
        ijk = np.argwhere(np.ones(shape, bool))
        inside = _inside(nib.affines.apply_affine(affine, ijk), key, segs).reshape(shape)
        out[key] = surface(inside, affine)
    return out


def _turn(centre, deg):
    T = np.eye(4)
    T[:3, :3] = Rotation.from_euler("x", deg, degrees=True).as_matrix()
    T[:3, 3] = centre - T[:3, :3] @ centre
    return T


def _bent(degs, place, segs=SEGMENTS):
    """Each segment's 4x4 (template -> target): bent at each joint (about its centre) by `degs` (one angle per joint,
    or one for all), then `place`d."""
    degs = np.broadcast_to(degs, len(segs) - 1)
    poses, T = {}, np.eye(4)
    for n, key in enumerate(segs):
        poses[key] = place @ T
        if n < len(degs):
            joint = np.array([0, 0, _bases(segs)[key] - segs[key][0] - GAP / 2])
            T = T @ _turn(joint, degs[n])
    return poses


def _target(poses, keys, segs=SEGMENTS):
    """A CT-like mask of the posed segments `keys`, and its affine."""
    bottom = -sum(length + GAP for length, _, _ in segs.values()) - 5
    corners = np.array([[x, y, z] for x in (-9, 9) for y in (-9, 9) for z in (5, bottom)], float)
    world = np.vstack([_apply(corners, T) for T in poses.values()])
    lo, hi = world.min(0) - 6, world.max(0) + 6
    affine = np.diag([-0.9375, -0.9375, -1.0, 1.0])
    affine[:3, 3] = [hi[0], hi[1], hi[2]]
    shape = np.ceil((hi - lo) / [0.9375, 0.9375, 1.0]).astype(int)
    pts = nib.affines.apply_affine(affine, np.argwhere(np.ones(shape, bool)))
    mask = np.zeros(len(pts), bool)
    for key in keys:
        mask |= _inside(_apply(pts, np.linalg.inv(poses[key])), key, segs)
    return mask.reshape(shape), affine


PLACE = np.eye(4)
PLACE[:3, :3] = 0.9 * Rotation.from_rotvec(np.deg2rad([8.0, -12.0, 15.0])).as_matrix()  # she is smaller
PLACE[:3, 3] = [12.0, -8.0, 20.0]


@pytest.mark.slow
def test_fit_chain_articulated():
    template = _template()
    truth = _bent(40, PLACE)
    mask, affine = _target(truth, SEGMENTS)
    out, report = chain.fit_chain(template, mask, affine, order=list(SEGMENTS))
    poses = {}
    for key, mesh in template.items():
        assert np.array_equal(out[key].faces, mesh.faces)
        moved = _apply(mesh.vertices, truth[key])
        rms = np.sqrt(((out[key].vertices - moved) ** 2).sum(1).mean())
        assert rms < 1.0, (key, rms)
        poses[key] = kabsch(mesh.vertices, out[key].vertices, scale=True)
        assert report["bones"][key]["passed"], report["bones"][key]
    for parent, child in [("proximal", "middle"), ("middle", "distal")]:
        joint = np.array([[0, 0, _bases()[child] + GAP / 2]])
        gap = np.linalg.norm(_apply(joint, poses[parent]) - _apply(joint, poses[child]))
        assert gap < 2.0, (child, gap)
    assert report["failed"] == []


@pytest.mark.slow
def test_fit_chain_fails_a_bone_missing_from_the_scan():
    template = _template()
    truth = _bent(40, PLACE)
    mask, affine = _target(truth, ["proximal", "middle"])  # the tip is missing from the scan
    top = _apply(template["proximal"].vertices.mean(0)[None], truth["proximal"])[0, 2] + 5
    S = nib.affines.apply_affine(affine, np.argwhere(np.ones(mask.shape, bool)))[:, 2].reshape(mask.shape)
    seen = S <= top  # and the scan stops across the first segment, about a third of the way down
    start = truth["proximal"].copy()
    start[:3, :3] = Rotation.from_rotvec(np.deg2rad([4.0, 0, 0])).as_matrix() @ start[:3, :3]
    start[:3, 3] += [2.0, -2.0, 1.0]  # a fair start, at her size (as the arm's forearm gets)
    starts = {"proximal": [start]}
    out, report = chain.fit_chain(template, mask & seen, affine, order=list(SEGMENTS), seen=seen, starts=starts)
    assert report["failed"] == ["distal"]
    assert report["bones"]["distal"]["p95_mm"] > report["bones"]["distal"]["gate_mm"]
    assert 0.5 <= report["bones"]["proximal"]["seen"] < 0.9  # judged on the part the scan saw
    for key in ("proximal", "middle"):  # and fitted by it, not slid into view
        rms = np.sqrt(((out[key].vertices - _apply(template[key].vertices, truth[key])) ** 2).sum(1).mean())
        assert rms < 1.0, (key, rms)
    assert set(out) == set(SEGMENTS)  # every bone comes back; the report says which to keep


def test_a_bone_lying_on_an_earlier_bones_bone_fails():
    shaft = box([12, 12, 80], [0, 0, 0])  # her one bone, and the template bone fitted onto it
    on_top = box([6, 6, 30], [0, 0, 0]).apply_translation([0, 5.0, 0])  # a later bone half sunk into its surface
    mask = np.zeros((40, 40, 100), bool)
    mask[14:26, 14:26, 10:90] = True  # 1 mm voxels; the shaft, centred on (19.5, 19.5, 49.5)
    affine = np.eye(4)
    affine[:3, 3] = [-19.5, -19.5, -49.5]
    target = surface(mask, affine)
    tgt = sample(target, 20000, seed=1)

    def look(points):
        return np.ones(len(points), bool)

    out = chain._measure({"shaft": shaft, "on_top": on_top}, target, tgt, look)
    assert out["shaft"]["bone_to_ct"]["p95"] < 1.5 and out["shaft"]["ct_to_bone"]["p95"] < 1.5
    p95 = out["on_top"]["bone_to_ct"]["p95"]
    assert p95 is None or p95 > chain.GATE_P95_MM  # her bone there is the shaft's: none is left for it


# A forearm and a two-bone hand: the hand is its own group, placed from where the forearm ends.
ARM = {"forearm": (90.0, 7.0, 5.0), "metacarpal": (40.0, 5.0, 4.0), "phalanx": (26.0, 4.5, 3.6)}


@pytest.mark.slow
def test_fit_chain_groups():
    template = _template(ARM)
    truth = _bent([60, 40], PLACE, ARM)  # the wrist bent by 60 degrees, the finger by 40
    mask, affine = _target(truth, ARM, ARM)
    start = PLACE.copy()
    start[:3, :3] = Rotation.from_rotvec(np.deg2rad([0, 0, 10])).as_matrix() @ PLACE[:3, :3]
    start[:3, 3] += [4.0, -3.0, 5.0]  # a fair guess at the forearm, at her size: 10 degrees and 7 mm off
    groups = [["forearm"], ["metacarpal", "phalanx"]]
    starts = {"forearm": [start]}
    out, report = chain.fit_chain(template, mask, affine, order=list(ARM), starts=starts, groups=groups)
    for key, mesh in template.items():
        rms = np.sqrt(((out[key].vertices - _apply(mesh.vertices, truth[key])) ** 2).sum(1).mean())
        assert rms < 1.0, (key, rms)
    assert [g["bones"] for g in report["groups"]] == groups
    assert report["failed"] == []
