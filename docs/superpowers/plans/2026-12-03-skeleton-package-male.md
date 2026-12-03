# Human Body Package — Phase 1a: Package + Male Skeleton — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `@nirmitee/human-body`: one npm package with a `<HumanBody>` component for React and React Native that renders the adult male skeleton from BodyParts3D, fires tap events with full part data, and offers a data API that works without 3D.

**Architecture:** A Node/TypeScript pipeline (`tools/pipeline`) turns BodyParts3D OBJ files, a hand-checked curation CSV, FMA, Uberon, and NCIt into one quantized GLB plus a JSON catalog. The package (`packages/human-body`) has platform-free logic in `src/core`, one shared React Three Fiber scene in `src/scene`, and two thin entry files (`HumanBody.tsx` for web, `HumanBody.native.tsx` for React Native). Two demo apps consume the built package.

**Tech Stack:** pnpm 11 workspaces, Node 22, TypeScript, Vitest 5, three 0.187, @react-three/fiber 9.8, React 19.3, Expo SDK 58 (React Native 0.88, expo-gl 58), @gltf-transform/core + functions 4.5, meshoptimizer 1.3 (build time only), react-native-builder-bob 0.44, Vite 8, Playwright 1.65.

**Spec:** `docs/superpowers/specs/2026-12-03-skeleton-viewer-design.md`

**Scope:** This plan covers the package and the male skeleton. The female skeleton (spec §9.8) is a separate plan, written after this one lands and starting with its data spike. Nothing here blocks it: `sex="female"` reports `model-unavailable` until that plan adds the model.

## Global Constraints

- Code licence MIT; every data source must allow commercial use; attribution ships as `ATTRIBUTION.md` and the exported `attribution` string.
- Body-part and group IDs are FMA IDs (`/^FMA\d+$/`). The only allowed exception is a documented `variant:` ID (none in this plan).
- React 19 (< 19.4), React Native ≥ 0.79 (raised from 0.78 in the final review: `three/addons` needs Metro package exports, default from 0.79), Expo modules `expo-gl`, `expo-asset`, `expo-file-system` on native. Next.js supported as a client-only component.
- Hermes has no WebAssembly: the shipped GLB must not need Draco or meshopt decoders. Only `KHR_mesh_quantization`.
- Geometry: metres, Y-up, feet on y = 0, body facing +Z, the person's left at +X.
- Simplification: meshoptimizer, max 0.2% relative error per part; the limit is a pipeline parameter.
- Targets (goals, not gates): 60 fps on iPhone 12 / Pixel 6a class phones; tap-to-event under 100 ms. If missed: less detail, then `three-mesh-bvh`, then stop and ask the user. Never switch rendering engine without the user.
- The package ships no UI controls. The demos have controls.
- Never silently show the other sex; a missing model is reported with `onError` (`model-unavailable`).
- No BioDigital, Innerbody, Wikipedia, or Z-Anatomy content.

## Review Focus

1. **Props rebuilt every render** (new array/object identity, same contents) — expected: no model reload, no camera reset, no repeated `onError`. Pinned in Task 10 (`Scene: stable when props are recreated with equal contents`).
2. **Unknown or stale IDs** in `selectedIds`/`hiddenIds`/`isolateIds`/`partColors`/`focus()` — expected: ignored, reported once as `unknown-id`, everything else renders. Pinned in Task 9 and Task 10.
3. **Changing `sex` or `systems` while a model is loading** — expected: the latest props win; a stale load never renders or fires `onReady`. Pinned in Task 10 (`Scene: discards stale model loads`).
4. **Mount/unmount during load and React StrictMode double-mount** — expected: no errors, controls disposed, no listeners left on `gl.domElement`. Pinned in Task 10 (`Scene: StrictMode mount/unmount is clean`).
5. **Zero-size or resized container** (hidden tab, 0-height parent) — expected: no NaN camera, framing recovers on resize. Pinned in Task 10 (`cameraPoseFor guards zero and NaN aspect`).

---

## File Structure

```
package.json                     root: private, workspace scripts
pnpm-workspace.yaml              packages/*, tools/*, apps/*; nodeLinker: hoisted (Expo + Metro in a monorepo; pnpm 11 ignores it in .npmrc, so no .npmrc)
tsconfig.base.json
.gitignore                       node_modules, lib, dist, tools/pipeline/.cache, apps/web-demo/public/assets
tools/pipeline/
  package.json                   private; tsx, vitest, @gltf-transform/*, meshoptimizer, csv-parse, yauzl
  sources.json                   pinned URLs + sha256
  src/fetch.ts                   download, resume, verify, unzip into .cache
  src/obj.ts                     parse BodyParts3D OBJ + header
  src/coords.ts                  mm Z-up → m Y-up; global placement
  src/fma.ts                     stream fma.owl → .cache/fma-index.json
  src/curation.ts                load + validate curation CSVs
  src/propose-skeleton.ts        one-off: generate candidate CSVs from rules (kept for re-runs)
  src/text.ts                    Uberon/NCIt → descriptions + synonyms
  src/glb.ts                     build quantized GLB
  src/build.ts                   main: assemble data JSON, GLB, report
  curation/skeleton-parts.csv
  curation/skeleton-groups.csv
  test/*.test.ts, test/fixtures/*
packages/human-body/
  package.json, bob config, tsconfig.json, ATTRIBUTION.md, README.md
  src/data/skeleton.ts           generated catalog, a typed TS module (was skeleton.json; final-review ruling: Node-loadable, no ./data/* export)
  assets/male/skeleton.glb       generated model
  src/index.ts                   public exports
  src/version.ts                 VERSION constant
  src/core/types.ts              public types
  src/core/catalog.ts            createCatalog + default catalog functions
  src/core/search.ts             search ranking
  src/core/groups.ts             Groups constants
  src/core/validate.ts           prop validation → issues
  src/core/visuals.ts            ids + props → per-part visual state
  src/core/attribution.ts
  src/scene/assets.ts            model URL resolution
  src/scene/picking.ts           choose tapped part; press info
  src/scene/camera-math.ts       view directions, fit distance, poses
  src/scene/useModelScene.ts     load GLB (GLTFLoader via useLoader)
  src/scene/BodyModel.tsx        materials + per-part state + events
  src/scene/CameraRig.tsx        OrbitControls + views + focus + limits
  src/scene/Scene.tsx            composes everything; imperative handle; issue reporting
  src/HumanBody.tsx              web wrapper (div + Canvas)
  src/HumanBody.native.tsx       native wrapper (View + Canvas)
  test/*.test.ts(x)
apps/web-demo/                   Vite + React; Playwright tests in apps/web-demo/e2e
apps/native-demo/                Expo SDK 58
```

