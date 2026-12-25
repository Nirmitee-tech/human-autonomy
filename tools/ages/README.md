# tools/ages: the adults at other ages

Makes the maps that reshape our two adult bodies into the other age groups. The TypeScript pipeline (`tools/pipeline`,
`src/ages`) then carries every part of the packaged adult models through them. They are the baby (0–2, shown at 1), the
kid (3–12, shown at 8) and the old body (60 and over, shown at 75).

```sh
pnpm pipeline:unpack                                   # from the root: the packaged adult models, as plain arrays, in .cache
cd tools/ages
../female/.venv/bin/python -m ages kid                 # both sexes, about 10 seconds; add male or female for one
../female/.venv/bin/python -m ages baby
../female/.venv/bin/python -m ages old
../female/.venv/bin/python -m pytest tests
```

It uses `tools/female`'s Python environment. `python -m ages` prints the body's sizes beside the published ones and writes
`sources/<group>-<sex>-map-v1.zip`; put the new sha256 it prints in `tools/pipeline/sources.json`, then run
`pnpm pipeline:build`. It writes nothing for a body that fails a check.

## How a child is made (`ages/reshape.py`)

1. MakeHuman's free adult (`shapes.py`) is stood as ours stands (`pose.py`) and its surface is laid on our skin, with the
   faces matched mark by mark (`marks.py`). Every point of the free body then has a place on ours.
2. The free body of the other age is stood the same way, at the right height, limb lengths and head size (`groups.py`).
3. Each of those places goes to the same place on the other body, plus a little of our adult's own build.
4. One smooth map is put through those places, our joints, eyes, ears and lips, with a second one for the arms, so that the
   hands can slide past the thighs (`radial.py`).
5. For a child, a last map for the skin alone lays the chest and the front of the hips plain (`plain.py`).

The baby takes the same steps as the kid. It changes far more, so its maps are looser (`slack`), or creases would fold over
themselves, and its lips are drawn in, as an adult's are too wide for its face (`lips`, `give`).

## How an old body is made (`ages/older.py`)

Not from the free old shape: its limb bones are up to a tenth shorter than the young one's, and it hardly stoops. Our own
adult is changed instead, by the amounts in `groups.py`:

1. Its limbs are drawn in and the waist out, and the face takes the change of the free face between the two ages.
2. The spine's own line, by its disks, is rounded forward between the loin and the neck, which takes most of the tilt back so
   that the face looks ahead. It is shortened until the height is right.
3. Everything in the trunk goes with the spine beside it. The head goes with the skull as one piece, and a breast with the ribs
   behind it. The arms hang from the shoulders, and the limbs' bones, hands and feet keep their size.
4. One smooth map is put through all that, as for a child.

## What a body must pass (`ages/check.py`)

- The height within 2 mm. For a child, every size within 4% of the published one; for an old body, the head, hands, feet and
  limb bones within 1.5% of our adult's, and the back rounded as asked, within 4 degrees.
- No layer folded over itself, and no torn skin.
- For a child: a flat chest (at most 20 mm of skin over the ribs and muscles in the kid, 12 mm in the baby) and hips within 2 mm of the free child's plain
  surface. The baby and kid bodies carry **no sexual or reproductive anatomy**: the pipeline leaves those parts out
  (`tools/pipeline/src/ages/parts.ts`), and its tests fail if one comes back. The baby's teeth are left out there too.

## Sources

| What | From | Licence |
|---|---|---|
| Body shapes by age | MakeHuman, as packaged in Anny (`src/anny/data/mpfb2`, pinned commit and checksums in `shapes.json`) | CC0 |
| The kid's height | WHO growth reference 2007, median at 8 years | figures only |
| The baby's height and head | WHO Child Growth Standards 2006 and 2007, median at 12 months | figures only |
| A child's head, trunk and limbs | Snyder et al. (1977), UM-HSRI-77-17 | figures only |
| Height lost with age | Sorkin et al. (1999), Baltimore Longitudinal Study | figures only |
| Limb and waist girths by age | McDowell et al. (2008), US survey 2003–2006 | figures only |
| Ears' growth | Heathcote (1995) | figures only |
