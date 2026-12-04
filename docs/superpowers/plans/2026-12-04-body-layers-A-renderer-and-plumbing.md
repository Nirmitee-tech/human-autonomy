# Body Layers, Plan A: Merged-Layer Renderer and Shared Plumbing — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redraw the skeleton as one merged mesh per layer (lookup-texture styling, BVH picking, render on demand), and put in place everything the new layers share: types, `systemOpacity`, `showGenitals`, per-layer catalog and report, and the rule-based layer generator.

**Architecture:**
- **Pipeline.** It writes one GLB per layer. Each GLB has a single merged primitive with a per-vertex `_PART` index and a part table in the node's `extras`.
- **Scene.** It loads each layer into two meshes that share one geometry: an opaque pass and a see-through pass. Both read each part's colour and state from a small `DataTexture`, so changing a prop rewrites texels, not materials.
- **Taps.** They go through a per-layer raycast wrapper. It uses `three-mesh-bvh` and applies the Phase 1 pick rule (solid beats see-through, hidden never hit) inside the layer.
- **Frames.** They are drawn only on demand.

The skeleton is the only layer with geometry at the end of this plan. Plans B and C add skin, muscles, organs, lungs, arteries and veins on top of it.

**Tech Stack:**
- Packages: TypeScript ~6.0.3, React 19.3, three 0.187, @react-three/fiber 9.8.2, three-mesh-bvh 0.10.x (MIT).
- Pipeline: @gltf-transform 4.5 and meshoptimizer 1.3.
- Tests: vitest 5, Playwright 1.65.
- Tooling: pnpm 11 workspaces, Node 22.

**Spec:** `docs/superpowers/specs/2026-12-04-body-layers-design.md`. It builds on Phase 1, `docs/superpowers/specs/2026-12-03-skeleton-viewer-design.md`. This plan covers §9.12 steps 1–2: the renderer rework and the shared plumbing.

## Global Constraints

