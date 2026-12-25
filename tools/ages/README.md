# tools/ages: the adults at other ages

Makes the maps that reshape our two adult bodies into the other age groups. The TypeScript pipeline (`tools/pipeline`,
`src/ages`) then carries every part of the packaged adult models through them. Today: the kid (3–12, shown at 8).

```sh
pnpm pipeline:unpack                                   # from the root: the packaged adult models, as plain arrays, in .cache
cd tools/ages
../female/.venv/bin/python -m ages kid                 # both sexes, about 10 seconds; add male or female for one
../female/.venv/bin/python -m pytest tests
```

It uses `tools/female`'s Python environment. `python -m ages` prints the body's sizes beside the published ones and writes
`sources/<group>-<sex>-map-v1.zip`; put the new sha256 it prints in `tools/pipeline/sources.json`, then run
`pnpm pipeline:build`. It writes nothing for a body that fails a check.

## How it works (`ages/reshape.py`)

1. MakeHuman's free adult (`shapes.py`) is stood as ours stands (`pose.py`) and its surface is laid on our skin, with the
   faces matched mark by mark (`marks.py`). Every point of the free body then has a place on ours.
2. The free body of the other age is stood the same way, at the right height, limb lengths and head size (`groups.py`).
3. Each of those places goes to the same place on the other body, plus a little of our adult's own build.
4. One smooth map is put through those places, our joints, eyes, ears and lips, with a second one for the arms, so that the
   hands can slide past the thighs (`radial.py`).
5. For a child, a last map for the skin alone lays the chest and the front of the hips plain (`plain.py`).

## What a body must pass (`ages/check.py`)

- Every size within 4% of the published one, and the height within 2 mm.
- No layer folded over itself, and no torn skin.
- For a child: a flat chest (at most 20 mm of skin over the ribs and muscles) and hips within 2 mm of the free child's plain
  surface. The baby and kid bodies carry **no sexual or reproductive anatomy**: the pipeline leaves those parts out
  (`tools/pipeline/src/ages/parts.ts`), and its tests fail if one comes back.

## Sources

| What | From | Licence |
|---|---|---|
| Body shapes by age | MakeHuman, as packaged in Anny (`src/anny/data/mpfb2`, pinned commit and checksums in `shapes.json`) | CC0 |
| Heights | WHO growth reference 2007, median | figures only |
| Head, trunk and limb sizes | Snyder et al. (1977), UM-HSRI-77-17 | figures only |
