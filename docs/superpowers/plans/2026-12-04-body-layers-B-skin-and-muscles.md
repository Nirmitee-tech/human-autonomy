# Body Layers, Plan B: Skin and Muscles — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the skin layer (about 20 body-region parts, hair, neutral-by-default groin) and the muscles layer (every BodyParts3D muscle, muscle head and tendon) as tappable layers in both demos. First land the multi-layer fixes that Plan A's reviews deferred.

**Architecture:**
- **Pipeline.** A generic build path for rule-generated layers is added to the existing pipeline: rules → committed CSVs → chunked layer GLB plus a catalog module. It gets a `split` hook so one source mesh (the whole-body skin) can become several parts, and "variant" table entries (`<partId>~neutral`) so the neutral groin can be swapped for the real anatomy at runtime.
- **Renderer.** It gets one Suspense boundary per layer, a depth pre-pass for see-through parts, and a fixed inside-out order for see-through layers.

**Tech Stack:**
- TypeScript ~6.0.3; three 0.187; @react-three/fiber 9.8.2; three-mesh-bvh 0.10.
- @gltf-transform 4.5 and meshoptimizer 1.3; `earcut` (ISC) for hole filling.
- vitest 5, Playwright 1.65.

**Spec:** `docs/superpowers/specs/2026-12-04-body-layers-design.md` (§9.1–9.3, 9.5, 9.5a, 9.7–9.11). Carry-over items: `docs/superpowers/plans/2026-12-04-body-layers-B-carryover.md`. Plan A is complete. Organs, HuBMAP lungs, arteries, veins and the 0.2.0 wrap-up are Plan C.

## Global Constraints

Everything in Plan A's Global Constraints still holds. In particular:
- `KHR_mesh_quantization` only, no Draco or meshopt compression.
- One placement for all layers, from the skeleton plus skin mesh `FJ2810`.
- Chunks of at most 65,535 vertices with uint16 indices.
- The tap rule: opacity below 0.5 counts as see-through.
- `systemOpacity` and `showGenitals` rules.
- Commit trailer lines.
- Never push, merge or publish.

New in this plan:
- **Budgets:** skin GLB ≤ 2,000,000 bytes; muscles GLB ≤ 8,000,000 bytes; all catalog modules together ≤ 350,000 bytes gzipped. The build fails above any of them, before writing.
- **Per-layer simplification settings** live in one table, `LAYER_BUILD_SETTINGS`:
  - skeleton: `{ ratio: 0.15, error: 0.002, lockBorder: false }`;
  - skin and muscles: tuned by their tasks to fit the budgets, with skin `lockBorder: true`. Skin region parts are cut from one surface and must stay crack-free.
- **Skin regions** are FMA concepts, listed in Task 5.
- **Hair:** hair of head `FMA54241` (mesh `FJ2813`, kind `hair`) and pubic hair `FMA54319` (mesh `FJ2815`, kind `hair`, `sensitive: true`).
- **Genital skin:** cut out of the skin as `FMA322817` "Skin of male external genitalia" (kind `skin`, `sensitive: true`).
- **Neutral groin:** a filled, smoothed patch stored as table entry `FMA22984~neutral`; `FMA22984` is "Skin of pelvis".
  - It is drawn exactly when `showGenitals` is not `true`, and taps on it report `FMA22984`.
  - `NEUTRAL_SUFFIX = '~neutral'`.
