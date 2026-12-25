"""The bodies to make.

Children: heights are the WHO growth references' medians for the age, heads and limbs those of Snyder et al. (1977), and the
baby's head WHO's too, both sexes' mean.

Old: everything is a change from our own adult, who is 30 (he) or 59 (she). Height: Sorkin et al. (1999), who found men about
3 cm shorter at 70 than at 30 and 5 cm at 80, women 5 and 8 cm; her loss since 59 is our reading of that. Girths: mean at 70
to 79 over the mean at our adult's age, CDC anthropometric reference data 2003-2006, tables 19, 20, 22, 23, 34, 35, 40 and 41;
they give no forearm, which takes half the upper arm's change. The upper back rounds with age, a woman's faster (Fon et al.
1980); by how much is our choice.
"""
from __future__ import annotations

from .older import Older
from .reshape import Target

GROUPS: dict[str, dict[str, Target | Older]] = {
    "baby": {  # 0 to 2, shown at 1
        "male": Target(
            age=1, height=0.757, head_round=0.452, trunk=0.1, limbs=0.15, hands=0.5, face=0.0, plain=True,
            size=0.6, slack=0.015, plain_slack=0.02, eyes=0.87, lips=0.7, give=0.02,
            lengthen={"upperarm": 0.923, "lowerarm": 0.851, "wrist": 0.923, "upperleg": 0.78, "lowerleg": 0.89, "foot": 0.91},
        ),
        "female": Target(
            age=1, height=0.74, head_round=0.452, trunk=0.05, limbs=0.15, hands=0.5, face=0.0, plain=True,
            size=0.6, slack=0.015, plain_slack=0.02, eyes=0.87, lips=0.8, give=0.02,
            lengthen={"upperarm": 1.0, "lowerarm": 0.914, "wrist": 1.024, "upperleg": 0.89, "lowerleg": 0.914, "foot": 1.018},
        ),
    },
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
    "old": {  # 60 and over, shown at 75
        "male": Older(age=75, since=30, loss=0.04, round=15, girth={"upperarm": 0.939, "lowerarm": 0.97, "upperleg": 0.907, "lowerleg": 0.955, "waist": 1.073}, ears=1.15),
        "female": Older(age=75, since=59, loss=0.04, round=22, girth={"upperarm": 0.954, "lowerarm": 0.977, "upperleg": 0.932, "lowerleg": 0.951, "waist": 0.993}, ears=1.05),
    },
}

#: Published sizes to come near (cm), and how near. Snyder et al. (1977), both sexes together: children of 7.5 to 8.5; and at 12
#: months, the mean of their infants of 9 to 11 and of 12 to 15 months. They measured infants lying, and to fewer landmarks: the
#: upper arm, forearm and shin are the infants' shoulder to elbow, elbow to fingertip and knee to sole, in the proportion of
#: their children of 2 to 3.5; the hip crest and breastbone stand on legs of the infants' length, on a trunk in that proportion.
SIZES: dict[str, dict[str, float]] = {
    "baby": {
        "head circumference": 45.5, "head breadth": 12.45, "head length": 16.35, "breastbone top height": 56.1, "hip crest height": 37.5,
        "shin top height": 16.8, "upper arm": 13.3, "forearm": 10.9, "hand": 9.05, "foot": 11.3,
    },
    "kid": {
        "head circumference": 52.2, "head breadth": 14.2, "head length": 18.6, "breastbone top height": 101.1, "hip crest height": 75.0,
        "shin top height": 32.6, "upper arm": 23.0, "forearm": 18.6, "hand": 13.8, "foot": 19.8,
    },
}
WITHIN = 0.04

#: What an old body keeps of our adult's sizes, and how nearly.
KEPT = ("head circumference", "head breadth", "head length", "hip crest height", "shin top height", "upper arm", "forearm", "hand", "foot")
KEPT_WITHIN = 0.015
