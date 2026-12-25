"""Our adult bodies, as `pnpm pipeline:unpack` leaves them: metres, y up, standing on y = 0, left at +x."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
UNPACKED = ROOT / "tools/ages/.cache/young"
DATA = ROOT / "packages/human-body/src/data"
HAIR = {"FMA54241", "FMA54319"}
GENITAL = {"FMA322796", "FMA322817"}


@cache
def names() -> dict[str, str]:
    found: dict[str, str] = {}
    for f in DATA.glob("*.ts"):
        found |= dict(re.findall(r'\{"id":"([^"]+)","name":"([^"]+)"', f.read_text()))
    return found


@dataclass
class Layer:
    points: np.ndarray
    part: np.ndarray
    faces: np.ndarray
    ids: list[str]

    def of(self, pattern: str) -> np.ndarray:
        """The points of every part whose name matches."""
        at = [k for k, i in enumerate(self.ids) if re.fullmatch(pattern, names().get(i, i), re.I)]
        if not at:
            raise KeyError(f"no part named {pattern}")
        return self.points[np.isin(self.part, at)]

    def without(self, ids: set[str]) -> np.ndarray:
        """The triangles of every part but these."""
        drop = [k for k, i in enumerate(self.ids) if i in ids]
        return self.faces[~np.isin(self.part[self.faces[:, 0]], drop)]


@cache
def layer(sex: str, name: str) -> Layer:
    at = UNPACKED / sex / name

    def read(end: str, kind: str) -> np.ndarray:
        return np.fromfile(at.with_suffix(end), kind)

    return Layer(read(".pos", "<f4").reshape(-1, 3).astype(float), read(".part", "<u4"), read(".idx", "<u4").reshape(-1, 3), json.loads(at.with_suffix(".json").read_text()))