- **Muscles layer root group:** Musculature `FMA32558`.
- **Muscle claims:** a mesh is claimed when its FMA is-a chain contains Muscle organ `FMA5022`, Tendon `FMA9721`, Aponeurosis `FMA9722` or Zone of muscle organ `FMA10474`, or Musculature `FMA32558` (muscle sets such as the hand's interossei and lumbricals; ruling R17), or Segment of skeletal muscle `FMA312068` (the adductor minimus; ruling R19). It is also claimed when its name is "<part> of right|left <muscle>" and "Right|Left <muscle>" is a Muscle organ label, or when its name contains "tendon".
- **See-through drawing order, inside out:** `SEE_THROUGH_ORDER = ['skeleton', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic', 'muscles', 'skin']`.
- **Body regions for new layers:** `Head`, `Neck`, `Thorax`, `Abdomen`, `Pelvis`, `Back`, `Upper limb`, `Lower limb`.
- **Text:** new parts get descriptions through the existing `resolveText`. Text is never invented; parts without a description are allowed and counted.
- **Attribution:** `ATTRIBUTION.md`'s "changes made" list records that the skin was cut into regions and the genital area replaced by a smoothed surface in the default model.

## Review Focus

1. **Turning on a second layer while another is shown** must not blank the shown one while the new file downloads. Task 3 tests this.
2. **Toggling `showGenitals` at runtime** swaps the neutral patch and the real genital skin and pubic hair with no reload, and taps follow what is drawn. Tested in Task 4 (unit) and Task 6 (e2e).
3. **Skin region seams:** after per-region simplification, the regions still meet edge to edge with no cracks. Tested in Task 2 (`lockBorder` keeps shared border vertices identical) and Task 6 (a seam check on the real build).
4. **A selected or highlighted muscle under see-through skin** is drawn solid and wins the tap over the skin in front. Tested in Task 8 (e2e).
5. **Overlapping see-through parts of one layer** (skeleton or muscles at opacity 0.6) draw nearest-on-top, not in index order. Tested in Task 4: render order, material flags, and a depth pre-pass mesh per chunk.

---

### Task 1: Harden the layer generator (Plan A carry-overs)

**Files:**
- Modify: `tools/pipeline/src/mesh-hash.ts`, `src/layer-rules.ts`, `src/layer-curation.ts`, `src/generate.ts`, `src/build.ts`, `src/text.ts`.
- Create: `.gitattributes` (repo root).
- Tests: `tools/pipeline/test/mesh-hash.test.ts`, `test/layer-rules.test.ts`, `test/layer-curation.test.ts`, `test/build.test.ts`, `test/text.test.ts`.

**Interfaces:**
- Produces:
  - `AssignmentReport` gains `conflicts: { meshId: string; claimedBy: LayerId; excludedBy: LayerId }[]`.
  - A new `checkLeftoverFiles(dir: string, layersWithRules: GeneratedLayerId[]): string[]`.
  - `BuildReport.layers[<layer>]` gains `generation?: { excluded: Exclusion[]; overrides: Override[] }`.
  - `BuildArgs` gains the test hook `rulesOverride?: Partial<Record<GeneratedLayerId, LayerRules>>`.

**Rules:**
- **Hash cache:**
  - A cache root that is not an object, or an entry without a string `hash`, is a cache miss.
  - An OBJ with no `v` lines throws `<FJ id>: no geometry lines`.
- **Claimed and excluded:** a mesh claimed by one layer and excluded by another (or the same) is a conflict. Conflicts always fail the build.
- **Exclude overrides** remove the mesh from every part that holds it, and drop parts left empty.
- **Leftover files:** `curation/<layer>-{parts,groups,excluded,overrides}.csv` for a layer with no rules fail the build with `curation/<file> belongs to <layer>, which has no rules`.
- **`.gitattributes`:** `tools/pipeline/curation/*.csv text eol=lf`.
- **`parseTextSkip`** rejects a duplicate id: `text-skip.csv: duplicate UBERON_… on line N`.

- [ ] **Step 1: Write failing tests**, one per rule above. Add a build test that injects a toy `rulesOverride` (claiming fixture meshes) and checks that a stale override fails `build` with nothing written. Use the same byte-identical output check as Plan A's budget tests, and the same `.cache` gating.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL on the new tests.
- [ ] **Step 3:** Implement. The per-layer `generation` section is written only for layers with rules, so the skeleton's report is unchanged.
- [ ] **Step 4:** Run `pnpm --filter pipeline test` and `pnpm pipeline:build`. Expected: PASS, and `git status` shows no change to `assets/`, `src/data/` or `report.json` (still no layer has rules).
- [ ] **Step 5:** Commit `fix(pipeline): harden the layer generator (hash cache, conflicts, leftovers, text-skip)`.

---

### Task 2: Build path for generated layers (split hook, variants, lockBorder)

**Files:**
- Modify: `tools/pipeline/src/layer-rules.ts`, `src/layer-glb.ts`, `src/build.ts`.
- Create: `tools/pipeline/src/layer-catalog.ts`.
- Tests: `test/layer-glb.test.ts`, `test/layer-catalog.test.ts`, `test/build.test.ts`.

**Interfaces:**
- Consumes: `LayerRules`, `Proposal`, `LayerPartRow` (Plan A Task 9); `buildLayerGlb`, `inspectLayerGlb` (Plan A Task 2); `resolveText`.
- Produces:

```ts
// layer-rules.ts
export const NEUTRAL_SUFFIX = '~neutral';
export interface SplitContext { skeletonMesh(partId: string): ObjMesh } // glTF space (metres, Y-up), before the placement offset
export interface LayerRules {
  layer: GeneratedLayerId;
  propose(meshes: MeshInfo[], fma: FmaIndex): Proposal;
  /** Cuts one source mesh into pieces keyed by part id (or `<partId>~neutral`); only for meshes several parts share. */
  split?(meshId: string, mesh: ObjMesh, ctx: SplitContext): Map<string, ObjMesh>;
}
// layer-glb.ts
export interface LayerGlbOptions { layer: LayerId; ratio: number; error: number; offset: Vec3; lockBorder?: boolean }
// build.ts
export const LAYER_BUILD_SETTINGS: Record<LayerId, { ratio: number; error: number; lockBorder: boolean }>;
// layer-catalog.ts
export function assembleLayerCatalog(layer: GeneratedLayerId, p: Proposal, textOf: (id: string) => PartText): CatalogData;
```

**Rules:**
- **Shared meshes.** A mesh id may appear in several parts of one generated layer only if that layer's rules define `split`. The build calls `split` once per shared mesh and gives each part its piece.
  - Every part sharing the mesh must receive a non-empty piece.
  - Every piece key must be one of those part ids, or `<partId>~neutral` for one of them. Anything else is an error naming the key.
  - `assignmentReport` counts a split mesh as assigned once.
- **Variant entries.** A `~neutral` piece becomes its own entry in the GLB part table, with id `<partId>~neutral`, appended after all real parts in table order. It never appears in the catalog.
- **`lockBorder`** is passed to meshoptimizer through gltf-transform `simplify({ …, lockBorder })`.
- **`inspectLayerGlb`** compares each part's computed box with `extras.boxes` and throws `<id>: table box differs from geometry by > 0.001 m` beyond 1 mm.
- **`assembleLayerCatalog`:**
  - each part gets `system: layer`, its `kind`, `side`, `region`, `path` (group lineage) and `sensitive: true` when flagged;
  - `models.male = { dataset: 'BodyParts3D 4.0', method: 'source-mesh', licence: 'CC BY 4.0', sourceIds }`;
  - the catalog has one `models` entry, `{ sex: 'male', system: layer, file: 'male/<layer>.glb', ages: [1, 100], representsAge: 30 }`.
- **CLI flags:** `--ratio` and `--error` now require `--layer`, and override that layer's settings for the run. Without `--layer` they are an error.

- [ ] **Step 1: Write failing tests:**
  - **Split-part geometry** (carry-over): the corner-position multiset of a part split across chunks equals the source's.
  - **uint16 boundary:** 65,535 vertices give one chunk; 65,536 give two.
  - **`lockBorder: true`:** two adjacent synthetic surface parts sharing a border keep identical border vertex positions after simplification at ratio 0.1. With `lockBorder: false` they do not.
  - **Variant entry order:** variant entries come after all real parts in the table.
  - **The box cross-check throws.**
  - **`assembleLayerCatalog`** on a toy proposal.
  - **Split errors:** a split returning an unknown key, and a split leaving a part empty, both fail the build.
  - **CLI:** `--ratio` without `--layer` is rejected.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL.
- [ ] **Step 3:** Implement. `build` handles a generated layer in `BUILT_LAYERS` like this:
  1. Regenerate it and check freshness (Plan A).
  2. Read and split its meshes.
  3. Build its GLB with its settings.
  4. Assemble its catalog.
  5. Apply the budgets, then write.

  Nothing is added to `BUILT_LAYERS` yet.
- [ ] **Step 4:** Run `pnpm --filter pipeline test` and `pnpm pipeline:build`. Expected: PASS, with outputs unchanged.
- [ ] **Step 5:** Commit `feat(pipeline): build path for generated layers (split pieces, variant entries, lockBorder)`.

---

### Task 3: Several layers in the scene (Suspense per layer, catalog across layers, picking prep)

**Files:**
- Modify: `packages/human-body/src/scene/Scene.tsx`, `src/scene/LayerModel.tsx`, `src/scene/layer-raycast.ts`, `src/core/catalog.ts`, `src/core/visuals.ts`.
- Tests: `test/scene.test.tsx`, `test/catalog.test.ts`, `test/visuals.test.ts`, `test/layer-model.test.tsx`, `test/layer-fixture.ts`.

**Interfaces:**
- Produces:
  - `layerOpacities(shownSystems, systemOpacity)`. It has the same signature; `Scene` now passes the systems that will actually load for this sex (`toLoad` systems), not the requested list.
  - `prebuildPicking(meshes: Mesh[]): () => void`, which returns a cancel function.

**Rules:**
- **Suspense:**
  - Each layer renders inside its own `<Suspense fallback={null}>` plus `LoadBoundary`. A loaded layer stays visible while another downloads.
  - `onReady` still fires once per distinct requested set, after every layer in it has loaded or failed.
  - The first framing happens on the first ready. Later layers joining the set do not move the camera (Phase 1's camera-no-reset rule).
- **`createCatalog(array)`:**
  - every layer must share `version`, else it throws `catalog layers disagree on version`;
  - `models` are de-duplicated by `sex` + `system`;
  - a duplicate group id across layers throws (test it).
- **Picking trees:** after a layer mounts, its chunks' trees are built one chunk per idle callback (`requestIdleCallback`, else `setTimeout(…, 0)`). The work is cancelled on unmount, and a tap before it finishes still builds lazily.
- **`readLayer`** keeps a module-level `WeakSet<BufferGeometry>` of geometries already validated.
- **Split parts (carry-over):** `fakeLayerSource` can split one part across two chunks. Tests cover picking, the state texel and `focus` for it.

- [ ] **Step 1: Write failing tests:**
  - `a second layer loading does not hide the first`: resolve skeleton, request `['skeleton', 'muscles']`, and while muscles is pending, skeleton meshes are still visible.
  - The camera is not re-framed when muscles resolves.
  - `onReady` fires once, after both.
  - The catalog version, models and group-duplicate cases.
  - `layerOpacities` with `['skin', 'muscles']` when muscles has no model: skin stays 1.
  - The prebuild runs after mount and cancels on unmount.
  - The split-part picking, texel and focus cases.
- [ ] **Step 2:** Run `pnpm --filter @nirmitee/human-body test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the package tests, `typecheck` and `pnpm test:e2e`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(scene): one load boundary per layer; catalog across layers; picking trees built when idle`.

---

### Task 4: See-through order and the neutral variant in the renderer

**Files:**
- Modify: `packages/human-body/src/scene/layer-material.ts`, `src/scene/LayerModel.tsx`, `src/scene/layer-state.ts`, `src/scene/layer-raycast.ts`, `src/scene/Scene.tsx`.
- Tests: `test/layer-material.test.ts`, `test/layer-model.test.tsx`, `test/layer-state.test.ts`, `test/layer-raycast.test.ts`, `test/scene.test.tsx`.

**Interfaces:**
- Produces:

```ts
// layer-material.ts
export function createLayerMaterials(state: DataTexture): { opaque: MeshStandardMaterial; seeThroughDepth: MeshStandardMaterial; seeThrough: MeshStandardMaterial };
export const SEE_THROUGH_ORDER: readonly SystemId[]; // value in Global Constraints
export function seeThroughRenderOrder(system: SystemId): { depth: number; colour: number }; // depth = 1 + 2·rank, colour = 2 + 2·rank
// layer-state.ts
export function writeLayerState(out, tableIds, kinds, visuals, opts: { showGenitals: boolean }): boolean; // tableIds may hold `<id>~neutral`
export function baseIdOf(tableId: string): string;          // strips NEUTRAL_SUFFIX
```

**Rules:**
- **Three meshes per chunk:**
  - opaque (renderOrder 0);
  - see-through depth pre-pass (`colorWrite: false`, `depthWrite: true`; it draws only see-through parts);
  - see-through colour pass (`depthFunc: LessEqualDepth`, `depthWrite: false`).
- **Render order:** the pre-pass and colour pass use `seeThroughRenderOrder(info.system)`. Only the opaque mesh is raycast.
- **Variant entries (`X~neutral`):** they use the visual of `X`, but are hidden whenever `opts.showGenitals` is true.
- **`layerRaycast`:** a hit on a variant reports `partId = X`.
- **`Scene`** passes `showGenitals` to `LayerModel`. `LayerModel` must not rebuild when it changes, only rewrite texels.
- **Table entries the catalog doesn't know** (variants) default to kind `skin` for their base colour.
- **Spec:** amend §9.7's status line to say the pre-pass and order are implemented.

- [ ] **Step 1: Write failing tests:**
  - **Materials:** the three flags and cache keys.
  - **Render order:** `seeThroughRenderOrder('skeleton')` is `{ depth: 1, colour: 2 }` and `('skin')` is `{ depth: 15, colour: 16 }`.
  - **Meshes per chunk:** a layer mounts three meshes per chunk and only one is raycastable.
  - **Variant state:**
    - showGenitals false → the variant texel alpha follows `X` and the sensitive part's alpha is 0;
    - showGenitals true → the variant alpha is 0 and the sensitive part follows its visual;
    - toggling rewrites texels without rebuilding the layer, checked via the `onLoaded` call count.
  - **Raycast:** a ray through a variant entry reports the base id.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the package tests, `typecheck` and `pnpm test:e2e`. Then screenshot the web demo with the skeleton at opacity 0.6 from the front. The scapulae must sit behind the ribs, not over them. Look at the screenshot.
- [ ] **Step 5:** Commit `feat(scene): depth pre-pass and inside-out order for see-through layers; neutral variant entries`.

---

### Task 5: Skin geometry (regions, genital zone, neutral patch)

**Files:**
- Create: `tools/pipeline/src/skin/regions.ts`, `src/skin/landmarks.ts`, `src/skin/neutral-patch.ts`.
- Tests: `tools/pipeline/test/skin-regions.test.ts`, `test/skin-neutral.test.ts`.
- Modify: `tools/pipeline/package.json` (add `earcut` `^3` and its types, ISC licence).

**Interfaces:**
- Consumes: `ObjMesh`, `SplitContext` (Task 2).
- Produces:

```ts
// skin/regions.ts
export interface SkinRegion { key: string; id: string; name: string; side: 'left' | 'right' | 'midline'; region: string; groupId: string }
export const SKIN_REGIONS: readonly SkinRegion[];
export const GENITAL_SKIN_ID = 'FMA322817';
export const NEUTRAL_REGION_ID = 'FMA22984'; // Skin of pelvis
export function classifySkin(mesh: ObjMesh, lm: SkinLandmarks): Uint16Array; // per triangle: index into SKIN_REGIONS
// skin/landmarks.ts
export interface Segment { a: Vec3; b: Vec3 }
export interface SkinLandmarks { segments: Record<string, Segment>; chestAbdomenY: number; abdomenPelvisY: number; spineZ: (y: number) => number; pubicSymphysis: Vec3 }
export function skinLandmarks(ctx: SplitContext): SkinLandmarks;
// skin/neutral-patch.ts
export function genitalZone(mesh: ObjMesh, lm: SkinLandmarks): Uint8Array;                 // 1 = triangle in the zone
export function neutralPatch(mesh: ObjMesh, zone: Uint8Array): ObjMesh;                    // the filled, smoothed surface
export function splitSkin(mesh: ObjMesh, ctx: SplitContext): Map<string, ObjMesh>;          // region parts + GENITAL_SKIN_ID + `${NEUTRAL_REGION_ID}~neutral`
```

**`SKIN_REGIONS`** (key, FMA id, name, side, body region, group):
- `head` FMA12166 Skin of head, midline, Head, group FMA7163
- `neck` FMA23021 Skin of neck, midline, Neck, group FMA7163
- `chest` FMA10461 Skin of anterior chest, midline, Thorax, group FMA12167
- `abdomen` FMA22988 Skin of abdomen, midline, Abdomen, group FMA12167
- `back` FMA10462 Skin of back, midline, Back, group FMA12167
- `pelvis` FMA22984 Skin of pelvis, midline, Pelvis, group FMA12167
- `buttock` FMA45285 Skin of buttock, midline, Pelvis, group FMA12167
- Right upper limb (group FMA23103): `rightArm` FMA37722, `rightForearm` FMA38266, `rightHand` FMA38296
- Left upper limb (group FMA23104): `leftArm` FMA37723, `leftForearm` FMA38267, `leftHand` FMA38297
- Right lower limb (group FMA23105): `rightThigh` FMA37791, `rightLeg` FMA37829, `rightFoot` FMA37835
- Left lower limb (group FMA23106): `leftThigh` FMA37792, `leftLeg` FMA37830, `leftFoot` FMA37836

Each limb part's side is its own, and its region is Upper limb or Lower limb.

**Landmarks.** Each is taken from skeleton parts via `ctx.skeletonMesh` (look up ids by name in `packages/human-body/src/data/skeleton.ts`):
- **Limb joints:**
  - shoulder = top of the humerus head;
  - elbow = centre of the humerus's distal end;
  - wrist = centre of the radius's distal end;
  - hand tip = distal end of the third metacarpal plus 0.08 m along the forearm direction;
  - hip = top of the femur head;
  - knee = centre of the femur's distal end;
  - ankle = centre of the tibia's distal end;
  - toe = distal end of the second metatarsal plus 0.04 m forward.
- **Axial segments:**
  - head = from mandible-bottom centre to skull top;
  - neck = from manubrium top to mandible-bottom centre;
  - trunk = from sacrum bottom to C7.
- **Levels:**
  - `chestAbdomenY` = bottom of the xiphoid process;
  - `abdomenPelvisY` = top of the hip bones (iliac crest);
  - `spineZ(y)` = the z of the vertebral column at height y (interpolated over vertebra box centres);
  - `pubicSymphysis` = the mean of the two hip bones' most medial, lowest anterior vertices.

**Classification:**
1. Each triangle goes to the nearest segment by centroid-to-segment distance (ties broken by `SKIN_REGIONS` order).
2. Trunk triangles split by `z < spineZ(y)`:
   - posterior → `back` above `abdomenPelvisY`, `buttock` below;
   - anterior → `chest` above `chestAbdomenY`, `abdomen` down to `abdomenPelvisY`, `pelvis` below.
3. Genital-zone triangles are removed from their region and become `GENITAL_SKIN_ID`.

**Genital zone.** It is the connected set of skin triangles, grown from the skin triangle nearest `pubicSymphysis + (0, −0.06, +0.05)`. Growth stays within 0.12 m of that seed and never takes a triangle whose centroid is lateral to |x| > 0.06 m. The builder tunes the numbers until the zone is exactly the external genitalia, its boundary is one closed loop, and renders show no thigh or abdominal skin in it.

**Neutral patch:**
1. Take the zone's boundary loop and fit a plane to it (PCA).
2. Triangulate the projected loop with `earcut`.
3. Subdivide by edge midpoints until every edge is ≤ 6 mm.
4. Place interior vertices on a quadratic surface least-squares-fitted to the skin vertices within 0.03 m outside the boundary.
5. Run 10 Laplacian smoothing passes with boundary vertices fixed.
6. Orient the triangles so normals agree with the adjacent skin.
7. Make the boundary vertices exactly the zone's boundary positions, so the patch is watertight against `pelvis`.

- [ ] **Step 1: Write failing tests:**
  - **`classifySkin` on a synthetic stick-figure mesh** (marked synthetic), with landmarks given directly:
    - every triangle is assigned;
    - points beside the right forearm segment go to `rightForearm`;
    - front-low trunk points go to `pelvis`, back-high to `back`.
  - **`neutralPatch` on a synthetic plane with a cylindrical bump** (zone = the bump):
    - every patch vertex is within 1 mm of the plane;
    - the boundary positions equal the hole's boundary;
    - no patch normal faces against the plane's normal.
  - **Real data** (gated on `.cache` like the other real-data tests), `splitSkin` on FJ2810:
    - all 21 keys are present (19 regions, genitals, neutral) and non-empty;
    - each right-side region's mean x is < 0 and each left's > 0;
    - the genital zone is one connected component with one boundary loop;
    - the triangle count of all non-variant pieces equals FJ2810's.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Write a scratch script (in the SDD workspace) that renders the split skin, coloured by region, from the front, back and side, plus close-ups of the groin with the real zone and with the neutral patch. Look at them and iterate until the regions sit where a person expects and the patch looks smooth. Put the images' paths in the report.
- [ ] **Step 4:** Run `pnpm --filter pipeline test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pipeline): cut the skin into body regions and build the neutral groin patch`.

---

### Task 6: The skin layer

**Files:**
- Create: `tools/pipeline/src/rules/skin.ts`; generated `tools/pipeline/curation/skin-{parts,groups,excluded}.csv`, plus `skin-overrides.csv` only if needed; generated `packages/human-body/src/data/skin.ts` and `assets/male/skin.glb`.
- Modify: `src/layer-rules.ts` (register in `LAYER_RULES`), `src/build.ts` (append `'skin'` to `BUILT_LAYERS`; skin settings), `packages/human-body/src/core/groups.ts` (`Groups.skin`, `Groups.hair`), `packages/human-body/README.md`, `packages/human-body/ATTRIBUTION.md`, `apps/web-demo/e2e/interactions.spec.ts`.

**Interfaces:**
- Consumes: Task 2's split path and settings, Task 4's variant handling, Task 5's `splitSkin` and `SKIN_REGIONS`.
- Produces: the skin layer in `getAvailableModels()`; `Groups.skin = 'FMA7163'`, `Groups.hair = 'FMA53667'`.

**Rules (`rules/skin.ts`):**
- **Claims:** FJ2810 (shared by every region part plus `GENITAL_SKIN_ID`, cut with `split = splitSkin`), FJ2813 (`FMA54241` Hair of head, kind `hair`, midline, Head) and FJ2815 (`FMA54319` Pubic hair, kind `hair`, `sensitive`, midline, Pelvis).
- **Genital skin part:** `FMA322817` "Skin of male external genitalia", kind `skin`, midline, Pelvis, `sensitive`, group FMA7163.
- **Groups:**
  - root `FMA7163` Skin, with children FMA12167 Skin of trunk, FMA23103/FMA23104 skin of right/left upper limb, and FMA23105/FMA23106 skin of right/left lower limb;
  - second root `FMA53667` Hair, holding both hair parts.

**Steps:**
- [ ] **Step 1: Write failing tests:**
  - **`rules/skin.ts` on the real headers** (gated): the proposal has 22 parts (19 regions, the genital skin and 2 hair parts), 20 of them sharing FJ2810. The hair parts have kind `hair`; pubic hair and genital skin are `sensitive`.
  - **e2e** in `interactions.spec.ts`:
    - **`skin alone: a chest tap reports Skin of anterior chest`.** Check skin, uncheck skeleton, `/?focus=FMA10461`, centre tap gives `"id": "FMA10461"`.
    - **`skin over skeleton is see-through by default: a chest tap reports a bone`.** Both layers on, focus FMA7487 (body of sternum); the centre tap does not report a skin id.
    - **`neutral groin by default; show genitals swaps it`.** Skin only, focus FMA322817 (focus frames a part even while it is hidden). A centre tap hits the neutral patch and reports `"id": "FMA22984"`. After checking "Show genitals" and settling, the same tap reports `"id": "FMA322817"`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Build the layer:**
  1. Implement the rules and settings, then run `pnpm pipeline:generate skin` and `pnpm pipeline:build`.
  2. Tune the skin `ratio`/`error` so `skin.glb` ≤ 2,000,000 bytes, then record them in `LAYER_BUILD_SETTINGS`.
  3. Run a seam check in the build test: rebuild skin, then check that every border vertex position of each region part appears in a neighbouring region part.
  4. Update the README (layers available, skin parts), `Groups`, and `ATTRIBUTION.md` (skin regions cut; neutral groin patch made by Plan B's pipeline; the real genital skin still ships, as a sensitive part).
- [ ] **Step 4: Verify.**
  1. Run `pnpm --filter pipeline test`, the package tests and typecheck, and `pnpm test:e2e`.
  2. Screenshot the web demo in four states, and look at each:
     - skin alone;
     - skin with skeleton (default see-through);
     - groin neutral;
     - groin with Show genitals.
  3. Report bytes, triangles, chunks and the catalog gzip total.
- [ ] **Step 5:** Commit `feat: skin layer (body regions, hair, neutral groin by default)`.

---

### Task 7: Muscle rules

**Files:**
- Create: `tools/pipeline/src/rules/muscles.ts`, `tools/pipeline/test/fixtures/muscle-headers.json` (real OBJ header excerpts: about 15 meshes covering every case below), `tools/pipeline/test/muscle-rules.test.ts`.
- Modify: `src/layer-rules.ts` (register).
- Generated: `tools/pipeline/curation/muscles-{parts,groups,excluded}.csv`, plus `muscles-overrides.csv` for the cases the rules cannot resolve.

**Interfaces:**
- Consumes: `LayerRules`, `Proposal`, `sideFromName` (`src/curation.ts`), `FmaIndex`.
- Produces: `musclesRules: LayerRules`.

**Rules:**
- **Claims:** see Global Constraints (`FMA5022`, `FMA9721`, `FMA9722`, `FMA10474` ancestry; the "<part> of right|left <muscle>" name rule; names containing "tendon"). Papillary muscles (heart) are not claimed: their ancestry is cardiac.
- **Parts:** one part per FMA concept; several meshes of one concept form one part.
  - **Kind:** `tendon` for Tendon/Aponeurosis ancestry or a name matching `/tendon|aponeurosis/i`; otherwise `muscle`.
  - **Side:** `sideFromName`.
  - **Name:** the FMA label.
- **Groups:**
  - The root is `FMA32558` Musculature.
  - For a whole muscle: its is-a ancestors strictly between `FMA5022` and the part become groups, root first.
  - For a muscle zone or head: its whole muscle (resolved by the name rule) is a group under that muscle's ancestors, and the zone is a part in it.
  - Afterwards, collapse any non-root group that has exactly one child.
- **Region:** from ancestry: FMA9616 → Head, FMA9617 → Neck, FMA9619 → Thorax, FMA9620 → Abdomen, FMA85216 → Back, FMA19086 → Pelvis, FMA9621 → Upper limb, FMA9622 → Lower limb. Otherwise use the override.
- **Unresolved cases** (e.g. the levator ani portions iliococcygeus, pubococcygeus and puborectalis, which have no "of <muscle>" in their names) get rows in `muscles-overrides.csv` with `group_id` and `region`, each with a reason. The build fails while any part lacks a region.

- [ ] **Step 1: Write failing tests** on the fixture:
  - a plain muscle → part, kind `muscle`, group chain under FMA32558, region from ancestry;
  - "Long head of right biceps femoris" → part under group "Right biceps femoris";
  - "Ascending part of right trapezius" → under "Right trapezius" via the name rule;
  - "Right calcaneal tendon" → kind `tendon`;
  - "Tendon of right levator palpebrae superioris" → kind `tendon`, group the muscle;
  - a papillary muscle → not claimed;
  - a levator ani portion → `region` missing without overrides;
  - single-child collapse;
  - byte-stable CSV output.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL.
- [ ] **Step 3: Implement and generate.**
  1. Implement the rules, then run `pnpm pipeline:generate muscles`.
  2. Read the generated CSVs and add overrides until every part has a region and a group. Each override gets a reason.
  3. Check that no claimed mesh is double-assigned with the skeleton or skin; the assignment report must show 0 conflicts.
  4. Report counts: parts, groups, tendons, overrides.
- [ ] **Step 4:** Run `pnpm --filter pipeline test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pipeline): muscle rules (muscles, heads, tendons; groups and regions from FMA)`.

---

### Task 8: The muscles layer

**Files:**
- Modify: `tools/pipeline/src/build.ts` (append `'muscles'` to `BUILT_LAYERS`; muscle settings), `packages/human-body/src/core/groups.ts` (`Groups.musculature = 'FMA32558'`), `README.md`, `ATTRIBUTION.md`, `apps/web-demo/e2e/interactions.spec.ts`.
- Generated: `packages/human-body/src/data/muscles.ts`, `assets/male/muscles.glb`, `tools/pipeline/out/report.json`.

**Interfaces:**
- Consumes: Task 7's `musclesRules`; the Task 2 build path.
- Produces: the muscles layer in `getAvailableModels()`.

- [ ] **Step 1: Write failing e2e tests:**
  - **`muscles: a tap on the right thigh reports a muscle`.** Muscles only, `/?focus=<id of Right rectus femoris from the generated catalog>`; the centre tap reports that id.
  - **`a selected muscle under see-through skin wins the tap`.** Skin and muscles on, search and select Right rectus femoris, focus it. The centre tap reports the muscle, not skin.
  - **`hiding the muscles group lets taps reach bone`.** Muscles and skeleton on, focus the right femur, hide `FMA32558` through a URL or demo control. The centre tap reports `FMA24474`. Add a "Hide group" field to the demo if no control exists.
- [ ] **Step 2:** Run `pnpm test:e2e`. Expected: FAIL.
- [ ] **Step 3: Build the layer.**
  1. Append the layer and run `pnpm pipeline:build`.
  2. Tune the muscles `ratio`/`error` until `muscles.glb` ≤ 8,000,000 bytes, then record them.
  3. Update the README (muscles available; group constant), `Groups` and `ATTRIBUTION.md`.
- [ ] **Step 4: Verify.**
  1. Run `pnpm --filter pipeline test`, the package tests and typecheck, `pnpm test:e2e`, and the native-demo typecheck plus the expo export into the SDD workspace.
  2. Screenshot the web demo and look at each:
     - muscles alone, front and back;
     - "All layers" (skeleton + skin + muscles);
     - muscles at opacity 0.6 over the skeleton.
  3. Report bytes, triangles, chunks, draw calls with all three layers, the catalog gzip total, and the idle draw count (should be 0).
- [ ] **Step 5:** Commit `feat: muscles layer`.
