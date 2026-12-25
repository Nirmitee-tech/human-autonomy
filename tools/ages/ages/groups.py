"""The bodies to make. Heights: WHO growth references, median for the age. Heads and limbs: Snyder et al. (1977)."""
from __future__ import annotations

from .reshape import Target

GROUPS: dict[str, dict[str, Target]] = {
    "kid": {  # 3 to 12, shown at 8
        "male": Target(
            age=8, height=1.2727, head_round=0.522, trunk=0.2, limbs=0.35, face=0.2, plain=True,
            lengthen={"upperarm": 1.05, "lowerarm": 1.04, "wrist": 1.03, "upperleg": 1.06, "lowerleg": 0.91, "foot": 1.06},
        ),
        "female": Target(
            age=8, height=1.2656, head_round=0.522, trunk=0.05, limbs=0.3, face=0.2, plain=True,
            lengthen={"upperarm": 1.08, "lowerarm": 1.04, "wrist": 1.08, "upperleg": 1.11, "lowerleg": 0.89, "foot": 1.07},
        ),
    },
}

#: Published sizes to come near (cm), and how near. Snyder et al. (1977), children of 7.5 to 8.5, both sexes together.
SIZES: dict[str, dict[str, float]] = {
    "kid": {
        "head circumference": 52.2, "head breadth": 14.2, "head length": 18.6, "breastbone top height": 101.1, "hip crest height": 75.0,
        "shin top height": 32.6, "upper arm": 23.0, "forearm": 18.6, "hand": 13.8, "foot": 19.8,
    },
}
WITHIN = 0.04