---

### Task 1: Workspace scaffold and pinned source downloads

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `.npmrc`, `tsconfig.base.json`, `.gitignore`
- Create: `tools/pipeline/package.json`, `tools/pipeline/sources.json`, `tools/pipeline/src/fetch.ts`
- Test: `tools/pipeline/test/fetch.test.ts`

**Interfaces:**
- Produces: `verifySha256(path: string, expected: string): Promise<boolean>`; `fetchSource(id: SourceId): Promise<string>` (returns the cached path; for zips, the extracted directory); CLI `pnpm pipeline:fetch`.
- `SourceId = 'bp3d-isa-obj' | 'fma-owl' | 'uberon-basic' | 'ncit-obo'`

- [ ] **Step 1:** `git init`; create root files. Root scripts: `pipeline:fetch` → `pnpm --filter pipeline exec tsx src/fetch.ts`, `pipeline:build` → `pnpm --filter pipeline exec tsx src/build.ts`, `test` → `pnpm -r test`.
- [ ] **Step 2:** Write `sources.json` with exactly these entries (cache dir `tools/pipeline/.cache/`):

| id | url | sha256 | unzip |
|---|---|---|---|
| bp3d-isa-obj | https://dbarchive.biosciencedbc.jp/data/bodyparts3d/LATEST/isa_BP3D_4.0_obj_99.zip | ac7d9ab0b3d75b4c75445f0f39e3782f309bbb321d2191f449773107ae504793 | yes |
| fma-owl | http://sig.biostr.washington.edu/share/downloads/fma/release/latest/fma.owl | beb3dc47979ad5434ef70fd02af4307f147f2023f7d8c2c57103b995191194c3 | no |
| uberon-basic | https://github.com/obophenotype/uberon/releases/download/v2026-11-05/uberon-basic.json | 48619cf803af48db7855e93f4ed2da6c7a7af147c3325fcefcd5b4af3eb425c1 | no |
| ncit-obo | https://github.com/ncit-obo-org/ncit-obo-edition/releases/download/v2026-03-19/ncit.obo | *(first download prints it; commit it)* | no |

- [ ] **Step 3: Write failing tests** in `test/fetch.test.ts`:

```ts
test('verifySha256 accepts matching file', async () => {
  const p = await writeTmp('hello');
  expect(await verifySha256(p, '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')).toBe(true);
});
test('verifySha256 rejects mismatching file', async () => {
  const p = await writeTmp('hello!');
  expect(await verifySha256(p, '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824')).toBe(false);
});
```

- [ ] **Step 4:** Run `pnpm --filter pipeline test` → FAIL (`verifySha256` not defined).
- [ ] **Step 5:** Implement `fetch.ts`. Resume partial downloads (HTTP Range; the FMA server is slow and drops connections), verify sha256, refuse to continue on mismatch with a message naming the source (BodyParts3D `LATEST` can change upstream), unzip with `yauzl`, skip work already cached and verified.
- [ ] **Step 6:** Run tests → PASS. Run `pnpm pipeline:fetch` → all four sources cached; record the NCIt sha256 in `sources.json`; `.cache/bp3d-isa-obj/isa_BP3D_4.0_obj_99/` holds 2,234 `.obj` files.
- [ ] **Step 7:** Commit `chore: workspace scaffold and pinned data sources`.

---

### Task 2: OBJ reader and coordinate conversion

**Files:**
- Create: `tools/pipeline/src/obj.ts`, `tools/pipeline/src/coords.ts`
- Test: `tools/pipeline/test/obj.test.ts`, `tools/pipeline/test/coords.test.ts`, fixture `test/fixtures/tiny.obj`

**Interfaces:**
- Produces:
  - `interface ObjMesh { fileId: string; conceptId: string; name: string; positions: Float32Array; normals: Float32Array; indices: Uint32Array }`
  - `parseObj(text: string): ObjMesh` — reads header lines `# File ID :`, `# Concept ID :`, `# English name :`; `v`, `vn`; faces `f a//a b//b c//c` (vertex and normal indices are equal in this data; polygons fan-triangulated).
  - `readHeader(text: string): { fileId: string; conceptId: string; name: string }` (stops at first non-`#` line).
  - `toYUpMeters(p: Float32Array): Float32Array` — per vertex `(x, y, z) mm → (x/1000, z/1000, -y/1000)`; same mapping for normals via `toYUpNormals` (no scaling).
  - `placement(boxes: Box3[]): { offset: [number, number, number] }` — offset so the union box has centre x = 0, centre z = 0, min y = 0.

- [ ] **Step 1: Write failing tests:**

```ts
test('parseObj reads header and triangulates', () => {
  const m = parseObj(read('tiny.obj')); // header FJ9999 / FMA24474 / Right femur; 4 v, 4 vn, one quad
  expect(m).toMatchObject({ fileId: 'FJ9999', conceptId: 'FMA24474', name: 'Right femur' });
  expect(Array.from(m.indices)).toEqual([0, 1, 2, 0, 2, 3]);
  expect(m.positions.length).toBe(12);
});
test('toYUpMeters maps BodyParts3D axes', () => {
  // BodyParts3D: +X = person's left, -Y = anterior, +Z = superior (mm)
  expect(Array.from(toYUpMeters(new Float32Array([1000, -2000, 3000])))).toEqual([1, 3, 2]);
});
test('placement centres x/z and puts feet on the floor', () => {
  expect(placement([box([-0.15, -0.07, -0.18], [0.15, 1.64, 0.1])]).offset).toEqual([0, 0.07, 0.04]);
});
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(pipeline): OBJ reader and coordinate conversion`.

---

### Task 3: FMA index

**Files:**
- Create: `tools/pipeline/src/fma.ts`
- Test: `tools/pipeline/test/fma.test.ts`, fixture `test/fixtures/mini-fma.owl`

**Interfaces:**
- Produces: `buildFmaIndex(owlPath: string): Promise<FmaIndex>`; `loadFmaIndex(): Promise<FmaIndex>` (reads `.cache/fma-index.json`, building it if missing); `type FmaIndex = Record<string, { label: string; isA: string[] }>`.

