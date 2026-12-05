"""Fit one rigid transform (rotation + shift, no scaling) that maps CT exam 370 bones onto HuBMAP's female bones.

Both come from the same woman, so a rigid fit should match closely. Thoracic vertebrae T1-T12
and the sacrum are used: their labels agree in both sources. Lumbar labels are left out because
she has six lumbar vertebrae and TotalSegmentator knows only five.
Prints the per-bone surface distance after the fit, so a poor match shows up as a number.
"""
import sys, json, pathlib
import numpy as np, trimesh
from scipy.spatial import cKDTree
PAIRS = [(f'vertebrae_T{i}', f'VH_F_thoracic_vertebra_{i}') for i in range(1, 13)] + [('sacrum', 'VH_F_sacrum')]
def kabsch(a, b):
    ca, cb = a.mean(0), b.mean(0)
    u, _, vt = np.linalg.svd((a - ca).T @ (b - cb))
    d = np.sign(np.linalg.det(vt.T @ u.T))
    r = vt.T @ np.diag([1, 1, d]) @ u.T
    return r, cb - r @ ca
def main(glb, ct_dir, out_json):
    scene = trimesh.load(glb, force='scene')
    hub = {}
    for node in scene.graph.nodes_geometry:
        t, g = scene.graph[node]
        if node in dict(PAIRS).values() or g in dict(PAIRS).values():
            hub[node if node in dict(PAIRS).values() else g] = scene.geometry[g].copy().apply_transform(t)
    ct = {c: trimesh.load(pathlib.Path(ct_dir) / f'{c}.obj') for c, _ in PAIRS}
    # HuBMAP units: detect metres vs millimetres from the sacrum size
    scale = 1000.0 if hub['VH_F_sacrum'].extents.max() < 2 else 1.0
    for m in hub.values(): m.apply_scale(scale)
    a = np.array([ct[c].centroid for c, _ in PAIRS]); b = np.array([hub[h].centroid for _, h in PAIRS])
    r, t = kabsch(a, b)
    src = np.vstack([ct[c].sample(2000, seed=1) for c, _ in PAIRS]); dst = np.vstack([hub[h].sample(2000, seed=1) for _, h in PAIRS])
    tree = cKDTree(dst)
    for _ in range(40):  # ICP refinement
        moved = src @ r.T + t
        _, idx = tree.query(moved)
        r, t = kabsch(src, dst[idx])
    per_bone = {}
    for c, h in PAIRS:
        p = ct[c].sample(3000, seed=2) @ r.T + t
        d, _ = cKDTree(hub[h].sample(20000, seed=3)).query(p)
        per_bone[c] = round(float(np.median(d)), 2)
    json.dump({'hubmap_unit_scale_to_mm': scale, 'rotation': r.tolist(), 'translation_mm': t.tolist(),
               'median_surface_distance_mm': per_bone}, open(out_json, 'w'), indent=1)
    print(json.dumps(per_bone)); print('rotation angle deg', round(float(np.degrees(np.arccos((np.trace(r) - 1) / 2))), 1))
if __name__ == '__main__':
    main(*sys.argv[1:4])
