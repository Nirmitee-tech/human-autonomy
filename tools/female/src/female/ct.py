"""Convert the NLM Visible Human Female normal CT (GE raw slices) into NIfTI volumes.

The CT was taken in two series on 22 Sep 1993:
  * series 370: head first, from the top of the head down to the thighs;
  * series 371: feet first, from the thighs down to the feet. Its table origin
    was reset, so its S coordinates restart and cannot be stacked under 370.
Each series is written as its own volume, in its own scanner frame.

Within a series the reconstruction field of view changes (250 mm for the head,
480 mm for the torso, 370 mm for the legs), so every slice is resampled about the
image centre onto one in-plane grid per series.

Usage: python -I -m female ct <nlm-vhf-ct cache dir> <output dir> [--spacing MM]
"""

from __future__ import annotations

import json
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

import nibabel as nib
import numpy as np
from scipy import ndimage

HEADER_BYTES = 3416
MATRIX = 512
AIR_HU = -1024


@dataclass
class Slice:
    number: int  # file number, c_vfNNNN
    series: int
    s_mm: float  # S coordinate of the plane (patient frame of its series)
    fov_mm: float  # width of the reconstructed square
    entry: str  # 'head' | 'feet'
    corners: tuple[float, ...]  # TLHC R,A ; TRHC R,A ; BRHC R,A


def _field(text: str, label: str) -> str:
    m = re.search(rf"^{re.escape(label)}\.*:\s*(.*)$", text, re.M)
    if not m:
        raise ValueError(f"header field missing: {label}")
    return m.group(1).strip()


def parse_header(path: Path) -> Slice:
    text = path.read_text(errors="replace")
    number = int(re.search(r"c_vf(\d+)", path.name).group(1))
    series = int(re.search(r"CT Recon \w+/(\d+)/", _field(text, "Text")).group(1))
    entry = "feet" if "Feet" in _field(text, "Patient Entry") else "head"
    corners = tuple(
        float(_field(text, f"{axis} Coord of {corner} Hand Corner"))
        for corner in ("Top Left", "Top Right", "Bottom Right")
        for axis in ("R", "A")
    )
    width = abs(corners[0] - corners[2])
    if abs(width - float(_field(text, "Display Field of view - X (mm)"))) > 0.5:
        raise ValueError(f"{path.name}: corner span {width} disagrees with the field of view")
    return Slice(number, series, float(_field(text, "Center S coord of Plane image")), width, entry, corners)


def read_pixels(path: Path) -> np.ndarray:
    """HU values of one slice; accepts the .fre.Z file (Unix compress) or an uncompressed .fre.

    A .Z file is decompressed with `gzip -dc`: gzip reads Unix compress (LZW) files on macOS and Linux alike, where
    `uncompress` is often not installed (it gives the same bytes; checked on the real slices, 2026-12-06)."""
    if path.suffix == ".Z":
        raw = subprocess.run(["gzip", "-dc", str(path)], check=True, capture_output=True).stdout
    else:
        raw = path.read_bytes()
    expected = HEADER_BYTES + MATRIX * MATRIX * 2
    if len(raw) != expected:
        raise ValueError(f"{path.name}: {len(raw)} bytes, expected {expected}")
    a = np.frombuffer(raw[HEADER_BYTES:], dtype=">u2").reshape(MATRIX, MATRIX)
    return a.astype(np.int16) + AIR_HU  # stored value 0 is -1024 HU


def resample_slice(hu: np.ndarray, fov_mm: float, grid_fov_mm: float, grid_n: int) -> np.ndarray:
    """Scale a slice about its centre from its own field of view onto the common grid."""
    src_px = fov_mm / MATRIX
    dst_px = grid_fov_mm / grid_n
    # output pixel centre (k + 0.5) * dst_px measured from the grid edge, re-centred on the
    # image centre, then expressed in source pixel units.
    k = (np.arange(grid_n) + 0.5) * dst_px - grid_fov_mm / 2
    src = (k + fov_mm / 2) / src_px - 0.5
    rows, cols = np.meshgrid(src, src, indexing="ij")
    out = ndimage.map_coordinates(hu.astype(np.float32), [rows, cols], order=1, mode="constant", cval=AIR_HU)
    return np.round(out).astype(np.int16)