- [ ] **Step 1: Write failing test** with a fixture holding two classes:

```ts
test('indexes label and direct is_a parents only', async () => {
  const idx = await buildFmaIndex(fixture('mini-fma.owl'));
  expect(idx.FMA24474).toEqual({ label: 'Right femur', isA: ['FMA9611'] });
  // subClassOf inside owl:Restriction (e.g. constitutional_part_of) is NOT an is_a parent
});
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement as a line stream (the file is 208 MB). A class starts at `<owl:Class rdf:about=".../fma/fma<N>">`; take the first `<rdfs:label>`; `is_a` = self-closing `<rdfs:subClassOf rdf:resource=".../fma/fma<N>"/>` lines only. **Step 4:** Run → PASS; on the real file the index has ≥ 104,000 labelled classes.
- [ ] **Step 5:** Commit `feat(pipeline): FMA label and is_a index`.

---

### Task 4: Skeleton curation files and validator

**Files:**
- Create: `tools/pipeline/src/curation.ts`, `tools/pipeline/src/propose-skeleton.ts`
- Create: `tools/pipeline/curation/skeleton-parts.csv`, `tools/pipeline/curation/skeleton-groups.csv`
- Test: `tools/pipeline/test/curation.test.ts`, fixtures `test/fixtures/curation-*.csv`

**Interfaces:**
- Consumes: `readHeader` (Task 2), `loadFmaIndex` (Task 3).
- Produces:
  - `interface PartRow { id: string; name: string; kind: 'bone'|'cartilage'|'disc'|'tooth'; side: 'left'|'right'|'midline'; region: Region; groupId: string; standardBoneId: string | null; maleMeshIds: string[]; idOverrideReason: string | null }`
  - `interface GroupRow { id: string; name: string; parentId: string | null }`
  - `type Region = 'Skull'|'Ear'|'Neck'|'Vertebral column'|'Thoracic cage'|'Pectoral girdle'|'Upper limb'|'Pelvic girdle'|'Lower limb'|'Teeth'`
  - `loadCuration(dir: string): { parts: PartRow[]; groups: GroupRow[] }`
  - `validateCuration(c, ctx: { meshHeaders: Map<string, {conceptId: string}>; fma: FmaIndex }): CurationReport` where `CurationReport = { errors: string[]; warnings: string[]; counts: Record<string, number> }`.

CSV columns — parts: `id,name,kind,side,region,group_id,standard_bone_id,male_mesh_ids,id_override_reason` (`male_mesh_ids` space-separated). Groups: `id,name,parent_id`.

**Group tree** (all IDs verified in fma.owl; display name in brackets where it differs from the FMA label):

```
FMA23881 Skeletal system [Skeleton]                         root
├─ FMA71221 Axial skeleton          (hyoid FMA52749 sits here directly)
│  ├─ FMA46565 Skull
│  │  ├─ FMA53672 Neurocranium     frontal, parietal ×2, occipital, temporal ×2, sphenoid, ethmoid
│  │  └─ FMA53673 Viscerocranium   nasal ×2, maxilla ×2, lacrimal ×2, zygomatic ×2, palatine ×2,
│  │                               inferior nasal concha ×2, vomer, mandible
│  ├─ FMA71330 Set of auditory ossicles
│  │  ├─ FMA270181 …of right ear   malleus FMA74052, incus FMA74050, stapes FMA74048 (no mesh)
│  │  └─ FMA270185 …of left ear    malleus FMA74053, incus FMA74051, stapes FMA74049 (no mesh)
│  ├─ FMA13478 Vertebral column    sacrum FMA16202, coccyx FMA20229 (no mesh) directly
│  │  ├─ FMA24138 Cervical vertebral column   atlas, axis, C3–C7, discs of axis and C3–C7
│  │  ├─ FMA9140  Thoracic vertebral column   T1–T12, discs of T1–T12
│  │  └─ FMA16203 Lumbar vertebral column     L1–L5, discs of L1–L5
│  └─ FMA7480 Rib cage
│     ├─ FMA7485 Sternum            manubrium, body of sternum FMA7487, xiphoid process FMA7488
│     ├─ FMA264792 Set of right ribs           FMA264793 Set of left ribs
│     └─ FMA85214 Set of right costal cartilages   FMA85215 Set of left costal cartilages
├─ FMA71222 Appendicular skeleton
│  ├─ FMA24160 Skeleton of right upper limb   (left: FMA24161)
│  │  ├─ FMA24163 Skeleton of right pectoral girdle (FMA24164)   clavicle, scapula
│  │  └─ FMA24165 Skeleton of right free upper limb (FMA24166)   humerus directly
│  │     ├─ FMA71200 Skeleton of right forearm (FMA71201)         radius, ulna
│  │     └─ FMA24167 Skeleton of right hand (FMA24168)
│  │        ├─ FMA71894 Set of carpal bones of right hand (FMA71895)
│  │        ├─ FMA71896 Set of metacarpal bones of right hand (FMA71897)
│  │        └─ FMA71898 Set of phalanges of right hand (FMA71899)
│  └─ FMA24169 Skeleton of right lower limb   (left: FMA24170)   hip bone directly
│     └─ FMA24174 Skeleton of right free lower limb (FMA24175)   femur, patella directly
│        ├─ FMA281876 Skeleton of right leg (FMA281878)           tibia, fibula
│        └─ FMA24224 Skeleton of right foot (FMA24225)            sesamoid bones of foot directly
│           ├─ FMA78508 Set of right tarsal bones (FMA78509)
│           ├─ FMA78510 Set of right metatarsal bones (FMA78511)
│           └─ FMA231317 Set of phalanges of right foot (FMA231319)
└─ FMA75152 Secondary dentition [Teeth]
   ├─ FMA269582 Maxillary dentition [Upper teeth]
   └─ FMA269584 Mandibular dentition [Lower teeth]
