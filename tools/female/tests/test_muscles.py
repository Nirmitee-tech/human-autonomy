import numpy as np
from scipy.spatial import cKDTree

from female.muscles import pose


def test_pose_follows_each_bone_at_contact_and_blends_between():
    vertices = np.array([[0, 0, 0], [5, 0, 0], [10, 0, 0]])
    pelvis = cKDTree(vertices[:1])
    femur = cKDTree(vertices[-1:])
    hip_transform = np.eye(4)
    hip_transform[1, 3] = 20
    thigh_transform = hip_transform.copy()
    thigh_transform[2, 3] = 12
    result = pose(vertices, pelvis, femur, hip_transform, thigh_transform)
    np.testing.assert_allclose(result, [[0, 20, 0], [5, 20, 6], [10, 20, 12]])