- **Geometry encoding:** no Draco or meshopt compression (Hermes has no WebAssembly); `KHR_mesh_quantization` only, with positions int16 and normals int8.
- **Coordinates:** metres, Y-up, facing +Z, person's left at +X, floor at y = 0.
- **Placement:** one offset for all layers, from the union box of the skeleton meshes plus the skin mesh `FJ2810`. It centres x/z on that box and puts its lowest point at y = 0.
- **Per-layer GLB budgets** (bytes; the build fails above them): skeleton 5,000,000, skin 2,000,000, muscles 8,000,000, organs 8,000,000, arteries 5,000,000, veins 5,000,000.
- **Catalog budget:** at most 350,000 bytes gzipped for all `src/data/*.ts` together. The build fails above it, with a message saying the user must decide (lazy descriptions would change the API).
- **CDN limit:** every asset file stays under 20 MB (jsDelivr's per-file limit).
- **Tap rule:**
  - A part drawn below 50% opacity counts as see-through for taps; at 50% or more it is solid.
  - The nearest solid part wins, else the nearest see-through part.
  - Hidden parts are never hit.
  - Pointer travel over 6 px is a drag, not a tap.
- **Selected and highlighted parts** are always drawn at opacity 1.
- **`xray`:** parts that are neither selected nor highlighted get opacity `min(layer opacity, 0.15)`.
- **`systemOpacity` default:** skin is 0.3 when `systems` contains `'skin'` and at least one other system, otherwise 1; every other layer is 1. Explicit values win. They are clamped to [0, 1], with a dev warning; a non-number is ignored, with a dev warning.
- **`showGenitals`** defaults to `false`. While false, parts with `sensitive: true` are not drawn and cannot be tapped, whatever the other props say.
- **`SystemId`** = `'skeleton' | 'skin' | 'muscles' | 'organs' | 'arteries' | 'veins' | 'nervous' | 'lymphatic'`. `'vascular'` is removed.
- **Part IDs and group IDs** are FMA IDs (Phase 1 rule).
- **Peer ranges are unchanged:** react >=19 <19.4, three >=0.187, @react-three/fiber ^9.8, react-native >=0.79.
- **Licences:** three-mesh-bvh is MIT. No share-alike or non-commercial data or text.
- **Commit messages** end with these two lines:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01NMyJc7MjuGCDUVLpNrDVCr
  ```
- **Do not push, merge or publish.**
- **Test commands:**
  - `pnpm --filter pipeline test`
  - `pnpm --filter @nirmitee/human-body test`
  - `pnpm --filter @nirmitee/human-body typecheck`
  - `pnpm test:e2e`

  Run `pnpm pipeline:build` only where a task says so. It needs the downloaded sources in `tools/pipeline/.cache`, which are already present.

## Review Focus

1. **An old-format or wrong GLB:** a cached 0.1.0 per-part `skeleton.glb`, or a host's bundled stale file. It must report `model-load-failed` with a message naming the missing layer table, and the rest of the scene must still render. Tested in Task 3 (`readLayer` error) and Task 4 (scene test).
2. **Hosts passing fresh arrays every render:** content-equal visuals must not rewrite the texture or request a frame. Tested in Task 3 (`writeLayerState` returns false; no `needsUpdate`) and Task 5 (the idle e2e draws nothing).
3. **Two `<HumanBody>` viewers on one page sharing one cached GLB:** selection in one must not tint the other. Each mount owns its state texture and materials. Tested in Task 3.
4. **A tap whose nearest hit is a hidden part, with a see-through part behind it:** the see-through part is reported. When every hit is hidden, nothing fires. Tested in Task 3 (`layerRaycast`).
5. **More than 256 parts in a layer** (the skeleton already has 268): texel addressing must wrap to the next row correctly, and part 267's colour must land on part 267. Tested in Task 3 (`stateTextureSize` and the index → texel test).

---

### Task 1: Stop rejecting human-written Uberon definitions

**Files:**
- Modify: `tools/pipeline/src/text.ts:41-52` (`GENERATED_SENTENCE`, `isGeneratedDefinition`)
- Modify: `tools/pipeline/test/text.test.ts:100-111`
- Regenerate: `packages/human-body/src/data/skeleton.ts`, `tools/pipeline/out/report.json` (via `pnpm pipeline:build`)

**Interfaces:**
- Produces: `isGeneratedDefinition(definition: string, xrefs?: string[]): boolean` (same signature, narrower rule).

Today any definition shaped like "A/An … that is part of / in the …" is treated as machine-made. 312 human-written Uberon definitions match that shape, for example "A cardiac atrium that is in the right side of the heart. It receives deoxygenated blood…". New rule: a definition is generated when any of these holds:
- it is tagged `OBOL:automatic`;
- it carries the inline "[Automatically generated definition]";
- it matches `GENERATED_SENTENCE` **and** `MACHINE_TELLTALE = /\b[a-z]+_[a-z_]+\b|\ban? entire\b|^A (?:[aeioAEIO]|upper\b|under)/`.

`MACHINE_TELLTALE` catches a relation name with underscores, "a entire", or a wrong article.

- [ ] **Step 1: Replace the test `isGeneratedDefinition: the OBOL:automatic tag, the inline tag, or the template sentence`** with `isGeneratedDefinition: tags, or the template sentence with a machine telltale`:

```ts
expect(isGeneratedDefinition('A distal carpal bone that proximally_connected_to a forelimb.', ['OBOL:automatic'])).toBe(true);
expect(isGeneratedDefinition('Any muscle organ that is part of a pes [Automatically generated definition].')).toBe(true);
expect(isGeneratedDefinition('A clavicle that is in the right side of a entire appendicular skeleton.')).toBe(true);
expect(isGeneratedDefinition('A bone that is part of a proximally_connected_to forelimb.')).toBe(true);
expect(isGeneratedDefinition('A upper second secondary molar tooth that is in the right side of the upper jaw region.')).toBe(true);
expect(isGeneratedDefinition('A distal phalanx that is part of a hand digit 2.', ['OBOL:automatic'])).toBe(true);
// human-written, untagged: kept
expect(isGeneratedDefinition('A distal phalanx that is part of a hand digit 2.')).toBe(false);
expect(isGeneratedDefinition('A cardiac atrium that is in the right side of the heart. It receives deoxygenated blood.', ['https://orcid.org/0000-0002-6601-2165'])).toBe(false);
expect(isGeneratedDefinition('A cardiac ventricle that is in the left side of the heart.')).toBe(false);
expect(isGeneratedDefinition('A urethra that is part of a male reproductive system.')).toBe(false);
expect(isGeneratedDefinition('The quadrilateral bone that forms the prominence of the cheek.', ['UBERON:cjm'])).toBe(false);
```

- [ ] **Step 2:** Run `pnpm --filter pipeline test -- text`. Expected: FAIL on the three `false` cases for untagged template sentences.
- [ ] **Step 3:** Implement the new rule in `text.ts`. Update the doc comment to say why: the curated template copies are readable; only machine telltales mark text that reads badly.
- [ ] **Step 4:** Run `pnpm --filter pipeline test`. Expected: PASS. The existing "no generated text survives" build test must still pass.
- [ ] **Step 5:** Run `pnpm pipeline:build`, then `git diff --stat packages/human-body/src/data/skeleton.ts`. Some skeleton descriptions may change from none to a definition, or from Uberon to Uberon. Read every changed description in the diff and confirm it reads as plain English. Put the count of changed descriptions in your report.
- [ ] **Step 6:** Run `pnpm --filter @nirmitee/human-body test`. Expected: PASS.
- [ ] **Step 7:** Commit `fix(pipeline): keep human-written Uberon definitions that use the template shape`.

---

### Task 2: Layer GLB writer (merged primitive, part table, shared placement)

**Files:**
- Create: `tools/pipeline/src/layer-glb.ts`
- Create: `tools/pipeline/test/layer-glb.test.ts`
- Modify: `tools/pipeline/src/coords.ts` (add `SKIN_MESH_ID`)
- Not yet wired into `build.ts` (Task 4 switches over).

**Interfaces:**
- Consumes: `ObjMesh` (`src/obj.ts`), `placement(boxes)` (`src/coords.ts`), `Vec3` and `GlbBounds` (`src/glb.ts`).
- Produces:

```ts
export const SKIN_MESH_ID = 'FJ2810'; // in coords.ts: the whole-body skin; its soles set the floor
export type LayerId = 'skeleton' | 'skin' | 'muscles' | 'organs' | 'arteries' | 'veins';
export interface LayerPart { id: string; meshes: ObjMesh[] }            // glTF space (metres, Y-up), before offset
export interface LayerGlbOptions { layer: LayerId; ratio: number; error: number; offset: Vec3 }
export async function buildLayerGlb(parts: LayerPart[], opts: LayerGlbOptions): Promise<Uint8Array>;
export interface LayerGlbPart { id: string; triangles: number; vertices: number; box: GlbBounds }
export interface LayerGlbInfo { layer: LayerId; parts: LayerGlbPart[]; triangles: number; vertices: number; bounds: GlbBounds }
export async function inspectLayerGlb(bytes: Uint8Array): Promise<LayerGlbInfo>;
/** The node extras key and its shape (the package reads the same shape in Task 3). */
export const LAYER_EXTRAS_KEY = 'humanBody';
export interface LayerExtras { formatVersion: 1; layer: LayerId; parts: string[]; boxes: [number, number, number, number, number, number][] }
```

**File format** (the package depends on it exactly):
- One scene with one node, named `<layer>`. Its mesh is also named `<layer>`, with one primitive.
- Attributes:
  - `POSITION`: quantised to int16, with the node's dequantisation transform;
  - `NORMAL`: int8 normalised;
  - `_PART`: `UNSIGNED_SHORT`, not normalised, holding the part's index in `parts`, in input order.
- Indices are `uint16` when the vertex count is ≤ 65,535, else `uint32`.
- `node.extras.humanBody` is a `LayerExtras`. Each box is `[minX, minY, minZ, maxX, maxY, maxZ]` in scene (world) metres, rounded to 0.0001.
- No materials and no textures.

**Algorithm:**
1. Add each part as its own node (as `buildGlb` does today), with `offset` applied.
2. Run `weld()` and meshoptimizer `simplify({ ratio, error })` per part. Never weld across parts.
3. Read each part's simplified float arrays back and concatenate them into one primitive with `_PART` filled.
4. Remove the per-part nodes.
5. Quantise `POSITION` and `NORMAL` only.

Throw if:
- there are more than 65,535 parts;
- a part ID is duplicated;
- a part has no meshes;
- a part loses all its triangles.

- [ ] **Step 1: Write failing tests** in `layer-glb.test.ts`. Use two or three tiny synthetic `ObjMesh` cubes, marked as synthetic in a comment:

```ts
test('buildLayerGlb: one node and one primitive named after the layer, with _PART and the part table', async () => {
  const bytes = await buildLayerGlb([cube('FMA1', [0, 0, 0]), cube('FMA2', [1, 0, 0])], { layer: 'skeleton', ratio: 1, error: 0, offset: [0, 0, 0] });
  const doc = await new NodeIO().registerExtensions([KHRMeshQuantization]).readBinary(bytes);
  const nodes = doc.getRoot().listNodes();
  expect(nodes.map((n) => n.getName())).toEqual(['skeleton']);
  const prim = nodes[0]!.getMesh()!.listPrimitives();
  expect(prim).toHaveLength(1);
  const part = prim[0]!.getAttribute('_PART')!;
  expect(part.getComponentType()).toBe(Accessor.ComponentType.UNSIGNED_SHORT);
  expect(part.getNormalized()).toBe(false);
  expect(new Set(part.getArray())).toEqual(new Set([0, 1]));
  expect(nodes[0]!.getExtras()).toMatchObject({ humanBody: { formatVersion: 1, layer: 'skeleton', parts: ['FMA1', 'FMA2'] } });
});
test('buildLayerGlb: part boxes are world-space and include the offset', /* cube at x=1 size 0.1, offset [0, 0.5, 0] → box[1]≈0.45 etc. via toBeCloseTo(4) */);
test('buildLayerGlb: no vertex is shared between parts (weld stays inside a part)', /* two cubes touching at a face: every triangle's three _PART values are equal */);
test('buildLayerGlb: uint32 indices above 65,535 vertices, uint16 at or below', /* one part with 70,000 vertices vs a small one */);
test('buildLayerGlb: rejects duplicate ids, empty parts and > 65,535 parts', /* expect(...).rejects.toThrow(/duplicate part id/) etc. */);
test('inspectLayerGlb: per-part triangles, vertices and boxes from _PART; totals and bounds', /* parts[1].triangles === 12 for a cube */);
```

- [ ] **Step 2:** Run `pnpm --filter pipeline test -- layer-glb`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `buildLayerGlb` and `inspectLayerGlb` in `src/layer-glb.ts`, and add `SKIN_MESH_ID` to `coords.ts`. `inspectLayerGlb` must count each part's triangles and vertices from `_PART`. It must compute boxes from the dequantised positions, as a cross-check against `extras`.
- [ ] **Step 4:** Run `pnpm --filter pipeline test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pipeline): merged layer GLB writer with per-vertex part index and part table`.

---

### Task 3: Layer rendering pieces in the package (state texture, materials, raycast, LayerModel)

**Files:**
- Modify: `packages/human-body/src/core/visuals.ts`. Replace `translucent: boolean` with `opacity: number`, and add `XRAY_OPACITY = 0.15`, `SEE_THROUGH_BELOW = 0.5` and `isSeeThrough(v)`.
- Modify: `packages/human-body/src/scene/picking.ts`. `pickPart` uses `isSeeThrough`.
- Modify: `packages/human-body/src/scene/materials.ts`. It now uses `opacity`; it is deleted in Task 4.
- Create: `packages/human-body/src/scene/layer-state.ts`, `layer-material.ts`, `layer-raycast.ts`, `LayerModel.tsx`.
- Create: `packages/human-body/test/layer-fixture.ts`. It holds `fakeLayerSource(parts: { id: string; at: [number, number, number]; size?: number }[], layer?: string): Object3D`. The result is shaped like GLTFLoader's output for a Task 2 file: one `Mesh` whose `BufferGeometry` has `_part` (lower case, as GLTFLoader names custom attributes) and `userData.humanBody` holding the `LayerExtras`.
- Create tests: `test/layer-state.test.ts`, `test/layer-material.test.ts`, `test/layer-raycast.test.ts`, `test/layer-model.test.tsx`.
- Modify: `packages/human-body/package.json`. Add `"three-mesh-bvh": "~0.10.0"` to `dependencies`, then run `pnpm install`.
- Modify: `test/visuals.test.ts`, `test/picking.test.ts`, `test/materials.test.ts` for `opacity`.

**Interfaces:**
- Consumes: `LayerExtras`, `LAYER_EXTRAS_KEY` (shape from Task 2; redeclare the type in `src/scene/layer-state.ts`, because the package must not import the pipeline), `Catalog`, `ModelInfo`, `PartVisual`.
- Produces:

```ts
// core/visuals.ts
export interface PartVisual { visible: boolean; emphasis: 'selected' | 'highlighted' | 'none'; color: string | null; opacity: number }
export const XRAY_OPACITY = 0.15;
export const SEE_THROUGH_BELOW = 0.5;
export function isSeeThrough(v: PartVisual): boolean; // v.opacity < 0.5
// scene/layer-state.ts
export const STATE_COLUMNS = 256;
export const BASE_COLORS: Record<BodyPart['kind'], string>; // moved here from materials.ts
export const SELECTED_TINT = '#3b82f6';
export const HIGHLIGHT_TINT = '#f59e0b'; // tint amount 0.5, as Phase 1
export function stateTextureSize(partCount: number): { width: number; height: number }; // width 256, height max(1, ceil(n/256))
export function texelOf(index: number): { x: number; y: number };                      // { x: index % 256, y: floor(index / 256) }
export function writeLayerState(out: Uint8Array, partIds: readonly string[], kinds: readonly BodyPart['kind'][], visuals: Map<string, PartVisual>): boolean; // true if any byte changed
export function stateAt(data: Uint8Array, index: number): { hidden: boolean; seeThrough: boolean };
// scene/layer-material.ts
export function createLayerMaterials(state: DataTexture): { opaque: MeshStandardMaterial; seeThrough: MeshStandardMaterial };
// scene/layer-raycast.ts
export function partIndexOfFace(geometry: BufferGeometry, faceIndex: number): number;
export function layerRaycast(mesh: Mesh, raycaster: Raycaster, intersects: Intersection[], state: Uint8Array, partIds: readonly string[]): void;
export type LayerHit = Intersection & { partId: string };
// scene/LayerModel.tsx
export interface LoadedLayer { url: string; info: ModelInfo; root: Object3D; partIds: readonly string[]; partBoxes: Map<string, Box3>; box: Box3 }
export function readLayer(source: Object3D): { mesh: Mesh; partIds: string[]; boxes: Box3[] }; // throws Error('not a layer model: no humanBody part table') etc.
export function LayerModel(props: { url: string; info: ModelInfo; catalog: Catalog; visuals: Map<string, PartVisual>; onLoaded: (layer: LoadedLayer) => () => void }): JSX.Element;
```

**Texel encoding.** RGBA8, `NoColorSpace`, `NearestFilter`, no mipmaps.
- `rgb` is the final colour, as three's linear working-space `Color` values × 255: the base colour by kind, or `v.color` if set; then lerp 0.5 towards the tint when `emphasis` is not `'none'`. These are the same rules as today's `materials.ts` `apply`.
- `a` is `0` when the part is not visible, else `max(1, round(opacity × 255))`.
- `stateAt` gives `hidden = a === 0` and `seeThrough = a < 128`. Opacity 0.5 encodes as 128, which counts as solid; 0.49 encodes as 125, which counts as see-through.

**Shader injection** (`onBeforeCompile` on `MeshStandardMaterial`, `roughness 0.6`, `metalness 0`):
- Vertex: `attribute float _part; uniform sampler2D partState; varying vec4 vPartState;` and `vPartState = texelFetch(partState, ivec2(int(_part) % 256, int(_part) / 256), 0);`.
- Fragment, opaque pass: `if (vPartState.a < 254.5 / 255.0) discard;`, then `diffuseColor.rgb = vPartState.rgb;`.
- Fragment, see-through pass: `if (vPartState.a < 0.5 / 255.0 || vPartState.a >= 254.5 / 255.0) discard;`, then `diffuseColor = vec4(vPartState.rgb, vPartState.a);`. The material is `transparent: true, depthWrite: false`.
- The two passes return different `customProgramCacheKey`s.

**`layerRaycast`:**
1. Use `geometry.boundsTree` (built with three-mesh-bvh's `MeshBVH` on first use and cached on the geometry, so clones share it) to collect **all** hits along the ray, not just the first.
2. Map each hit to a part index by `partIndexOfFace`.
3. Drop hidden parts.
4. Push **one** intersection: the nearest solid hit, else the nearest see-through hit. It carries `partId`.

Exactly one hit per mesh is required, because R3F de-duplicates intersections per object.

**`LayerModel`:**
- Clone the cached source per mount (geometry stays shared).
- Create its own `DataTexture` and the two materials.
- Build two meshes on the same geometry:
  - **opaque:** `raycast` set to the wrapper, `userData = { sex, system }`;
  - **see-through:** `raycast` is a no-op, `renderOrder = 1`.
- On every change of `visuals`, call `writeLayerState`. Only if it returns true, set `texture.needsUpdate = true`.
- `onLoaded` gets the world-space part boxes from the table.
- Dispose the texture and materials on unmount.

- [ ] **Step 1: Write the failing tests.**

`layer-state.test.ts`:
```ts
test('stateTextureSize and texelOf wrap at 256 columns', () => {
  expect(stateTextureSize(1)).toEqual({ width: 256, height: 1 });
  expect(stateTextureSize(268)).toEqual({ width: 256, height: 2 });
  expect(texelOf(267)).toEqual({ x: 11, y: 1 });
});
test('writeLayerState: hidden → a=0; opacity 0.5 → 128 (solid); 0.49 → see-through; selected tints towards #3b82f6', /* ... */);
test('writeLayerState: the part at index 267 gets its own colour (second row)', /* partColors for the 268th id */);
test('writeLayerState: content-equal visuals change nothing and return false', /* call twice, second returns false */);
```
`layer-material.test.ts`: call each material's `onBeforeCompile` on `{ vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader, uniforms: {} }`. Check that:
- the vertex source contains `texelFetch(partState`;
- the opaque fragment contains `discard`;
- `uniforms.partState.value` is the texture;
- the two cache keys differ.

`layer-raycast.test.ts`: a `fakeLayerSource` with boxes A (z = 0.5), B (z = 0) and C (z = −0.5) on one line, and a `Raycaster` from z = +5 looking down −z. Cases:
- all solid → one hit, A;
- A hidden → B;
- A see-through → B;
- A and B see-through, C hidden → A;
- all hidden → no hit;
- `partIndexOfFace` returns the right index for a face of C.

`layer-model.test.tsx` (`@react-three/test-renderer`, through the existing `test/r3f.ts` helpers):
- mounts give two meshes sharing one geometry;
- the texture alpha for a hidden part is 0;
- changing `visuals` sets `needsUpdate` and a content-equal change does not;
- two mounts of the same source keep separate textures: selecting in one leaves the other's bytes unchanged;
- `onLoaded` gets `partBoxes` for every id;
- `readLayer(new Group())` throws `/no humanBody part table/`.

- [ ] **Step 2:** Run `pnpm --filter @nirmitee/human-body test`. Expected: the new tests FAIL; the existing tests fail only where `translucent` was renamed.
- [ ] **Step 3:** Implement the `visuals.ts` change and update `picking.ts`, `materials.ts` and their tests. `translucent: true` becomes `opacity: XRAY_OPACITY`; otherwise `opacity: 1`.
- [ ] **Step 4:** Implement `layer-state.ts`, `layer-material.ts`, `layer-raycast.ts` and `LayerModel.tsx`, and add the `three-mesh-bvh` dependency.
- [ ] **Step 5:** Run `pnpm --filter @nirmitee/human-body test`, then `typecheck`. Expected: PASS. `Scene` still renders through `BodyModel`; nothing uses `LayerModel` yet.
- [ ] **Step 6:** Commit `feat(scene): layer state texture, two-pass layer materials, BVH layer raycast, LayerModel`.

---

### Task 4: Switch the skeleton to the merged-layer format

**Files:**
- Modify: `tools/pipeline/src/build.ts`. It writes the skeleton through `buildLayerGlb`, and the offset comes from `placement` over the skeleton mesh boxes plus `SKIN_MESH_ID`'s box. The report gains `placement: { offset: Vec3; floorMeshId: 'FJ2810' }`, and per-part numbers come from `inspectLayerGlb`. The `--out-suffix` variant keeps working.
- Modify: `tools/pipeline/test/build.test.ts`, `tools/pipeline/test/glb.test.ts`. Delete the per-part writer `buildGlb` and its tests if nothing else uses it; keep `inspectGlb` only if used.
- Regenerate: `packages/human-body/assets/male/skeleton.glb`, `packages/human-body/src/data/skeleton.ts` (unchanged data expected), `tools/pipeline/out/report.json`.
- Modify: `packages/human-body/src/scene/Scene.tsx`:
  - render a `LayerModel` per source;
  - `hitsOf` reads `(intersection as LayerHit).partId` plus `object.userData.{sex, system}`;
  - `focus` unions `layer.partBoxes` for the expanded IDs;
  - the ready box is the union of `layer.box`.
- Delete: `src/scene/BodyModel.tsx` (move `LoadBoundary` to `src/scene/LoadBoundary.tsx`), `src/scene/materials.ts`, `test/materials.test.ts`.
- Modify: `test/scene.test.tsx`. Replace `fakeModel` with `fakeLayerSource`. `hit(r, id)` returns `{ object: <the opaque layer mesh>, distance, point, partId: id }`. Every existing test keeps its name and intent.
- Modify: `test/scene-real-model.test.tsx`. On the real merged GLB:
  - the table lists the 268 modelled parts;
  - the scene frames;
  - a `Raycaster` aimed at the right femur's box centre, used with `layerRaycast` on the opaque mesh, gives intersections which, fired as a click, report `FMA24474`.

**Interfaces:**
- Consumes: Task 2 `buildLayerGlb` and `inspectLayerGlb`; Task 3 `LayerModel`, `LoadedLayer`, `LayerHit` and `readLayer`.
- Produces: `assets/male/skeleton.glb` in the layer format, and `report.json` with `placement`.

- [ ] **Step 1: Write the failing tests.**
  - **`build.test.ts`, the real-data test that runs when sources exist** (it is already gated):
    - the built GLB has exactly one node named `skeleton`;
    - `inspectLayerGlb(...).parts` lists the 268 modelled IDs in curation order;
    - `report.placement.floorMeshId === 'FJ2810'`;
    - `report.heightM` stays within 0.001 of 1.7067. The height is the skeleton's own extent; the offset only translates.
  - **`scene.test.tsx`:** a new test, `a source without a layer table reports model-load-failed and the rest still renders`. It resolves one model with a plain `Group` and expects `onError` with code `model-load-failed`, its message matching `/no humanBody part table/`.
- [ ] **Step 2:** Run both test suites. Expected: FAIL.
- [ ] **Step 3:** Implement the `build.ts` switch. Run `pnpm pipeline:build`. Check:
  - the GLB is under 5,000,000 bytes;
  - the report shows a `placement` offset;
  - the skeleton's `bounds.min[1]` is now above 0, because the skin's soles are lower.

  Write the GLB byte size and `bounds.min[1]` into your report.
- [ ] **Step 4:** Implement the `Scene.tsx` switch and the deletions, then port `scene.test.tsx` and `scene-real-model.test.tsx`.
- [ ] **Step 5:** Run:
  - `pnpm --filter pipeline test`
  - `pnpm --filter @nirmitee/human-body test`
  - `pnpm --filter @nirmitee/human-body typecheck`
  - `pnpm test:e2e`

  Expected: all PASS, including the four Phase 1 e2e tests unchanged.
- [ ] **Step 6:** Take a manual look with Playwright, as in Phase 1. Screenshot the web demo full body and the focused-femur tap, and look at them:
  - the skeleton renders with bone colours;
  - the femur turns blue on selection;
  - x-ray shows translucent bones.

  Save the screenshots in the SDD workspace and name them in your report.
- [ ] **Step 7:** Commit `feat: draw the skeleton as one merged layer mesh (state texture, BVH picking)`.

---

### Task 5: Render on demand

**Files:**
- Modify: `packages/human-body/src/HumanBody.tsx`, `src/HumanBody.native.tsx`: `<Canvas frameloop="demand" …>`.
- Modify: `src/scene/LayerModel.tsx`: call R3F `invalidate()` after a texture write that changed bytes.
- Modify: `src/scene/CameraRig.tsx`. Call `invalidate()`:
  - on each OrbitControls `'change'` (this covers damping);
  - every frame while a tween runs, or while a `request` is pending;
  - when `bounds` change.
- Modify: `test/scene.test.tsx`. Add `selection change requests a frame; a content-equal re-render does not`, using a spy on the R3F store's `invalidate`.
- Modify: `apps/web-demo/e2e/interactions.spec.ts`. Add `idle: nothing is drawn while nothing changes`:
  1. An `addInitScript` wraps `WebGL2RenderingContext.prototype.drawElements` and `drawArrays` to count calls in `window.__draws`.
  2. After `waitReady` and `waitSettled`, read the count, wait 1,500 ms, and expect it unchanged.
  3. Tap the canvas centre at `/?focus=FMA24474` and expect the count to grow.
  4. Resize the viewport to 900×700 and expect the count to grow.

**Interfaces:** none new.

- [ ] **Step 1:** Write both failing tests and run them. Expected: FAIL. The idle count grows under the default `frameloop="always"`.
- [ ] **Step 2:** Implement the changes. Check that the camera tween still completes (the existing focus e2e tests cover this).
- [ ] **Step 3:** Run the package tests, `typecheck` and `pnpm test:e2e`. Expected: PASS.
- [ ] **Step 4:** Commit `perf: render on demand (frames only when something changes)`.

---

### Task 6: New system IDs, part kinds, model method and the sensitive flag

**Files:**
- Modify: `packages/human-body/src/core/types.ts`, `src/core/validate.ts`, `src/core/index.ts`, `src/index.ts`.
- Modify: `src/scene/layer-state.ts`. Add `BASE_COLORS` for the new kinds.
- Modify: `packages/human-body/README.md`. Update the systems list, and say that `vascular` is now `arteries` plus `veins`.
- Modify: `apps/web-demo/src/App.tsx`, `apps/native-demo/App.tsx`. Their system checkbox lists come from `SYSTEM_IDS`.
- Tests: `test/validate.test.ts`, `test/catalog.test.ts`, `test/docs.test.ts` (if it checks the README).

**Interfaces:**
- Produces:

```ts
export type SystemId = 'skeleton' | 'skin' | 'muscles' | 'organs' | 'arteries' | 'veins' | 'nervous' | 'lymphatic';
export const SYSTEM_IDS: readonly SystemId[]; // in that order; exported from the main and /core entries
// BodyPart
kind: 'bone' | 'cartilage' | 'disc' | 'tooth' | 'skin' | 'hair' | 'muscle' | 'tendon' | 'organ' | 'artery' | 'vein';
sensitive?: true;
// PartModel
method: 'source-mesh' | 'ct-segmentation' | 'template-fit' | 'registered-mesh';
```

`BASE_COLORS` additions: skin `#e0b49a`, hair `#3b2a20`, muscle `#b5473a`, tendon `#e6dcc8`, organ `#c98b7d`, artery `#c0392b`, vein `#2f5fa7`.

- [ ] **Step 1: Failing tests.**
  - `validate`:
    - `systems: ['vascular']` → `unknown-system`;
    - `systems: ['arteries']` with male → `model-unavailable` (no model yet);
    - `systems: ['skeleton', 'veins']` still loads the skeleton.
  - `SYSTEM_IDS` equals the eight IDs in order.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. `validate.ts` uses `SYSTEM_IDS`.
- [ ] **Step 4:** Run the package tests, `typecheck`, `pnpm --filter pipeline test` (the pipeline imports the package types) and `pnpm test:e2e`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(core)!: arteries and veins replace vascular; new part kinds and sensitive flag`.

---

### Task 7: `systemOpacity` and `showGenitals`

**Files:**
- Modify: `packages/human-body/src/core/visuals.ts`, `src/props.ts`, `src/scene/Scene.tsx`, `README.md`.
- Tests: `test/visuals.test.ts`, `test/scene.test.tsx`.

**Interfaces:**
- Produces:

```ts
// props.ts (HumanBodyProps)
systemOpacity?: Partial<Record<SystemId, number>>;
showGenitals?: boolean;
// visuals.ts
export interface ViewInputs { /* Phase 1 fields */ systems?: SystemId[]; systemOpacity?: Partial<Record<SystemId, number>>; showGenitals?: boolean }
export const SKIN_COMBINED_OPACITY = 0.3;
export function layerOpacities(systems: SystemId[] | undefined, systemOpacity: Record<string, unknown> | undefined): { opacity: Record<SystemId, number>; warnings: string[] };
```

**Rules:**
- **Part opacity:** a selected or highlighted part is 1. Otherwise it is `min(layer opacity, xray ? XRAY_OPACITY : 1)`.
- **Sensitive parts:** when `showGenitals` is not `true`, a `sensitive` part is not visible. This wins over isolate and every other prop.
- **Warnings:** `Scene` sends each warning from `layerOpacities` through `devWarn` once per distinct `systemOpacity` content. The warnings are:
  - an out-of-range value: `systemOpacity.skin 1.4 is outside 0–1; clamped to 1.`;
  - a non-number: `systemOpacity.skin "x" is not a number; ignored.`;
  - an unknown key: `systemOpacity.vascular is not a system; ignored.`.

- [ ] **Step 1: Failing tests.**

  `visuals.test.ts`:
  ```ts
  test('layerOpacities: skin alone 1; skin with another system 0.3; explicit wins; clamps; ignores non-numbers and unknown keys', () => {
    expect(layerOpacities(['skin'], undefined).opacity.skin).toBe(1);
    expect(layerOpacities(['skin', 'skeleton'], undefined).opacity.skin).toBe(0.3);
    expect(layerOpacities(['skin', 'skeleton'], { skin: 0.8 }).opacity.skin).toBe(0.8);
    expect(layerOpacities(['skin'], { skin: 1.4 })).toMatchObject({ opacity: { skin: 1 }, warnings: [expect.stringMatching(/clamped to 1/)] });
    expect(layerOpacities(['skin'], { skin: -1 }).opacity.skin).toBe(0);
    expect(layerOpacities(['skin', 'skeleton'], { skin: 'x' }).opacity.skin).toBe(0.3);
    expect(layerOpacities(['skeleton'], { vascular: 0.5 }).warnings).toEqual([expect.stringMatching(/not a system/)]);
  });
  test('resolveVisuals: xray composes with layer opacity as a minimum; emphasis is always 1', /* skin 0.3 + xray → 0.15; skin 0.1 + xray → 0.1; selected skin → 1 */);
  test('resolveVisuals: sensitive parts hidden unless showGenitals; isolate cannot reveal them', /* test catalog with a sensitive part */);
  ```

  `scene.test.tsx`: use an injected catalog and two fake layers, `skin` and `skeleton`, with the skin part in front of a bone on one ray. Test `a tap through default-see-through skin reports the bone behind it`. Fire the click with the intersections `layerRaycast` produces per mesh. Also check that skin at `systemOpacity: { skin: 0.6 }` is reported instead.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Add both props to the README props table.
- [ ] **Step 4:** Run the package tests, `typecheck` and `pnpm test:e2e`. Expected: PASS.
- [ ] **Step 5:** Commit `feat: systemOpacity per layer (see-through skin by default) and showGenitals`.

---

### Task 8: Per-layer catalog modules, report v2 and budgets

**Files:**
- Modify: `tools/pipeline/src/build.ts`:
  - `build(args)` loops over `BUILT_LAYERS: LayerId[] = ['skeleton']` (later plans append to it);
  - a `--layer <id>` argument builds one;
  - `catalogPath(layer)` gives `packages/human-body/src/data/<layer>.ts`;
  - writes the generated `packages/human-body/src/data/index.ts`;
  - `GLB_BUDGET_BYTES` becomes a `Record<LayerId, number>` and fails the build when exceeded;
  - the catalog gzip size is measured and gated.
- Modify: `packages/human-body/src/core/catalog.ts`:
  - `createCatalog(data: CatalogData | readonly CatalogData[])` merges the layers and throws on a duplicate part or group ID across them;
  - the bundled catalog imports `layers` from `../data/index`.
- Tests: `tools/pipeline/test/build.test.ts`, `packages/human-body/test/catalog.test.ts`, `test/pack.test.ts` (data files are shipped).

**Interfaces:**
- Produces:

```ts
// build.ts
export const BUILT_LAYERS: LayerId[];
export const GLB_BUDGET_BYTES: Record<LayerId, number>; // values from Global Constraints
export const CATALOG_GZIP_BUDGET_BYTES = 350_000;
export function catalogPath(layer: LayerId): string;
export function formatDataIndex(layers: LayerId[]): string; // generated src/data/index.ts: imports each layer module; `export const layers: CatalogData[] = [...]`
export interface LayerReport { /* every field of today's BuildReport except placement */ }
export interface BuildReport {
  reportVersion: 2;
  placement: { offset: Vec3; floorMeshId: 'FJ2810' };
  layers: Partial<Record<LayerId, LayerReport>>;
  catalog: { modules: Record<string, { bytes: number; gzipBytes: number }>; totalGzipBytes: number; budgetGzipBytes: number };
}
// catalog.ts
export function createCatalog(data: CatalogData | readonly CatalogData[]): Catalog;
```

- [ ] **Step 1: Failing tests.**
  - `catalog.test.ts`:
    - `createCatalog([a, b])` finds parts from both layers;
    - `listParts({ system })` filters by layer;
    - a duplicate ID across layers throws `/duplicate id FMA/`.
  - `build.test.ts`:
    - `formatDataIndex(['skeleton'])` equals the expected module text (snapshot as an inline string);
    - a GLB over its layer budget makes `build` reject with `/over the 5000000-byte budget/` (inject a tiny budget through a `BuildArgs` test hook named `budgetOverride`);
    - the real build's `report.reportVersion === 2` and `report.catalog.totalGzipBytes > 0`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Run `pnpm pipeline:build`. Check:
  - `src/data/index.ts` is generated;
  - `report.json` is v2;
  - the catalog gzip size is recorded (expected about 15 KB).
- [ ] **Step 4:** Run both test suites, `typecheck` and `pnpm test:e2e`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pipeline): per-layer catalog modules, report v2, enforced size budgets`.

---

### Task 9: Rule-based layer generator (overrides, staleness, duplicates, assignment gate)

**Files:**
- Create: `tools/pipeline/src/layer-rules.ts`, `src/layer-curation.ts`, `src/mesh-hash.ts`, `src/generate.ts` (CLI).
- Modify: `tools/pipeline/src/build.ts`. Before building a generated layer, regenerate it in memory, fail if the committed CSVs are stale, and write the assignment section into the report.
- Modify: root `package.json`. Add `"pipeline:generate": "pnpm --filter pipeline exec tsx src/generate.ts"`.
- Create tests: `test/layer-rules.test.ts`, `test/layer-curation.test.ts`, `test/mesh-hash.test.ts`, with synthetic fixtures marked as synthetic, plus real OBJ header excerpts where a rule needs them.

**Interfaces:**
- Consumes: `readMeshHeaders`, `FmaIndex`, `GroupRow` (skeleton curation), `LayerId`.
- Produces:

```ts
// layer-rules.ts
export type GeneratedLayerId = Exclude<LayerId, 'skeleton'>;
export interface MeshInfo { fileId: string; conceptId: string; name: string }
export interface LayerPartRow { id: string; name: string; kind: BodyPart['kind']; side: 'left' | 'right' | 'midline'; region: string; groupId: string; maleMeshIds: string[]; sensitive: boolean }
export interface Exclusion { meshId: string; reason: string }
export interface Proposal { parts: LayerPartRow[]; groups: GroupRow[]; excluded: Exclusion[] }
/** Claims the meshes that belong to its layer (by FMA ancestry); meshes it does not mention are left for other layers. */
export interface LayerRules { layer: GeneratedLayerId; propose(meshes: MeshInfo[], fma: FmaIndex): Proposal }
export const LAYER_RULES: Partial<Record<GeneratedLayerId, LayerRules>>; // empty in this plan; Plans B/C add entries
// layer-curation.ts
export const LAYER_PART_COLUMNS = ['id', 'name', 'kind', 'side', 'region', 'group_id', 'male_mesh_ids', 'sensitive'] as const;
export const OVERRIDE_COLUMNS = ['target', 'field', 'value', 'reason'] as const; // field ∈ name|kind|side|region|group_id|sensitive|exclude
export interface Override { target: string; field: 'name' | 'kind' | 'side' | 'region' | 'group_id' | 'sensitive' | 'exclude'; value: string; reason: string }
export function applyOverrides(p: Proposal, overrides: Override[]): { proposal: Proposal; unused: Override[] };
export function formatLayerCsvs(layer: GeneratedLayerId, p: Proposal): { parts: string; groups: string; excluded: string }; // curation/<layer>-parts.csv, -groups.csv, -excluded.csv
export function checkFresh(layer: GeneratedLayerId, generated: ReturnType<typeof formatLayerCsvs>, dir: string): string[]; // stale-file messages
// mesh-hash.ts
export function geometryHash(objText: string): string; // sha256 of the v/vn/f lines only (header comments ignored)
export async function findDuplicateMeshes(objDir: string, meshIds: string[]): Promise<Map<string, string[]>>; // canonical (lowest FJ id) → duplicates; cached in .cache/mesh-hashes.json keyed by file size+mtime
// assignment (in layer-rules.ts)
export const ASSIGNMENT_GATE: 'report' | 'fail' = 'report'; // Plan C sets 'fail' once every layer exists
export function assignmentReport(allMeshIds: string[], claims: Record<LayerId, string[]>, excluded: Exclusion[]): { assigned: number; excluded: number; unassigned: string[]; doubleAssigned: { meshId: string; layers: LayerId[] }[] };
```

**Rules:**
- **Duplicates.** They are removed before `propose` sees the meshes. Each duplicate becomes an exclusion with the reason `duplicate of <canonical>`. The skeleton's FJ2772 must show up this way, as a duplicate of FJ3201.
- **Stale overrides.** An override whose target is in no proposal fails the build, so no stale override survives.
- **`doubleAssigned`** always fails the build.
- **`unassigned`** follows `ASSIGNMENT_GATE`. In this plan it is only reported: the count and the first 50 IDs go into `report.assignment`.
- **Override `exclude` rows** set `value` to the reason.

- [ ] **Step 1: Failing tests.**
  - `applyOverrides`: name, group and sensitive changes; `exclude` moves a mesh to `excluded`, and its part disappears if it had no other meshes; an override with an unknown target is returned in `unused`.
  - `formatLayerCsvs` and `checkFresh`:
    - the output is stable (the same input gives byte-identical CSV, rows sorted by id);
    - `checkFresh` reports a changed file as `curation/skin-parts.csv is out of date: run pnpm pipeline:generate skin`.
  - `geometryHash`: two OBJ texts that differ only in header comments hash equal; changing one vertex changes the hash.
  - `findDuplicateMeshes`: on the real cache, if present, `FJ3201 → ['FJ2772']` (gated like the other real-data tests).
  - `assignmentReport`: assigned, excluded and unassigned counts on a toy set; a mesh claimed by two layers lands in `doubleAssigned`.
  - A toy `LayerRules`, claiming meshes whose name contains "artery", run through the full in-memory generate, override and freshness path on fixture headers.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL.
- [ ] **Step 3:** Implement. `generate.ts`:
  - `pnpm pipeline:generate <layer>` writes the three CSVs for a layer that has rules;
  - with no rules it exits with the message `no rules for <layer> yet`.

  The build adds `report.assignment`; with only the skeleton built, `unassigned` is about 1,960 meshes.
- [ ] **Step 4:** Run `pnpm pipeline:build` and both test suites. Expected: PASS. The report shows FJ2772 as a duplicate exclusion.
- [ ] **Step 5:** Commit `feat(pipeline): rule-based layer generator with overrides, staleness check, duplicate meshes and assignment report`.

---

### Task 10: Demo controls for layers

**Files:**
- Modify: `apps/web-demo/src/App.tsx`, `apps/web-demo/src/style.css`, `apps/web-demo/e2e/interactions.spec.ts`.
- Modify: `apps/native-demo/App.tsx`.

**Interfaces:**
- Consumes: `SYSTEM_IDS`, `systemOpacity`, `showGenitals`.

**Web demo:**
- A checkbox per `SYSTEM_IDS` entry.
- An "All layers" checkbox that turns on the six layers with geometry (`getAvailableModels()` decides).
- Per checked system, an opacity slider (0–1, step 0.05) plus an "auto" toggle, which sends no value.
- A "Show genitals" checkbox.
- Errors for unavailable systems keep appearing under Errors.

**Native demo:** the same controls in its compact control area. The FPS HUD stays.

- [ ] **Step 1: Failing e2e tests.**
  - `turning on arteries reports it unavailable and the skeleton still taps`:
    1. Check `arteries`.
    2. Expect `errors` to contain `model-unavailable`.
    3. Expect the focused-femur tap still to report `FMA24474`.
  - `skeleton opacity 0.3 makes bones see-through but still tappable`:
    1. Set the skeleton slider to 0.3.
    2. A centre tap at `/?focus=FMA24474` still reports `FMA24474`. It is the only layer, so the see-through hit wins.
    3. A canvas screenshot differs from the opacity-1 screenshot.
- [ ] **Step 2:** Run `pnpm test:e2e`. Expected: FAIL.
- [ ] **Step 3:** Implement both demos. Run the native demo bundle check: `pnpm --filter native-demo exec expo export --platform ios --output-dir /tmp/hb-export` succeeds.
- [ ] **Step 4:** Run `pnpm test:e2e` and the package tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(demos): layer toggles, per-layer opacity, all-layers and show-genitals controls`.
