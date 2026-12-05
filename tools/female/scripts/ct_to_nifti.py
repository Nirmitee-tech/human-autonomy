"""Stack Visible Human Female CT slices (GE Genesis .fre) into one NIfTI per exam.

Slices come in several fields of view. Each slice is resampled onto one 0.9375 mm
in-plane grid (480 mm field, centred on the scanner axis) so a whole exam is one
volume. Pixels outside a slice's own field are set to air (-1024 HU).
Exam 370 covers head to thighs and exam 371 covers the legs; the patient moved
between them, so they keep separate volumes and are aligned later.
"""
import json, sys, pathlib
import numpy as np, nibabel as nib
from scipy.ndimage import zoom
HDR = 527704 - 512 * 512 * 2
OUT_PX, N = 0.9375, 512
def read(path):
    a = np.frombuffer(path.read_bytes()[HDR:], dtype='>i2').reshape(512, 512).astype(np.int16)
    return a - 1024
def to_grid(img, px):
    if px == OUT_PX: return img
    s = zoom(img.astype(np.float32), px / OUT_PX, order=1)
    out = np.full((N, N), -1024, np.float32)
    o = (N - s.shape[0]) // 2
    out[o:o + s.shape[0], o:o + s.shape[1]] = s
    return out
def main(ct_dir, headers_json, out_dir):
    rows = json.load(open(headers_json))
    out = pathlib.Path(out_dir); out.mkdir(parents=True, exist_ok=True)
    for exam in sorted({r['exam'] for r in rows}):
        rs = sorted([r for r in rows if r['exam'] == exam], key=lambda r: r['loc'])
        by_loc = {}
        for r in rs:  # where fields of view overlap at one location, keep the finer pixel
            if r['loc'] not in by_loc or r['px'] < by_loc[r['loc']]['px']: by_loc[r['loc']] = r
        locs = sorted(by_loc)
        assert all(b - a == 1 for a, b in zip(locs, locs[1:])), 'gap in slice locations'
        vol = np.stack([to_grid(read(pathlib.Path(ct_dir) / (by_loc[l]['file'] + '.fre')), by_loc[l]['px']) for l in locs], axis=-1)
        # array axes: rows = anterior->posterior, cols = right->left (radiological), slices = inferior->superior
        vol = np.transpose(vol, (1, 0, 2))  # axis0 = columns (patient right -> left), axis1 = rows (anterior -> posterior); GE header TLHC is R+125, A+125
        aff = np.diag([-OUT_PX, -OUT_PX, 1.0, 1.0])  # RAS: x falls toward left, y falls toward posterior
        aff[:3, 3] = [N / 2 * OUT_PX, N / 2 * OUT_PX, locs[0]]
        nib.save(nib.Nifti1Image(vol.astype(np.int16), aff), out / f'vhf-ct-exam{int(exam)}.nii.gz')
        print(exam, vol.shape, locs[0], locs[-1])
if __name__ == '__main__':
    main(*sys.argv[1:4])
