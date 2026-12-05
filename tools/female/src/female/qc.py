"""Orthographic QC pictures: a CT maximum-intensity projection and meshes drawn in the same frame (RAS mm)."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import trimesh
from PIL import Image, ImageDraw
from scipy import ndimage

# RAS: (the direction the viewer looks in, screen up)
VIEWS = {
    "front": (np.array([0.0, -1.0, 0.0]), np.array([0.0, 0.0, 1.0])),  # from in front: patient's right on the left
    "side": (np.array([1.0, 0.0, 0.0]), np.array([0.0, 0.0, 1.0])),  # from the patient's left: face on the left
}
PIXEL = 0.5  # mm
SAMPLES_PER_PIXEL = 4
WINDOW_HU = (800.0, 2200.0)  # for a projection of bone: cortex ~1500-1800 HU, enamel brighter


class Screen:
    """The picture plane of one view, covering `bounds` (2x3, mm) plus `margin`."""

    def __init__(self, view: str, bounds: np.ndarray, pixel: float = PIXEL, margin: float = 10.0):
        self.d, self.up = VIEWS[view]
        self.right = np.cross(self.d, self.up)
        b = np.asarray(bounds, float)
        lo, hi = b[0] - margin, b[1] + margin
        corners = np.array([[x, y, z] for x in (lo[0], hi[0]) for y in (lo[1], hi[1]) for z in (lo[2], hi[2])])
        r, u = corners @ self.right, corners @ self.up
        self.r0, self.u1, self.pixel = r.min(), u.max(), pixel
        self.width = int(np.ceil((r.max() - r.min()) / pixel))
        self.height = int(np.ceil((u.max() - u.min()) / pixel))
        self.mid = corners.mean(0)

    def project(self, points: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """(row, col, nearness): pixel indices and how close each point is to the viewer."""
        col = np.floor((points @ self.right - self.r0) / self.pixel).astype(np.int64)
        row = np.floor((self.u1 - points @ self.up) / self.pixel).astype(np.int64)
        return row, col, -(points @ self.d)


def mip(volume: np.ndarray, affine: np.ndarray, screen: Screen) -> np.ndarray:
    """Maximum-intensity projection of an axis-aligned volume along the view, resampled onto the screen."""
    A = affine[:3, :3]
    if np.count_nonzero(np.abs(A) > 1e-6) != 3:
        raise ValueError("mip needs an axis-aligned affine")
    axis = int(np.argmax(np.abs(A.T @ screen.d)))
    rows, cols = np.mgrid[0 : screen.height, 0 : screen.width] + 0.5
    world = (
        screen.mid
        + np.multiply.outer(screen.r0 + cols * screen.pixel - screen.mid @ screen.right, screen.right)
        + np.multiply.outer(screen.u1 - rows * screen.pixel - screen.mid @ screen.up, screen.up)
    )
    ijk = (world.reshape(-1, 3) - affine[:3, 3]) @ np.linalg.inv(A).T
    keep = [k for k in range(3) if k != axis]
    lo = np.maximum(np.floor(ijk[:, keep].min(0)).astype(int) - 1, 0)
    hi = np.minimum(np.ceil(ijk[:, keep].max(0)).astype(int) + 2, np.array(volume.shape)[keep])
    box = [slice(None)] * 3
    for k, a, b in zip(keep, lo, hi):
        box[k] = slice(a, b)
    flat = np.asarray(volume[tuple(box)], np.float32).max(axis)
    coords = (ijk[:, keep] - lo).T
    return ndimage.map_coordinates(flat, coords, order=1, cval=float(flat.min())).reshape(screen.height, -1)


def draw(
    items: list[tuple[trimesh.Trimesh, tuple[float, float, float]]], screen: Screen
) -> tuple[np.ndarray, np.ndarray]:
    """Shaded meshes (RGB in 0..1 per mesh), nearest surface wins. Returns the image and its covered mask."""
    light = -screen.d + 0.6 * screen.up - 0.4 * screen.right
    light /= np.linalg.norm(light)
    points, colours = [], []
    for mesh, rgb in items:
        n = max(int(mesh.area / screen.pixel**2 * SAMPLES_PER_PIXEL), 100)
        p, face = trimesh.sample.sample_surface(mesh, n, seed=0)
        shade = 0.3 + 0.7 * np.abs(mesh.face_normals[face] @ light)
        points.append(np.asarray(p))
        colours.append(shade[:, None] * np.asarray(rgb, float))
    row, col, near = screen.project(np.vstack(points))
    rgb = np.vstack(colours)
    inside = (row >= 0) & (row < screen.height) & (col >= 0) & (col < screen.width)
    pix, near, rgb = row[inside] * screen.width + col[inside], near[inside], rgb[inside]
    order = np.lexsort((near, pix))
    last = order[np.r_[np.flatnonzero(np.diff(pix[order])), len(order) - 1]]  # nearest sample of each pixel
    image = np.zeros((screen.height * screen.width, 3))
    mask = np.zeros(screen.height * screen.width, bool)
    image[pix[last]] = rgb[last]
    mask[pix[last]] = True
    return image.reshape(screen.height, screen.width, 3), mask.reshape(screen.height, screen.width)


def colour(region: str, in_jaw: bool, is_mandible: bool) -> tuple[float, float, float]:
    """QC colours: cranium ivory, mandible blue, upper teeth yellow, lower teeth orange, hyoid green."""
    if is_mandible:
        return (0.55, 0.75, 1.0)
    if region == "Teeth":
        return (1.0, 0.55, 0.2) if in_jaw else (1.0, 0.9, 0.3)
    if region == "Neck":
        return (0.4, 0.9, 0.4)
    return (0.93, 0.89, 0.78)


def compare(
    volume: np.ndarray,
    affine: np.ndarray,
    view: str,
    bounds: np.ndarray,
    fitted: list[tuple[trimesh.Trimesh, tuple[float, float, float]]],
    shipped: list[tuple[trimesh.Trimesh, tuple[float, float, float]]],
    path: Path,
) -> None:
    """Three panels: the CT projection; the `fitted` meshes (in the CT's pose) over it, half see-through and
    outlined in red; the `shipped` meshes."""
    screen = Screen(view, bounds)
    lo, hi = WINDOW_HU
    ct = np.clip((mip(volume, affine, screen) - lo) / (hi - lo), 0, 1)[..., None].repeat(3, -1)
    over, mask = draw(fitted, screen)
    blend = ct.copy()
    blend[mask] = 0.5 * ct[mask] + 0.5 * over[mask]
    blend[mask & ~ndimage.binary_erosion(ndimage.binary_closing(mask, iterations=2), iterations=2)] = (1.0, 0.1, 0.1)
    alone, _ = draw(shipped, screen)
    titles = ["CT", "warped bones in the CT pose, over the CT", "shipped (jaw shut)"]
    gap, head = 8, 18
    canvas = Image.new("RGB", (3 * screen.width + 2 * gap, screen.height + head), (40, 40, 40))
    pen = ImageDraw.Draw(canvas)
    for i, (title, panel) in enumerate(zip(titles, [ct, blend, alone])):
        x = i * (screen.width + gap)
        canvas.paste(Image.fromarray((panel * 255).astype(np.uint8)), (x, head))
        pen.text((x + 4, 3), f"{view}: {title}", fill=(255, 255, 255))
    canvas.save(path)
