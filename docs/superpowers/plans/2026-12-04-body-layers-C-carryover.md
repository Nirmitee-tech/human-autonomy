# Body Layers: Carry-over from Plan B into Plan C

Plan B (skin and muscles) finished on `feat/body-layers`. Its final review left the items below for Plan C
(organs, HuBMAP lungs, arteries, veins, `ASSIGNMENT_GATE = 'fail'`, version 0.2.0). Fold each into the Plan C task
that owns the code, before that task's layer depends on it. The decisions taken during Plan B are in
`2026-12-04-body-layers-B-rulings.md`.

## Before the `'fail'` gate

- **Exclusion route for meshes without a concept.** An `exclude` override needs a part that holds the mesh; otherwise
  it counts as unused and fails the build (`tools/pipeline/src/layer-curation.ts`). Six meshes have no route today:
  FJ1450 and FJ1465 (copies of FJ2548 and FJ2553), and FJ1656, FJ1664, FJ1665 and FJ1719 (head-level meshes whose
  mirror twins are arteries, so probably the arteries layer's).
- **Duplicate ids across layers.** `createCatalog` throws on a duplicate id at import, so a group id shared by two
  layers would break the whole package on import. The pipeline never checks it. Add the check to `prepareBuild`;
  Plan C adds many FMA class groups.

## Before the lungs land

- **Bounds gate.** Spec §9.11's "height and bounds still match the skeleton" is not a build gate: tests check only
  the floor. The BodyParts3D layers share one placement, but HuBMAP's registered lungs are the case the gate is for.

## Pipeline

- **Freshness test.** No test compares `packages/human-body/src/data/*.ts` and `tools/pipeline/out/report.json`
  with `prepareBuild` output (the final review checked them by hand). Add a gated in-memory check.
- **`SplitContext.skeletonMesh`** returns a shared cached object: document it read-only, or copy, when Plan C first
  uses `SplitContext`.
- **Text.** Part text may hop up to 3 FMA is-a levels (ruling R12′). For each new layer, scan for synonyms or
  descriptions that name a broader region or a different structure, and drop those Uberon nodes with `node` rows in
  `curation/text-skip.csv`, each with a reason. Check that earlier layers' text does not move.
- **One loose description left.** FMA46442 (tendinous arch of levator ani) still ships the hopped "joins bone to
  muscle" tendon text. One `description` row in `curation/muscles-overrides.csv` drops it.
- **Variant colours.** Unknown table entries default to kind `skin`. If Plan C adds a variant outside the skin, look
  up the base part's kind (`baseIdOf`).

## Renderer and phone (Plan A carry-overs still open)

- **Fragment `discard` in the opaque pass** defeats early depth rejection on tile GPUs. Collapse vertices of parts
  outside the pass in the vertex shader instead, with a `flat` varying.
- **sRGB state texture** (`SRGB8_ALPHA8`) instead of linear 8-bit colour values.
- **Passes switch per layer, not per chunk.** Plan B's fix draws a pass only when the layer has parts in it; a layer
  that mixes opaque and see-through parts still draws all three passes in every chunk. Per-chunk flags would trim
  that further if phone run 2 asks for it.
- **See-through shader compiles on first use.** Since passes draw only when they have parts, a view with only opaque
  layers never compiles the see-through program at load; it compiles at the first x-ray, opacity or skin toggle. Watch
  for a hitch in phone run 2; `gl.compile` at load avoids it.
- **Depth pre-pass** shares the full PBR program, which doubles fragment cost on see-through pixels. Let phone run 2
  decide whether a depth-only program is worth the risk of a depth mismatch.
- **Picking-tree prebuild pacing:** without `requestIdleCallback` (Safari), the `setTimeout(0)` fallback runs the steps
  back to back.

## Demos and packaging

- **Native demo** downloads every GLB before it mounts the viewer, so one failed download blocks every layer,
  including the skeleton. Mount each layer once its own file is ready.
- **README signature of `layerOpacities`** says `systemOpacity: Partial<Record<SystemId, number>> | undefined`, while
  the export takes `Record<string, unknown> | undefined` and names its first parameter `shownSystems`. Make the docs
  match the `.d.ts`.
- **Tarball size limit** in `packages/human-body/test/pack.test.ts` is 20 MB (ruling R23). Raise it with the new layers;
  the spec's per-layer budgets sum to about 33 MB.
- **Muscles the source lacks.** BodyParts3D has no mesh for the face and jaw muscles, latissimus dorsi, rectus
  abdominis, the internal oblique, transversus abdominis, quadratus lumborum or pyramidalis. The README says so.
  Filling them needs a second source: a decision for the user, not part of Plan C unless they choose it.

## Notes

- `VERSION` is still 0.1.0 although the GLB format changed: publish nothing before Plan C's 0.2.0 bump.
- Phone run 2 should come after Plan B's final fix wave, which draws only the passes a layer needs.

## Status after Plan C

Plan C finished on `feat/organs-and-vessels`. Its decisions are in `2026-12-04-body-layers-C-rulings.md`.

**Closed by Plan C:**
- **The exclusion route** is the new `exclude_mesh` override. FJ1450 and FJ1465 are excluded as copies, and FJ1656, FJ1664, FJ1665 and FJ1719 joined arteries.
- **The `'fail'` gate is on.** 0 of 2,234 meshes are unassigned.
- **Duplicate ids across layers** are checked in `prepareBuild`.
- **The bounds gate** compares each layer's box with the skin's, plus 0.01 m.
- **The freshness test** covers `src/data/*.ts` and `report.json`.
- **`SplitContext.skeletonMesh`** is documented as read-only.
- **The text scan** added `text-skip` node rows for organs, arteries and veins.
- **The FMA46442 description** was dropped.
- **Variant colours** use the base part's colour (`baseIdOf`).
- **Renderer:**
  - fragment `discard` is replaced by vertex-shader culling;
  - the state texture is sRGB;
  - see-through programs compile at load;
  - Safari prebuild pacing is 16 ms.
- **The native demo** mounts each layer when its own GLB is ready.
- **Docs and limits:**
  - the README's `layerOpacities` signature matches the `.d.ts`;
  - the tarball limit is 36 MB, and every file stays under 20 MB;
  - VERSION is 0.2.0.

**Left for phone run 2** (the user's check: `pnpm native-demo` in Expo Go; the README's "Phone check" lists what to measure):
- per-chunk pass flags;
- a depth-only pre-pass program;
- whether the sRGB state texture decodes correctly on `expo-gl`;
- the cost of the flat part-index varying on iOS Safari (ANGLE on Metal);
- program introspection at first use on `expo-gl`.

**Open for the user:**
- muscles the source lacks, which would need a second source;
- whether to move the ears into the skin layer (ruling C37);
- the attribution wording (ruling C33);
- the LICENSE copyright holder;
- FMA credit.