def build_series(slices: list[Slice], ct_dir: Path, spacing: float) -> tuple[np.ndarray, np.ndarray, dict]:
    slices = sorted(slices, key=lambda s: -s.s_mm)  # superior to inferior
    steps = np.diff([s.s_mm for s in slices])
    if not np.allclose(steps, -1.0, atol=1e-3):
        raise ValueError(f"series {slices[0].series}: slices are not 1 mm apart: {sorted(set(np.round(steps, 3)))}")
    grid_fov = max(s.fov_mm for s in slices)
    grid_n = int(round(grid_fov / spacing))
    volume = np.full((grid_n, grid_n, len(slices)), AIR_HU, dtype=np.int16)
    for z, s in enumerate(slices):
        hu = read_pixels(ct_dir / f"c_vf{s.number}.fre.Z")
        # stored rows run anterior -> posterior, columns patient right -> left (TLHC is R+, A+)
        volume[:, :, z] = resample_slice(hu, s.fov_mm, grid_fov, grid_n).T  # [col=x, row=y]
    # Voxel (i, j, k) -> RAS+ mm. Column i runs R -> L (x decreases), row j runs A -> P,
    # slice k runs S -> I. Grid is centred on the scanner axis (R = A = 0).
    px = grid_fov / grid_n
    affine = np.array(
        [
            [-px, 0, 0, grid_fov / 2 - px / 2],
            [0, -px, 0, grid_fov / 2 - px / 2],
            [0, 0, -1.0, slices[0].s_mm],
            [0, 0, 0, 1],
        ]
    )
    meta = {
        "series": slices[0].series,
        "entry": slices[0].entry,
        "files": [slices[0].number, slices[-1].number],
        "s_range_mm": [slices[0].s_mm, slices[-1].s_mm],
        "fov_by_slice": _runs([(s.number, s.fov_mm) for s in slices]),
        "grid": {"n": grid_n, "fov_mm": grid_fov, "pixel_mm": px, "slices": len(slices)},
    }
    return volume, affine, meta


def _runs(pairs: list[tuple[int, float]]) -> list[dict]:
    runs: list[dict] = []
    for number, value in pairs:
        if runs and runs[-1]["fov_mm"] == value:
            runs[-1]["last"] = number
        else:
            runs.append({"first": number, "last": number, "fov_mm": value})
    return runs


def convert(cache: Path, out: Path, spacing: float) -> None:
    ct_dir, header_dir = cache / "normalCT", cache / "headers"
    slices = [parse_header(p) for p in sorted(header_dir.glob("c_vf*.txt"))]
    if len(slices) != 1734:
        raise SystemExit(f"expected 1734 headers, found {len(slices)}")
    by_series: dict[int, list[Slice]] = {}
    for s in slices:
        by_series.setdefault(s.series, []).append(s)
    out.mkdir(parents=True, exist_ok=True)
    report = {}
    for series, group in sorted(by_series.items()):
        if len({s.entry for s in group}) != 1:
            raise SystemExit(f"series {series} mixes head-first and feet-first slices")
        volume, affine, meta = build_series(group, ct_dir, spacing)
        path = out / f"vhf-ct-{series}.nii.gz"
        img = nib.Nifti1Image(volume, affine)
        img.header.set_xyzt_units("mm")
        img.set_qform(affine, code=1)
        img.set_sform(affine, code=1)
        nib.save(img, path)
        report[str(series)] = meta | {"file": path.name}
        print(f"series {series}: {meta['grid']['slices']} slices, entry {meta['entry']}-first -> {path}")
    (out / "ct-series.json").write_text(json.dumps(report, indent=2))