```

Region per part: Neurocranium/Viscerocranium → `Skull`; ossicles → `Ear`; hyoid → `Neck`; vertebral column subtree → `Vertebral column`; rib cage subtree → `Thoracic cage`; pectoral girdle → `Pectoral girdle`; free upper limb subtree → `Upper limb`; hip bone → `Pelvic girdle`; free lower limb subtree → `Lower limb`; dentition → `Teeth`.

`standard_bone_id`: own ID for every bone in the standard 206; `FMA7485` (sternum) for manubrium, body of sternum, and xiphoid process; empty for sesamoids, cartilage, discs, teeth.

Data facts the generator must respect (verified):
- Mesh header Concept ID equals the row ID for every mesh, except **one override**: mesh `FJ3211` has the generic concept `FMA10446` ("Intervertebral disk") and is the T12–L1 disc by position (z 1061–1079 mm, between the T11 and L1 discs). Row: `FMA13509, Intervertebral disk of twelfth thoracic vertebra`, `id_override_reason` filled in.
- Hyoid `FMA52749` has 2 source meshes, but `FJ2772` is a byte-identical duplicate of `FJ3201` and is excluded (ruling in Task 4 review); each sesamoid concept (`FMA45097` right, `FMA45098` left) has 2 meshes.
- Name-based matching picks up muscles and vessels ("Ulnar head of …", "Set of dorsal metacarpal arteries", "Left levator scapulae"); exclude them.

- [ ] **Step 1: Write failing validator tests** (one fixture per rule):

```ts
test('passes a minimal valid curation', () => expect(validate('valid').errors).toEqual([]));
test('rejects duplicate IDs across parts and groups', () => expect(validate('dup-id').errors[0]).toMatch(/duplicate id FMA24474/));
test('rejects non-FMA IDs', () => expect(validate('bad-id').errors[0]).toMatch(/not an FMA id: femur/));
test('rejects unknown group and cycles', () => {
  expect(validate('unknown-group').errors[0]).toMatch(/unknown group FMA1/);
  expect(validate('cycle').errors[0]).toMatch(/cycle/);
});
test('rejects a mesh used twice or missing from the source', () => {
  expect(validate('mesh-twice').errors[0]).toMatch(/mesh FJ3365 used by FMA24474 and FMA24475/);
  expect(validate('mesh-missing').errors[0]).toMatch(/mesh FJ0000 not in source/);
});
test('rejects concept mismatch unless an override reason is given', () => {
  expect(validate('concept-mismatch').errors[0]).toMatch(/FJ3211 is FMA10446, row says FMA13509/);
  expect(validate('concept-override').errors).toEqual([]);
});
test('rejects IDs missing from FMA', () => expect(validate('not-in-fma').errors[0]).toMatch(/FMA999999 not in FMA/));
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement `loadCuration` + `validateCuration`. **Step 4:** Run → PASS.
- [ ] **Step 5:** Implement `propose-skeleton.ts`: reads all mesh headers, applies the group tree and region rules above by name (side from "Left/Right…" or "…of left/right…"), adds the 7 no-mesh bone rows (coccyx, 6 ossicles) and the T12 disc override, writes both CSVs sorted by group then name. Run it once.
- [ ] **Step 6: Human review.** Read both CSVs top to bottom against the group tree; fix by hand. Then add the real-data check to `curation.test.ts`, skipped when `.cache` is absent:

```ts
test.skipIf(!hasCache)('real curation matches the verified counts', async () => {
  const r = await validateReal();
  expect(r.errors).toEqual([]);
  expect(r.counts).toMatchObject({
    partRows: 275, groups: 52, maleMeshes: 270, standardBones: 206,
    standardBonesWithMaleMesh: 199, bonesRows: 210, cartilageRows: 14, discRows: 23, toothRows: 28,
    idOverrides: 1,
  });
});
```

- [ ] **Step 7:** Run → PASS. Commit `feat(pipeline): curated skeleton parts and groups with validator`.

---

### Task 5: Descriptions and synonyms

**Files:**
- Create: `tools/pipeline/src/text.ts`
- Test: `tools/pipeline/test/text.test.ts`, fixtures `test/fixtures/mini-uberon.json`, `test/fixtures/mini-ncit.obo`

**Interfaces:**
- Consumes: `FmaIndex` (Task 3).
- Produces: `resolveText(fmaId: string, ctx: TextSources): { description?: string; synonyms: string[]; sources: ('uberon'|'ncit')[] }` and `loadTextSources(): Promise<TextSources>`.

