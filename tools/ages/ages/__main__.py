"""python -m ages <group> [male|female]: fits the group's bodies and writes their maps for the pipeline."""
from __future__ import annotations

import hashlib
import sys
from pathlib import Path

from . import radial, shapes
from .check import check
from .groups import GROUPS
from .older import Older, grow_old
from .reshape import fit_adult, reshape

SOURCES = Path(__file__).resolve().parents[1] / "sources"


def main(group: str, *sexes: str) -> int:
    body, bad = shapes.load(), 0
    for sex in sexes or ("male", "female"):
        want = GROUPS[group][sex]
        made = (grow_old if isinstance(want, Older) else reshape)(fit_adult(body, sex), want)
        wrong = check(group, sex, want, made)
        for w in wrong:
            print(f"  WRONG: {w}")
        if wrong:
            bad += 1
            continue
        path = SOURCES / f"{group}-{sex}-map-v1.zip"
        radial.write(made.map, made.skin, path, {"group": group, "sex": sex, "age": want.age})
        print(f"  wrote {path.name}: {path.stat().st_size // 1024} KB, sha256 {hashlib.sha256(path.read_bytes()).hexdigest()}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
