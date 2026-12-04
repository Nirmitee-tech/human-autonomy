# Body Layers: Carry-over from Plan A into Plan B

Plan A (merged-layer renderer and shared plumbing) finished on `feat/body-layers` at 8f8895f. Its reviews left
these items for Plan B (skin, muscles, organs). Fold each into the Plan B task that owns the code, before
that task's layer depends on it.

## Before the skin layer

- **Split-part geometry test.** `tools/pipeline/test/layer-glb.test.ts` checks a part split across chunks
  only by `_PART`, triangle counts and box. Compare the corner-position multiset (or total area) with the
  source. The whole-body skin `FJ2810` is one part over 65,535 vertices until it is cut into regions.
- **Package test with a part spanning two chunks.** Picking, its state texel and `focus` for a split part
  (`packages/human-body/test/layer-fixture.ts` packs whole parts only).
- **uint16 boundary test.** Exactly 65,535 vs 65,536 vertices per chunk.
- **Inspected boxes vs `extras.boxes`.** Make `inspectLayerGlb` compare its computed boxes with the table:
  a cheap build gate.

## Before a second layer ships

- **One Suspense boundary per layer** (`src/scene/Scene.tsx`): today one boundary hides every visible layer
  while a new layer downloads. Track readiness per set of layers. (Ruling R8.)
- **See-through drawing order** (spec §9.7, amended): a depth-only pre-pass for see-through parts before
  the colour pass, and see-through layers drawn inside-out with skin last. Confirm the inside-out order
  when building it. (Ruling R7.)
- **`createCatalog` across layers:** version taken from the first layer, `models` concatenated without
  de-duplication, duplicate group ids across layers untested.
- **Skin default opacity from the layers that will actually draw,** not the requested `systems` list
  (`['skin', 'muscles']` before muscles exist gives see-through skin over nothing).
- **`showGenitals` e2e** (spec §9.11) once sensitive parts exist.

## Before real layer rules (generator, `tools/pipeline/src/`)

- **Mesh-hash cache robustness:** a `null` root or an entry without a string `hash` must be a cache miss
  (today an `undefined` hash groups meshes as duplicates); a file with no geometry lines must not hash to
  `sha256("")`.
- **Claimed and excluded at once:** report a mesh that one layer claims and another excludes (today it is
  silently counted as assigned). An exclude override must clean every part holding the mesh, not only the
  first.
- **Leftover files:** flag overrides or generated CSVs of a layer that has no rules.
- **Per-layer report** of exclusions with reasons and overrides used (spec §9.3).
- **`.gitattributes`** pinning `tools/pipeline/curation/*.csv` to LF: `checkFresh` is byte-exact, so a
  CRLF checkout would fail the build.
- **`parseTextSkip` duplicate ids:** reject them (the denylist will grow with muscle and organ text).
- **End-to-end test of the build's `generationErrors` wiring** once `LAYER_RULES` has an entry.

## Performance, to measure on the phone

- **First tap builds the picking tree:** 67 ms on desktop for the skeleton; all layers are ~7× larger and
  Hermes has no JIT. Build trees per chunk after load, while idle.
- **Fragment `discard`** in the opaque pass defeats early depth rejection on tile GPUs: collapse vertices
  of parts outside the pass in the vertex shader and make the varying `flat`.
- **`readLayer` re-validates every `_part` value on every mount:** cache per geometry (`WeakSet`).
- **Colour precision:** an sRGB `DataTexture` (`SRGB8_ALPHA8`) instead of linear 8-bit values.

## Notes

- `VERSION` is still 0.1.0 although the GLB format changed: publish nothing before Plan C's 0.2.0 bump.
- The native demo's frame-time readout now counts frames actually drawn; it has not run on a device.
- The `ASSIGNMENT_GATE` stays `'report'` until the last layer lands (Plan C sets `'fail'`).
