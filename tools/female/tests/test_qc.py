import nibabel as nib
import numpy as np
import pytest
import trimesh

from female import qc

# CT-like grid: x and y run backwards, anisotropic voxels, offset origin
AFFINE = np.array([[-0.9375, 0, 0, 40.0], [0, -0.9375, 0, 30.0], [0, 0, -1.0, -20.0], [0, 0, 0, 1]])


@pytest.mark.parametrize("view", ["front", "side"])
def test_mesh_lands_on_its_own_ct_projection(view):
    vol = np.zeros((70, 70, 70), np.int16)
    lo, hi = np.array([20, 30, 10]), np.array([40, 45, 55])  # an off-centre, uneven block of "bone"
    vol[lo[0] : hi[0], lo[1] : hi[1], lo[2] : hi[2]] = 1000
    edges = nib.affines.apply_affine(AFFINE, np.array([lo - 0.5, hi - 0.5]))
    box = trimesh.creation.box(bounds=np.sort(edges, axis=0))
    screen = qc.Screen(view, np.sort(edges, axis=0))
    ct = qc.mip(vol, AFFINE, screen) > 500
    _, drawn = qc.draw([(box, (1.0, 1.0, 1.0))], screen)
    assert drawn.sum() > 1000
    assert (ct & drawn).sum() / (ct | drawn).sum() > 0.9


def test_draw_nothing():
    screen = qc.Screen("front", np.array([[0.0, 0, 0], [20, 20, 20]]))
    image, drawn = qc.draw([], screen)
    assert image.shape == (screen.height, screen.width, 3) and not drawn.any()
