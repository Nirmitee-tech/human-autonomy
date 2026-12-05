"""Turn TotalSegmentator bone masks into surface meshes (OBJ, millimetres, scanner RAS frame).

Only bones are kept. Each mask is lightly smoothed before the surface is taken so the
1 mm voxel steps do not show; the smoothing changes the bone outline by well under 1 mm.
"""
import sys, pathlib, json
import numpy as np, nibabel as nib, trimesh
from scipy.ndimage import gaussian_filter
from skimage.measure import marching_cubes
BONE_PREFIXES = ('rib_', 'vertebrae_', 'humerus_', 'scapula_', 'clavicula_', 'femur_', 'hip_',
                 'skull', 'sternum', 'costal_cartilages', 'sacrum')
def mesh_from_mask(mask, affine):
    soft = gaussian_filter(mask.astype(np.float32), 0.7)
    verts, faces, _, _ = marching_cubes(soft, 0.5)
    verts = (affine @ np.c_[verts, np.ones(len(verts))].T).T[:, :3]
    m = trimesh.Trimesh(verts, faces, process=True)
    if np.linalg.det(affine[:3, :3]) < 0: m.invert()  # keep normals pointing outward
    return m
def main(seg_dir, out_dir):
    seg, out = pathlib.Path(seg_dir), pathlib.Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    report = {}
    for p in sorted(seg.glob('*.nii.gz')):
        name = p.name[:-7]
        if not name.startswith(BONE_PREFIXES): continue
        img = nib.load(p); mask = np.asarray(img.dataobj) > 0
        if mask.sum() < 50: report[name] = 'empty'; continue
        m = mesh_from_mask(mask, img.affine)
        m.export(out / f'{name}.obj')
        report[name] = {'faces': len(m.faces), 'watertight': bool(m.is_watertight)}
    json.dump(report, open(out / 'report.json', 'w'), indent=1)
    print(len(report), 'bones')
if __name__ == '__main__':
    main(*sys.argv[1:3])
