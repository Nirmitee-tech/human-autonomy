"""Synthetic shapes shared by the warp and skull tests."""

import numpy as np
import trimesh
from scipy.spatial.transform import Rotation


def sample(mesh, n, seed):
    return np.asarray(trimesh.sample.sample_surface(mesh, n, seed=seed)[0])


def blob():
    """A closed, asymmetric surface (squashed sphere with a bump) so that scale and rotation are well determined."""
    m = trimesh.creation.icosphere(subdivisions=4, radius=30)
    v = m.vertices * [1.5, 1.0, 0.7]
    p0 = np.array([30.0, 20.0, 12.0])
    v = v + 12 * np.exp(-((v - p0) ** 2).sum(1) / (2 * 12**2))[:, None] * p0 / np.linalg.norm(p0)
    return trimesh.Trimesh(v, m.faces, process=False)


def similarity(scale, rotvec_deg, shift):
    T = np.eye(4)
    T[:3, :3] = scale * Rotation.from_rotvec(np.deg2rad(rotvec_deg)).as_matrix()
    T[:3, 3] = shift
    return T


def moved(mesh, T):
    out = mesh.copy()
    out.apply_transform(T)
    return out


def box(extents, centre):
    b = trimesh.creation.box(extents).subdivide_to_size(max_edge=6, max_iter=10)
    b.apply_translation(centre)
    return b