Resolution order (Claude's call). Measured: every one of the 276 skeleton concepts reaches an Uberon node, and 248 of those nodes have a definition. Uberon definitions are written for comparative anatomists (femur: "Endochondral longbone connecting the pelvic girdle with posterior zeugopodium skeleton.[VSAO, modified]"), so NCIt's plainer wording is preferred:
1. Find the Uberon node whose `xrefs` contain `FMA:<n>` for the part's own FMA ID; if none, walk FMA `isA` parents breadth-first up to 3 hops (sided bones like "Right femur" are not in Uberon; their parent "Femur" is).
2. Description = the NCIt definition of that node's `NCIT:` xref (e.g. femur → `NCIT:C12717`, trapezium → `NCIT:C12857`); if there is none, the Uberon `definition.val` with trailing source tags like `[VSAO, modified]` removed.
3. Synonyms = the node's `hasExactSynonym` values plus its label when the label differs from the part name (case-insensitive).
4. Otherwise no description. The build report lists these.

Wikidata (named in spec §9.2) is not needed: the FMA `isA` walk already reaches Uberon. Record this in the report.

- [ ] **Step 1: Write failing tests:**

```ts
test('sided bone reaches Uberon through FMA is_a and prefers NCIt wording', () =>
  expect(resolveText('FMA24474', ctx)).toMatchObject({ sources: ['uberon', 'ncit'], synonyms: expect.arrayContaining(['thigh bone']) }));
test('Uberon node without a definition still gets NCIt text', () =>   // trapezium → "distal carpal bone 1"
  expect(resolveText('FMA24443', ctx).description).toBeTruthy());
test('Uberon fallback strips source tags', () => {                    // fixture node with no NCIT xref
  const d = resolveText('FMA7486', ctx).description!;
  expect(d).not.toMatch(/\[/); expect(d.length).toBeGreaterThan(10);
});
test('no match gives no description', () => expect(resolveText('FMA1', ctx).description).toBeUndefined());
```

(Fixture text is copied from the real files, so the regex values match.)
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; parse only `[Term]` `id:` and `def:` lines from `ncit.obo`. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(pipeline): descriptions and synonyms from Uberon and NCIt`.

---

### Task 6: GLB writer and the build command

**Files:**
- Create: `tools/pipeline/src/glb.ts`, `tools/pipeline/src/build.ts`
- Create: `packages/human-body/src/core/types.ts` (types only; the pipeline imports them so the generated JSON is type-checked)
- Create (generated, committed): `packages/human-body/data/skeleton.json`, `packages/human-body/assets/male/skeleton.glb`, `tools/pipeline/out/report.json`
- Test: `tools/pipeline/test/glb.test.ts`, `tools/pipeline/test/build.test.ts`

**Interfaces:**
- Consumes: Tasks 2–5.
- Produces:
  - `buildGlb(parts: { id: string; meshes: ObjMesh[] }[], opts: { ratio: number; error: number; offset: [number, number, number] }): Promise<Uint8Array>`
  - CLI `pnpm pipeline:build [--error 0.002] [--ratio 0.22] [--out-suffix ""]`
  - `types.ts`: `Sex`, `SystemId`, `View = 'front'|'back'|'left'|'right'|'top'`, `BodyPart`, `BodyGroup`, `PartModel` exactly as in spec §9.3, plus `ModelInfo = { sex: Sex; system: SystemId; file: string; ages: [number, number]; representsAge: number }` and `CatalogData = { version: 1; parts: BodyPart[]; groups: BodyGroup[]; models: ModelInfo[] }`.
  - `data/skeleton.json` of type `CatalogData`.

GLB rules: one node per part, `node.name = mesh.name = FMA ID`; the meshes of one part merged into one primitive; `weld` → meshoptimizer simplify (`ratio` 0.22, `error` 0.002) → `quantize` with position 16 bits and normal 8 bits (adds `KHR_mesh_quantization`); Uint16 indices whenever a primitive has < 65,536 vertices; no textures, no materials beyond one default; no Draco/meshopt extensions.

- [ ] **Step 1: Write failing tests:**

```ts
test('buildGlb names nodes by FMA id and merges a part’s meshes', async () => {
  const doc = await readGlb(await buildGlb([{ id: 'FMA52749', meshes: [tri(), tri()] }], opts));
  expect(doc.nodes.map(n => n.name)).toEqual(['FMA52749']);
  expect(doc.meshes[0].primitives).toHaveLength(1);
});
test('buildGlb uses only KHR_mesh_quantization and uint16 indices', async () => {
  const json = await readGlbJson(await buildGlb([{ id: 'FMA24474', meshes: [tri()] }], opts));
  expect(json.extensionsUsed).toEqual(['KHR_mesh_quantization']);
  expect(json.accessors[json.meshes[0].primitives[0].indices].componentType).toBe(5123);
});
test.skipIf(!hasCache)('real build: report and budgets', async () => {
  const r = await readReport();
  expect(r.parts).toBe(275); expect(r.partsWithMaleModel).toBe(268);
  expect(r.heightM).toBeGreaterThan(1.5); expect(r.heightM).toBeLessThan(1.9);
  expect(r.glbBytes).toBeLessThan(5_000_000);
  expect(r.missingMale.sort()).toEqual(['FMA20229','FMA74048','FMA74049','FMA74050','FMA74051','FMA74052','FMA74053']);
});
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement `glb.ts` with `@gltf-transform/core` + `functions` (`weld`, `simplify` with `MeshoptSimplifier`, `quantize`). Implement `build.ts`: validate curation (stop on errors), read meshes, convert coords, compute `placement` over all parts, build the GLB, assemble `CatalogData` (parts with `models.male = { dataset: 'BodyParts3D 4.0', method: 'source-mesh', licence: 'CC BY 4.0', sourceIds }`; text from Task 5; groups with `childIds` and `path`; `models: [{ sex: 'male', system: 'skeleton', file: 'male/skeleton.glb', ages: [1, 100], representsAge: 30 }]`), write the report (`parts`, `partsWithMaleModel`, `triangles`, `glbBytes`, `heightM`, `missingMale`, `withoutDescription`, `simplification`). **Step 4:** Run build and tests → PASS.
- [ ] **Step 5:** Commit `feat(pipeline): quantized skeleton GLB and catalog JSON`.

---

### Task 7: Native spike on a real phone (gate)

Throwaway check of the main technical risk before building the package. Code here is replaced in Task 12.

**Files:**
- Create: `apps/native-demo/` (Expo SDK 58: `npx create-expo-app@latest --template blank-typescript`, then `expo install expo-gl expo-asset expo-file-system three @react-three/fiber`), `apps/native-demo/metro.config.js` (adds `glb` to `assetExts`)

- [ ] **Step 1:** In `App.tsx`: `<Canvas>` from `@react-three/fiber/native`; load `packages/human-body/assets/male/skeleton.glb` via `Asset.fromModule(require(...))` → `localUri` → `useLoader(GLTFLoader, uri)`; three's `OrbitControls` attached to `gl.domElement` (R3F native supplies a pseudo-element with `addEventListener`); `onClick` on the model shows `Alert.alert(e.object.name)` when `e.delta <= 6`; an on-screen FPS counter.
- [ ] **Step 2:** Run `pnpm --filter native-demo start`. **Ask the user** to open the QR code in Expo Go on one iPhone and one Android phone and report: skeleton visible; rotate, pinch and pan work; tapping a femur shows `FMA24474` or `FMA24475`; FPS while rotating.
- [ ] **Step 3: Gate.** All work at ≥ 45 fps → continue. Below that → rebuild with `--error 0.005` and retest; still slow or taps unreliable → add `three-mesh-bvh` and retest; still failing → **stop and bring the results to the user** (spec §9.7).
- [ ] **Step 4:** Commit `spike: R3F native renders skeleton on device` with the measured numbers in the message.

---

### Task 8: Core types, catalog, and search

**Files:**
- Create: `packages/human-body/package.json`, `tsconfig.json`, `src/core/catalog.ts`, `src/core/search.ts`, `src/core/groups.ts`, `src/core/attribution.ts`, `src/version.ts`, `src/index.ts`
- Test: `packages/human-body/test/catalog.test.ts`, `test/search.test.ts`, `test/groups.test.ts`, `test/version.test.ts`

**Interfaces:**
- Consumes: `types.ts` and `data/skeleton.json` (Task 6).
- Produces (`catalog.ts`): `createCatalog(data: CatalogData): Catalog` with `getPart(id)`, `listParts(filter?: { sex?: Sex; system?: SystemId; kind?: BodyPart['kind']; region?: string; side?: BodyPart['side'] })`, `searchParts(query: string, limit = 20)`, `getChildren(id): (BodyPart|BodyGroup)[]`, `getAncestors(id): BodyGroup[]` (root first), `getAvailableModels(): ModelInfo[]`, `expandIds(ids: string[]): { partIds: string[]; unknownIds: string[] }` (groups → all descendant parts). Module-level functions of the same names are bound to the catalog built from `data/skeleton.json`.
- Produces: `Groups` (`groups.ts`) — `{ skeleton: 'FMA23881', axialSkeleton: 'FMA71221', appendicularSkeleton: 'FMA71222', skull: 'FMA46565', vertebralColumn: 'FMA13478', ribCage: 'FMA7480', sternum: 'FMA7485', teeth: 'FMA75152', rightUpperLimb: 'FMA24160', leftUpperLimb: 'FMA24161', rightLowerLimb: 'FMA24169', leftLowerLimb: 'FMA24170', rightHand: 'FMA24167', leftHand: 'FMA24168', rightFoot: 'FMA24224', leftFoot: 'FMA24225' } as const`; `attribution: string`; `VERSION: string`.

Search rules: lower-case, strip diacritics, split on non-letters/digits; empty query → `[]`; a part matches when every query token is a prefix of a word in its name or in one synonym; rank: exact name 0, name starts with whole query 1, all tokens in name 2, via synonym 3; ties by shorter name, then alphabetical. Parts only.

- [ ] **Step 1: Write failing tests** (against the real `data/skeleton.json`):

```ts
test('getPart returns the right femur', () => expect(getPart('FMA24474')).toMatchObject({ name: 'Right femur', side: 'right', region: 'Lower limb', kind: 'bone' }));
test('getAncestors runs root first', () => expect(getAncestors('FMA24474').map(g => g.id)).toEqual(['FMA23881','FMA71222','FMA24169','FMA24174']));
test('expandIds turns a group into its parts and reports unknown ids', () => {
  const r = expandIds(['FMA7485', 'nope']);
  expect(r.partIds.sort()).toEqual(['FMA7486','FMA7487','FMA7488']); expect(r.unknownIds).toEqual(['nope']);
});
test('listParts filters by sex model', () => {
  expect(listParts({ sex: 'male' })).toHaveLength(268);
  expect(listParts({ sex: 'female' })).toHaveLength(0);
});
test('coccyx is listed without a male model', () => expect(getPart('FMA20229')).toMatchObject({ models: {} }));
test('search ranks exact and prefix matches', () => {
  expect(searchParts('right femur')[0].id).toBe('FMA24474');
  expect(searchParts('fem').map(p => p.id)).toEqual(expect.arrayContaining(['FMA24474','FMA24475']));
  expect(searchParts('  ')).toEqual([]);
});
test('every Groups constant is a group in the catalog', () =>
  Object.values(Groups).forEach(id => expect(getPart(id)).toHaveProperty('childIds')));
test('VERSION matches package.json', () => expect(VERSION).toBe(pkg.version));
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. `attribution` text: "Anatomy: BodyParts3D, © The Database Center for Life Science, CC BY 4.0. Definitions: Uberon (CC BY 3.0) and NCI Thesaurus OBO Edition (CC BY 4.0)." **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(core): catalog, search, groups`.

---

### Task 9: Prop validation and visual state

**Files:**
- Create: `packages/human-body/src/core/validate.ts`, `src/core/visuals.ts`
- Test: `test/validate.test.ts`, `test/visuals.test.ts`

**Interfaces:**
- Consumes: `Catalog` (Task 8).
- Produces:
  - `type IssueCode = 'unknown-sex'|'age-out-of-range'|'unknown-system'|'model-unavailable'|'unknown-id'|'model-load-failed'`
  - `class HumanBodyError extends Error { code: IssueCode; details: Record<string, unknown> }`
  - `validateProps(p: { sex: unknown; age?: unknown; systems?: unknown }, catalog: Catalog): { issues: HumanBodyError[]; toLoad: ModelInfo[] }` — defaults `age = 30`, `systems = ['skeleton']`. Age: any finite number in [1, 100] is fine; otherwise `age-out-of-range` and the adult model still renders. Unknown sex → `unknown-sex`, nothing loads. Unknown system name → `unknown-system`. Known system with no model for that sex → `model-unavailable` with `{ sex, system }`.
  - `interface ViewInputs { selectedIds?: string[]; highlightedIds?: string[]; hiddenIds?: string[]; isolateIds?: string[]; partColors?: Record<string, string>; xray?: boolean }`
  - `interface PartVisual { visible: boolean; emphasis: 'selected'|'highlighted'|'none'; color: string | null; translucent: boolean }`
  - `resolveVisuals(catalog: Catalog, partIds: string[], v: ViewInputs): { visuals: Map<string, PartVisual>; unknownIds: string[] }`

Rules: `visible = (isolate empty || part in expanded isolate) && part not in expanded hidden`; `emphasis` = selected over highlighted; `color` = `partColors[partId]` else the deepest ancestor group with a colour, else `null`; `translucent = xray && emphasis === 'none'`; `unknownIds` = unknown IDs from all inputs, deduplicated.

- [ ] **Step 1: Write failing tests:**

```ts
test('female has no model yet', () => expect(validateProps({ sex: 'female' }, catalog).issues.map(i => i.code)).toEqual(['model-unavailable']));
test('age outside 1–100 still loads the adult', () => {
  const r = validateProps({ sex: 'male', age: 140 }, catalog);
  expect(r.issues[0].code).toBe('age-out-of-range'); expect(r.toLoad).toHaveLength(1);
});
test('muscles are unavailable, skeleton still loads', () => {
  const r = validateProps({ sex: 'male', systems: ['skeleton', 'muscles'] }, catalog);
  expect(r.issues.map(i => i.code)).toEqual(['model-unavailable']); expect(r.toLoad).toHaveLength(1);
});
test('hidden beats isolate', () => expect(vis({ isolateIds: ['FMA7485'], hiddenIds: ['FMA7486'] }).get('FMA7486')!.visible).toBe(false));
test('selecting a group selects its parts', () => expect(vis({ selectedIds: ['FMA7485'] }).get('FMA7488')!.emphasis).toBe('selected'));
test('part colour beats group colour', () =>
  expect(vis({ partColors: { FMA7485: '#00f', FMA7487: '#f00' } }).get('FMA7487')!.color).toBe('#f00'));
test('xray makes only un-emphasised parts translucent', () => {
  const m = vis({ xray: true, selectedIds: ['FMA24474'] });
  expect(m.get('FMA24474')!.translucent).toBe(false); expect(m.get('FMA24475')!.translucent).toBe(true);
});
test('unknown ids are reported once', () => expect(resolveVisuals(catalog, ids, { selectedIds: ['x'], hiddenIds: ['x'] }).unknownIds).toEqual(['x']));
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(core): prop validation and per-part visual state`.

---

### Task 10: Shared scene and web entry

**Files:**
- Create: `src/scene/assets.ts`, `src/scene/picking.ts`, `src/scene/camera-math.ts`, `src/scene/useModelScene.ts`, `src/scene/BodyModel.tsx`, `src/scene/CameraRig.tsx`, `src/scene/Scene.tsx`, `src/HumanBody.tsx`
- Modify: `src/index.ts` (export `HumanBody`, `HumanBodyProps`, `HumanBodyHandle`)
- Test: `test/assets.test.ts`, `test/picking.test.ts`, `test/camera-math.test.ts`, `test/scene.test.tsx` (uses `@react-three/test-renderer`; `useModelScene` mocked to return a `THREE.Group` of named boxes)

**Interfaces:**
- Consumes: Tasks 8–9.
- Produces:
  - `DEFAULT_ASSET_BASE = \`https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${VERSION}/assets\``; `modelUrl(m: ModelInfo, o: { assetBaseUrl?: string; modelUrls?: Partial<Record<\`${Sex}/${SystemId}\`, string>> }): string` → `modelUrls['male/skeleton'] ?? \`${base}/${m.file}\`` (trailing slash on base tolerated).
  - `TAP_MOVE_TOLERANCE_PX = 6`; `pickPart(hits: { partId: string; distance: number }[], visuals: Map<string, PartVisual>): string | null` → nearest visible opaque part, else nearest visible translucent part, else null; `toPressInfo(e, size, sex, system): PartPressInfo` where `PartPressInfo = { point: [number, number, number]; screen: { x: number; y: number }; sex: Sex; system: SystemId }` and `screen = { x: (pointer.x + 1) / 2 * width, y: (1 - pointer.y) / 2 * height }`.
  - `VIEW_DIRECTIONS: Record<View, [number, number, number]>` = front `[0,0,1]`, back `[0,0,-1]`, left `[1,0,0]`, right `[-1,0,0]`, top `[0,1,0]` (top uses camera up `[0,0,-1]`); `fitDistance(radius, fovDeg, aspect, margin = 1.15)` = `margin * radius / sin(min(vFov, hFov) / 2)` with `hFov = 2 * atan(tan(vFov / 2) * aspect)`; a non-finite or ≤ 0 aspect is treated as 1; `cameraPoseFor(box, view, fovDeg, aspect): { position, target, up }`.
  - `HumanBodyProps` exactly as spec §9.5, plus `modelUrls?`. `HumanBodyHandle = { focus(id: string): void; setView(view: View): void; resetCamera(): void }`.

Scene behaviour pinned here:
- One `MeshStandardMaterial` per part. Base colours: bone `#e8dcc4`, cartilage `#b9d3e6`, disc `#9fc5e8`, tooth `#f5f1e6`. Selected tint `#3b82f6`, highlighted tint `#f59e0b`; `color` from visuals wins over the base colour; selection and highlight tint it at 50%. Translucent = opacity 0.15, `depthWrite: false`. (Colours are a builder call per spec §10; change freely.)
- A tap is an R3F `onClick` with `e.delta <= TAP_MOVE_TOLERANCE_PX`; the handler uses `pickPart` over `e.intersections`, calls `e.stopPropagation()`, then `onPartPress(part, info)`. A miss fires nothing. `onPartHover` is web-only (pointer type `mouse`).
- Issues: run `validateProps` + `resolveVisuals` whenever props change by **content**; call `onError` only for issues not reported in the previous run (key = code + JSON details).
- `onReady` fires once per distinct set of loaded models; a load whose props are no longer current is discarded.
- Camera: three's `OrbitControls` on `gl.domElement`; `minDistance` 0.1 m; `maxDistance` 3 × full-body fit distance; the target is clamped to the body box grown by 0.25 m; `focus` animates over ~600 ms to `cameraPoseFor(part or group box)`; `resetCamera` frames the whole body from `initialView`. Unknown focus ID → `onError(unknown-id)`.

- [ ] **Step 1: Write failing tests** — pure parts:

```ts
test('modelUrl prefers explicit url, then base', () => {
  expect(modelUrl(male, { modelUrls: { 'male/skeleton': 'file:///x.glb' } })).toBe('file:///x.glb');
  expect(modelUrl(male, { assetBaseUrl: '/assets/' })).toBe('/assets/male/skeleton.glb');
  expect(modelUrl(male, {})).toBe(`https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${VERSION}/assets/male/skeleton.glb`);
});
test('pickPart prefers opaque over nearer translucent', () =>
  expect(pickPart([{ partId: 'A', distance: 1 }, { partId: 'B', distance: 2 }], vis({ A: { translucent: true }, B: {} }))).toBe('B'));
test('pickPart ignores hidden parts', () => expect(pickPart([{ partId: 'A', distance: 1 }], vis({ A: { visible: false } }))).toBeNull());
test('fitDistance grows for narrow screens', () => expect(fitDistance(1, 50, 0.5)).toBeGreaterThan(fitDistance(1, 50, 1)));
test('cameraPoseFor guards zero and NaN aspect', () => {
  for (const a of [0, NaN, -1]) expect(Number.isFinite(cameraPoseFor(box, 'front', 50, a).position[2])).toBe(true);
});
test('left view looks at the body’s left side from +X', () => expect(cameraPoseFor(box, 'left', 50, 1).position[0]).toBeGreaterThan(0));
```

  and scene behaviour (test-renderer):

```ts
test('Scene: tap fires onPartPress with part data');            // fireEvent click with delta 0 → called with getPart('FMA24474'), info.sex 'male'
test('Scene: drag does not fire onPartPress');                  // click with delta 20 → not called
test('Scene: stable when props are recreated with equal contents'); // rerender with new equal arrays → load count 1, onError calls unchanged
test('Scene: unknown ids reported once');                       // selectedIds ['x'] twice → onError once with code 'unknown-id'
test('Scene: female reports model-unavailable and renders nothing'); // no meshes in scene, onError code 'model-unavailable'
test('Scene: discards stale model loads');                     // switch systems mid-load → onReady only for the latest
test('Scene: StrictMode mount/unmount is clean');               // no thrown errors; controls.dispose called
```

- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement the scene files and the web `HumanBody.tsx` (`<div className style>` wrapping `<Canvas>` from `@react-three/fiber`; camera fov 40; ambient + one directional light; `ref` forwarded to the handle). `useModelScene(url)` = `useLoader(GLTFLoader, url)` with `three/addons/loaders/GLTFLoader.js`; errors surface as `model-load-failed`. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(scene): shared R3F scene and web HumanBody`.

---

### Task 11: Web demo and browser interaction tests

**Files:**
- Create: `apps/web-demo/` (Vite React TS), `apps/web-demo/scripts/copy-assets.mjs` (copies `packages/human-body/assets` → `public/assets`; runs before `dev` and `build`), `apps/web-demo/src/App.tsx`, `apps/web-demo/e2e/interactions.spec.ts`, `apps/web-demo/playwright.config.ts`

**Interfaces:**
- Consumes: the built package (`pnpm --filter @nirmitee/human-body build` first; the demo depends on `workspace:*` and resolves `lib/`).

Demo controls: sex toggle; age slider 1–100; system checkboxes (skeleton, muscles — to show `model-unavailable`); x-ray toggle; view buttons; search box using `searchParts` (click result → select + `focus`); buttons "Hide selected", "Isolate selected", "Colour selected red", "Clear"; info panel with the last `onPartPress` payload as JSON; error log of `onError` codes; attribution footer. `?focus=<id>` calls `focus(id)` after `onReady`; `assetBaseUrl="/assets"`. The info panel has `data-testid="last-press"`; the error log has `data-testid="errors"`.

- [ ] **Step 1: Write failing Playwright tests:**

```ts
test('tapping the focused femur reports it', async ({ page }) => {
  await page.goto('/?focus=FMA24474'); await waitReady(page);
  await page.locator('canvas').click({ position: centre });
  await expect(page.getByTestId('last-press')).toContainText('"id": "FMA24474"');
});
test('female shows model-unavailable', async ({ page }) => {
  await page.goto('/'); await page.getByRole('radio', { name: 'Female' }).check();
  await expect(page.getByTestId('errors')).toContainText('model-unavailable');
});
test('hide selected removes the part from taps', async ({ page }) => { /* focus femur, tap, hide, tap centre again → last-press id is not FMA24474 */ });
```

- [ ] **Step 2:** Run `pnpm --filter web-demo exec playwright test` → FAIL. **Step 3:** Build the demo. **Step 4:** Run → PASS (headless Chromium with WebGL). `pnpm --filter web-demo build` succeeds.
- [ ] **Step 5:** Commit `feat(web-demo): controls and interaction tests`.

---

### Task 12: Native entry and native demo

**Files:**
- Create: `packages/human-body/src/HumanBody.native.tsx`
- Modify: `apps/native-demo/App.tsx` (replace the spike), `apps/native-demo/package.json`
- Test: `packages/human-body/test/native-entry.test.ts`

**Interfaces:**
- Consumes: `Scene` (Task 10). `HumanBody.native.tsx` = `<View style>` wrapping `<Canvas>` from `@react-three/fiber/native`, same props and handle as web; `className` ignored; `onPartHover` never fires.

- [ ] **Step 1: Write failing test:** both entries export a component with the same prop keys (compile-time check via a shared `HumanBodyProps` type plus a runtime check that `require('../src/HumanBody.native')` and `require('../src/HumanBody')` both export `HumanBody`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. Rebuild the native demo with the web demo's controls (React Native components), the GLB bundled as an asset and passed through `modelUrls={{ 'male/skeleton': localUri }}`. **Step 4:** Run tests → PASS; `pnpm --filter native-demo exec expo export --platform ios --platform android` succeeds.
- [ ] **Step 5: Ask the user** to run the demo in Expo Go on an iPhone and an Android phone and confirm: tap a bone → info panel shows it; hide, isolate, x-ray, colour, views, and focus work; female shows the "not available yet" error; FPS ≥ 45 while rotating.
- [ ] **Step 6:** Commit `feat(native): HumanBody for React Native and native demo`.

---

### Task 13: Package build, docs, attribution

**Files:**
- Modify: `packages/human-body/package.json` (bob targets `module` + `typescript`; `files`: `lib`, `src`, `assets`, `ATTRIBUTION.md` (catalog lives in `src/data`, built to `lib/module/data`); `exports` with `types`, `react-native` → `./src/index.ts`, `default` → `./lib/module/index.js`; `./assets/*` and `./data/*` (→ `./lib/module/data/*`) exported; peer deps `react >=19 <19.4`, `three >=0.187`, `@react-three/fiber ^9.8`; optional peers `react-dom`, `react-native >=0.78`, `expo-gl`, `expo-asset`, `expo-file-system`)
- Create: `packages/human-body/ATTRIBUTION.md` (BodyParts3D CC BY 4.0 with licence and dataset links and the list of adaptations: units/axes, placement, simplification at 0.2%, quantisation, curated grouping; Uberon CC BY 3.0; NCI Thesaurus OBO Edition CC BY 4.0), `packages/human-body/README.md` (install for web, for Expo, for bare React Native via `npx install-expo-modules`; Next.js `'use client'` / `dynamic(..., { ssr: false })`; every prop, event, handle method, data function; asset hosting: jsDelivr default and self-hosting; attribution duty)
- Test: `packages/human-body/test/pack.test.ts`

- [ ] **Step 1: Write failing test:** `npm pack --dry-run --json` lists `lib/module/index.js`, `lib/module/HumanBody.native.js`, `lib/module/data/skeleton.json`, `assets/male/skeleton.glb`, `ATTRIBUTION.md`; total unpacked size < 12 MB; no `.cache` or test files.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Configure and write docs. **Step 4:** Run `pnpm -r test`, `pnpm --filter web-demo exec playwright test`, `pnpm --filter native-demo exec expo export` → all PASS.
- [ ] **Step 5:** Commit `chore(package): build config, README, attribution`.
