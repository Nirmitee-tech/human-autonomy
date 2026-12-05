from pathlib import Path

import nibabel as nib
import numpy as np

from female import ct

FIXTURE = Path(__file__).parent / "fixtures" / "c_vf1300.txt"


def test_parse_header():
    s = ct.parse_header(FIXTURE)
    assert (s.number, s.series, s.s_mm, s.fov_mm, s.entry) == (1300, 370, -337, 480, "head")


def test_read_pixels_big_endian(tmp_path):
    raw = bytes(ct.HEADER_BYTES) + np.full((ct.MATRIX, ct.MATRIX), 1024, dtype=">u2").tobytes()
    p = tmp_path / "c_vf1001.fre"
    p.write_bytes(raw)
    hu = ct.read_pixels(p)
    assert hu.dtype == np.int16 and hu.shape == (512, 512)
    assert (hu == 0).all()


def test_read_pixels_rejects_wrong_size(tmp_path):
    p = tmp_path / "c_vf1001.fre"
    p.write_bytes(b"\0" * 100)
    try:
        ct.read_pixels(p)
    except ValueError:
        return
    raise AssertionError("expected ValueError")


def _centroid_and_radii(img, px):
    ys, xs = np.nonzero(img > 0)
    cy, cx = ys.mean(), xs.mean()
    return (cy + 0.5) * px, (cx + 0.5) * px, np.hypot((ys + 0.5) * px - (cy + 0.5) * px, (xs + 0.5) * px - (cx + 0.5) * px)


def test_resample_scales_about_centre():
    # a bright pixel at the centre of a 250 mm slice lands at the centre of the 480 mm grid
    hu = np.full((512, 512), -1024, dtype=np.int16)
    hu[251:261, 251:261] = 1000
    out = ct.resample_slice(hu, 250.0, 480.0, 512)
    cy, cx, _ = _centroid_and_radii(out, 480.0 / 512)
    assert abs(cy - 240) < 1 and abs(cx - 240) < 1

    # a ring of radius 100 mm keeps its radius when resampled onto the bigger grid
    src_px = 250.0 / 512
    yy, xx = np.mgrid[0:512, 0:512]
    r = np.hypot((yy + 0.5) * src_px - 125, (xx + 0.5) * src_px - 125)
    ring = np.where(np.abs(r - 100) < 1.0, 1000, -1024).astype(np.int16)
    out = ct.resample_slice(ring, 250.0, 480.0, 512)
    _, _, radii = _centroid_and_radii(out, 480.0 / 512)
    assert abs(radii.mean() - 100) < 1


def test_affine_orientation(tmp_path, monkeypatch):
    slices = [ct.Slice(1000 + i, 370, -float(i), 480.0, "head", (240, 240, -240, 240, -240, -240)) for i in range(3)]
    monkeypatch.setattr(ct, "read_pixels", lambda path: np.full((512, 512), -1024, dtype=np.int16))
    volume, affine, meta = ct.build_series(slices, tmp_path, 0.9375)
    assert volume.shape == (512, 512, 3)
    assert nib.aff2axcodes(affine) == ("L", "P", "I")
    px = 480.0 / 512
    r, a, s = (affine @ np.array([0, 0, 0, 1]))[:3]
    assert np.isclose(r, 240 - px / 2) and np.isclose(a, 240 - px / 2) and np.isclose(s, 0)
    assert meta["grid"]["slices"] == 3
