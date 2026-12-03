# Human Body Viewer — Phase 1: Skeleton — Design

Date: 2026-12-03 · Status: for user approval (reviewed by a builder check)

## 1. Intent and why

The long-term product reads a person's smartwatch data, estimates their
biological age, and shows what their body looks like. This package is the
foundation for that: a 3D human body that any React or React Native app can
drop in, configure, and react to. Every body part has a stable, standard
medical ID, so later features (age, health data, overlays) can point at exact
parts.

We build it one body system at a time. **Phase 1 is the skeleton.**

The feature set is modelled on BioDigital Human (select, highlight, hide,
isolate, x-ray, camera views) and the organisation on Innerbody (axial /
appendicular regions). We study how those products behave; we do not copy
their models, text, or images (their terms forbid storing, redistributing,
or deriving from their content).

## 2. Who uses it

A **developer** adds one component to their app and controls it entirely
through props (decided: option A — the package ships no buttons, pickers, or
info panels). Their app's own UI decides what the end user can choose.

## 3. Goals (Phase 1)

1. One npm package that works in React (web) and React Native (iOS, Android).
2. A `<HumanBody>` component that renders the adult skeleton, male and female.
   The male skeleton ships first; the female one is assembled from scan data
   (§9.8) and arrives as a data update without API changes.
3. Props for sex, age, and which systems to show. Systems can be combined;
   in Phase 1 only `skeleton` has geometry.
4. Tapping (or clicking) a part fires `onPartPress` with everything we know
   about the part. The host app decides what to do.
5. Host apps can select, highlight, colour, hide, isolate, and x-ray parts,
   and move the camera (preset views, focus on a part, reset).
6. A data API that works without the 3D view: look up a part, list parts,
   search by name, walk the hierarchy.
7. Two demo apps (web and Expo) with controls that exercise every prop and
   event.

## 4. Non-goals (Phase 1)

- Muscles, organs, skin, vessels, nerves (later phases; the API already
  names them).
- Real age variation. The `age` prop exists and is validated (1–100), but
  Phase 1 always renders the 30-year-old adult. Age support is researched
  and designed in a later phase.
- Biological-age prediction and smartwatch integration (separate project).
- Floating 3D labels, annotations, whiteboard, audio pronunciations
  (BioDigital features we may add later).
- Ready-made UI controls inside the package.

## 5. Anti-goals (would be failure even if it "works")

- Shipping or deriving from BioDigital / Innerbody content.
- Two separate rendering engines that drift apart between web and mobile.
- Body-part IDs that are our own invention and break when data sources change.
- Presenting the model as diagnostic or as a specific person's body.

## 6. Decisions made

| Decision | Choice | Who |
|---|---|---|
| Who controls options | Developer, via props; package has no UI controls | User (A) |
| Rendering | One engine: Three.js + React Three Fiber; web via `@react-three/fiber`, native via `@react-three/fiber/native` on `expo-gl` | User (1) |
| Packaging | One npm package; React Native resolves `*.native.ts(x)` files, web gets the rest | Proposed, accepted with (1) |
| Part IDs | FMA (Foundational Model of Anatomy) IDs, e.g. `FMA24474` = right femur | Proposed, not objected |
| Male data | BodyParts3D 4.0 (DBCLS), CC BY 4.0 | Claude's call |
| Female data | Assemble a real female skeleton from open scan data (option 2 in §11) | User (B) |
| Order of work | Package + male skeleton first; female track runs alongside and lands when ready | Claude's call |
| Target versions | No existing host app named: React 19 (< 19.4), React Native ≥ 0.79 / latest Expo SDK, Vite; Next.js as a client-only component | Claude's call |
| Descriptions | NCI Thesaurus wording, Uberon for mapping, synonyms and fallback | Claude's call |
| Default age | 30 | User |

## 7. Constraints

- **Licences.** Code: MIT. Every data source must allow commercial use, and
  attribution must travel with the package (an `ATTRIBUTION.md` file and an
  exported `attribution` string apps can show):
  - BodyParts3D 4.0 (DBCLS) — CC BY 4.0.
  - HuBMAP Human Reference Atlas, 3D Reference Organ Set for Female — CC BY 4.0.
  - Andreassen et al. (2023), Visible Human Female lower body, University of
    Denver — CC BY 4.0.
  - Visible Human Female CT — NLM terms: no fees; must show "Courtesy of the
    U.S. National Library of Medicine" clearly; must not imply NLM
    endorsement.
  - TotalSegmentator `total` task — Apache-2.0 (used as a build tool). Its
    `appendicular_bones` task needs a paid commercial licence and is **not**
    used.
  - Uberon (CC BY 3.0), NCI Thesaurus OBO (CC BY 4.0), Wikidata (CC0) for text.
- **React Native runtime.** R3F 9.x needs React 19 (< 19.4), React Native
  ≥ 0.79 (package exports in Metro, needed for `three/addons`; raised from
  0.78 in the final review), and the Expo modules `expo-gl`, `expo-asset`, `expo-file-system`.
  These work in bare React Native via `expo install`. Hermes has **no
  WebAssembly**, so geometry must not need Draco or meshopt decoders.
- **Performance.** Skeleton: ~300 meshes, ~340k triangles after
  simplification (measured from human-atlas's processed BodyParts3D). Target
  60 fps on a mid-range phone (iPhone 12 / Pixel 6a class) and tap-to-event
  under 100 ms.
- **Size.** Male skeleton is ~8 MB of raw geometry after simplification;
  with 16-bit quantised positions and 8-bit normals, expect ~3–4 MB per sex,
  roughly half that over gzip.

## 8. Approaches considered (rendering)

1. **One shared engine — Three.js / React Three Fiber on both platforms.**
   ~90% shared code; selection, highlighting, and camera written once.
   Costs: Expo modules on native; rendering runs on the JS thread, so very
   large scenes (full body, ~2,200 meshes) need batching later. **Chosen.**
2. **Web viewer inside a WebView on mobile.** Least code, identical look.
   Costs: slower start, more memory, less native feel, every event crosses a
   bridge. Kept as a possible fallback for heavy scenes in later phases.
3. **Native engine (Filament) on mobile + Three.js on web.** Best phone
   performance, but two engines to keep in step — roughly double the work
   for every feature. Rejected.

## 9. The design

### 9.1 Repository layout (pnpm workspace)

```
packages/human-body/          the published package (working name @nirmitee/human-body)
  src/core/                   platform-free: types, part data, search, hierarchy, view state
  src/scene/                  shared R3F scene: model loading, materials, picking, camera
  src/HumanBody.tsx           web entry: <Canvas> from @react-three/fiber
  src/HumanBody.native.tsx    native entry: <Canvas> from @react-three/fiber/native
  src/index.ts                public exports
  data/                       generated part metadata (JSON, shipped in the package)
  assets/                     generated GLB models + ATTRIBUTION.md
tools/pipeline/               scripts that turn source datasets into data/ and assets/
  curation/skeleton.csv       hand-checked bone list and grouping (source of truth)
apps/web-demo/                Vite + React demo with controls
apps/native-demo/             Expo demo with controls
```

### 9.2 Data sources

**Male — BodyParts3D 4.0** (`partof_BP3D_4.0_obj_99.zip` plus the PART-OF
tables from https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html).
Findings from inspecting it:

- 199 of the standard 206 adult bones are present as separate meshes.
  **Missing:** coccyx and the six ear ossicles (malleus, incus, stapes ×2).
  The sternum comes as three meshes (manubrium, body, xiphoid process).
- Also present: costal cartilages 1–7, intervertebral discs, 28 teeth
  (no wisdom teeth), 4 sesamoid bones of the feet, nasal and laryngeal
  cartilages.
- The source PART-OF tree is incomplete for our purpose: skull and spine
  sit under "skeleton", but limb bones sit under body regions (e.g. right
  femur → right thigh → right lower limb) and ribs under "chest wall".
  Hence a curated grouping (§9.3).
- human-atlas's processed grouping is not reliable: its "skeletal" set
  includes gums and leg muscles and misses the lacrimal bones and inferior
  nasal conchae. We reuse its approach (and MIT code where useful), not its
  grouping.

**Female — decided: assemble a real female skeleton (§9.8).** No complete
adult female skeleton exists under a licence that allows commercial use, so
we build one from three open sources that all come from the same woman (the
Visible Human Female, age 59):

- **HuBMAP** female reference set v1.10 (CC BY 4.0, GLB). Verified by
  listing its nodes: C1–C7, T1–T12, L1–**L6** (an anatomical variant),
  sacrum, coccyx, hip bones (ilium/ischium/pubis, compact and spongy),
  sternum and manubrium, intervertebral discs, and knee-region parts of the
  femur/tibia/fibula/patella. Mesh names map to UBERON IDs (some FMA) via
  each organ's `graph.json`.
- **Denver** lower body (CC BY 4.0, STL; both sides): sacrum, coccyx, hip
  bones, femur, patella, tibia, fibula, talus, calcaneus, navicular, cuboid,
  three cuneiforms — individual. Metatarsals + toe phalanges come as **one
  grouped mesh per foot**. CT is aligned to the cryosection images.
- **Visible Human Female CT** (NLM; whole body, ~1 mm slices — slice spacing
  and arm/hand coverage not yet verified). TotalSegmentator's free `total`
  task segments individual ribs, costal cartilage, sternum, clavicles,
  scapulae, humeri, vertebrae, and the skull as **one** shape. No free
  commercial option segments forearm or hand bones.
- Excluded (non-commercial or unlicensed): NIH 3D Visible Human bone sets
  (CC BY-NC-SA), SKEL/OSSO/SMPL, IT'IS, ICRP phantoms, UF/NCI phantoms.

**Descriptions and synonyms — Uberon + NCI Thesaurus** (Claude's call).
Each FMA ID is mapped to an Uberon node (CC BY 3.0) through Uberon's FMA
cross-references, walking up FMA's is-a parents for sided bones ("Right
femur" → "Femur"); all 276 skeleton concepts map. Descriptions come from the
NCI Thesaurus OBO edition (CC BY 4.0) via that node's NCIT cross-reference,
because NCIt is written in plain clinical language; Uberon's own definition
(comparative-anatomy wording) is the fallback. Synonyms come from Uberon.
Wikidata turned out not to be needed. No Wikipedia or Z-Anatomy text
(share-alike). Attribution for both goes in `ATTRIBUTION.md`.

### 9.3 Anatomy data model

The skeleton grouping is a hand-checked CSV in the repo
(`tools/pipeline/curation/skeleton.csv`): one row per part with FMA ID,
display name, kind, side, region path, and the source mesh IDs. The pipeline
validates it against the source data and fails on any unmapped or
double-mapped mesh.

Grouping (Innerbody-style, standard anatomy):

```
skeleton
├─ axial: skull (cranial, facial), hyoid, ear ossicles, vertebral column
│         (cervical, thoracic, lumbar, sacrum, coccyx), thoracic cage (ribs, sternum,
│         costal cartilage)
└─ appendicular: pectoral girdle (clavicle, scapula), upper limb (arm, forearm,
                 wrist, hand), pelvic girdle (hip bone), lower limb (thigh, knee,
                 leg, ankle, foot)
```

```ts
type Sex = 'male' | 'female';
type SystemId = 'skeleton' | 'muscles' | 'organs' | 'skin' | 'nervous'
              | 'vascular' | 'lymphatic';            // only 'skeleton' has geometry in Phase 1

interface BodyPart {
  id: string;              // FMA ID, e.g. 'FMA24474'
  name: string;            // 'Right femur'
  system: SystemId;        // 'skeleton'
  kind: 'bone' | 'cartilage' | 'disc' | 'tooth';
  side: 'left' | 'right' | 'midline';
  region: string;          // 'Lower limb'
  path: string[];          // group FMA IDs from the system root down, e.g.
                           // [skeleton, appendicular skeleton, skeleton of right lower limb, ...]
  models: Partial<Record<Sex, PartModel>>;  // missing key = no mesh for that sex
                                            // (e.g. coccyx in the male model)
  variant?: boolean;       // present in this body but not in the standard 206
                           // (e.g. the female model's sixth lumbar vertebra)
  description?: string;
  synonyms?: string[];
}

interface PartModel {
  dataset: string;         // 'BodyParts3D 4.0', 'HuBMAP VH_F v1.10', 'Denver VHF', 'VHF CT'
  method: 'source-mesh' | 'ct-segmentation' | 'template-fit';
  licence: string;
  sourceIds: string[];     // original mesh/node IDs in the source dataset
}

interface BodyGroup {      // non-mesh nodes: skull, vertebral column, skeleton of right hand, ...
  id: string;              // FMA ID, same as parts
  name: string; system: SystemId; path: string[]; childIds: string[];
}
```

**Group IDs (Claude's call, from review).** Groups use FMA IDs too, never
invented names; the curated hierarchy only uses grouping levels that have an
FMA concept (e.g. skull, vertebral column, rib cage, skeleton of right
hand, set of carpal bones). If a level such as "knee" or "ankle" has no
skeletal FMA concept, it is dropped rather than invented. Groups belong to
one system: skeleton groups contain only skeleton parts. Cross-system body
regions ("everything in the right thigh") are a later-phase concept with
their own API, so Phase 1 IDs stay valid when muscles arrive. Pretty names
like `'skull'` are offered only as typed constants that map to FMA IDs
(e.g. `Groups.skull`).

All 206 bones are listed, so apps can show the full skeleton in lists even
where a mesh is missing for one sex (no entry in `models`). Groups are addressable in every
API that takes IDs (selecting the skull group selects all its bones).

### 9.4 Assets

- One GLB per sex per system: `assets/male/skeleton.glb`,
  `assets/female/skeleton.glb`.
- Each mesh node is named by its FMA ID; no textures; one material per
  kind, assigned at runtime.
- Compression: `KHR_mesh_quantization` only (no Draco or meshopt, because
  Hermes lacks WebAssembly). Positions int16, normals int8, indices uint16
  where possible.
- Simplification: meshoptimizer at build time, max 0.2% relative error per
  part (human-atlas's setting).
- Coordinates: metres, Y-up, feet on y = 0, facing +Z.
- Part metadata (§9.3) ships inside the package as a generated, typed data
  module (`src/data/skeleton.ts`), so the data API works offline, without
  loading any 3D, and in plain Node (a JSON import would need an import
  attribute Node requires and bundlers don't all accept). A 3D-free entry,
  `@nirmitee/human-body/core`, exposes the data API alone. (Changed from
  "ships as JSON" in the final review.)
- **Delivery:** models load from a configurable `assetBaseUrl`. The default
  is the package's own files on a public npm CDN (jsDelivr) for the installed
  version; apps can self-host, or point React Native at bundled local files
  for offline use.

### 9.5 Public API

```tsx
<HumanBody
  sex="male"                       // 'male' | 'female'
  age={30}                         // 1–100; Phase 1 renders the adult model for any value
  systems={['skeleton']}           // any combination; unknown/unavailable ones are reported, not rendered
  selectedIds={['FMA24474']}       // controlled selection (parts or groups)
  highlightedIds={[...]}           // softer emphasis than selection
  partColors={{ FMA24474: '#e4572e' }}   // per-part colour (future health overlays)
  hiddenIds={[...]}
  isolateIds={[...]}               // show only these (and their children)
  xray={false}                     // everything not selected/highlighted becomes translucent
  initialView="front"              // 'front' | 'back' | 'left' | 'right' | 'top'
  assetBaseUrl="https://..."       // optional override
  onPartPress={(part, info) => {}} // info: { point: [x,y,z], screen: {x,y}, sex, system }
  onPartHover={(part | null) => {}}// web (mouse) only
  onReady={() => {}}
  onError={(error) => {}}
  style / className
/>

const ref = useRef<HumanBodyHandle>(null);
ref.current.focus('FMA24474');     // animate camera to fit a part or group
ref.current.setView('back');
ref.current.resetCamera();

// Data API (no 3D needed)
getPart(id): BodyPart | BodyGroup | undefined
listParts({ sex?, system?, kind?, region?, side? }): BodyPart[]
searchParts(query): BodyPart[]       // name + synonyms, case-insensitive, prefix-ranked
getChildren(id), getAncestors(id)
getAvailableModels(): { sex: Sex; system: SystemId; ages: [number, number] }[]
attribution: string
```

Behaviour notes:
- A tap that hits nothing fires nothing (no "deselect" event; the host
  decides). Drag/rotate gestures do not count as taps (movement threshold).
- Selection is shown as a tint on the part; x-ray makes other parts
  translucent. No post-processing outlines (too costly on mobile).
- Camera: orbit (rotate), pinch/scroll zoom, two-finger/right-drag pan,
  limited so the body cannot be lost off-screen.
- A requested sex/system combination with no model yet (e.g. `female`
  before the female track lands, or `muscles` in Phase 1) renders nothing
  for that combination and calls `onError` with a typed
  `model-unavailable` error; the rest of the scene still renders. It never
  silently swaps in the other sex.

### 9.6 Build pipeline (tools/pipeline)

1. Download BodyParts3D 4.0 OBJ archive and PART-OF tables, plus the
   prepared female meshes from §9.8; checksums pinned.
2. Read `curation/skeleton.csv`; validate every mesh is mapped exactly once.
3. Convert OBJ (mm, Z-up) → metres, Y-up; place feet on the floor.
4. Simplify with meshoptimizer (0.2% error bound); quantise.
5. Write GLBs and `data/*.json`; write a report (part counts, triangles,
   bytes per file, missing bones) and fail if counts change unexpectedly.

### 9.7 Testing

- Unit tests (Vitest) for `src/core`: lookup, search ranking, hierarchy,
  filtering, ID validation, age/sex/system validation.
- Pipeline checks: every curated part has a mesh for each sex or is known
  to be missing for that sex; bounds look like a 1.5–1.9 m adult; no
  duplicate IDs; male and female share IDs for every bone both contain.
- Interaction checks in the web demo (Playwright): tap a known part →
  correct `onPartPress` payload; selection/hide/isolate visibly change.
- Manual device checks on one iOS and one Android phone with the Expo demo:
  frame rate, tap accuracy, gestures.
- **First task is a spike:** R3F native on a real phone loads the skeleton
  GLB, orbits, and reports a tapped bone. Orbit controls and raycasting on
  native are the main technical risk.
- **If the spike misses the targets (Claude's call, from review):** the
  60 fps / 100 ms targets are goals, not gates. First lever: less detail —
  the pipeline takes the simplification limit as a parameter from day one,
  and can emit a lighter mobile model. Second: faster picking
  (`three-mesh-bvh`). If that is still not enough, stop and bring it back
  to the user before changing the engine (the one-engine choice is theirs).

### 9.8 Female skeleton assembly (tools/female)

A separate track that produces female meshes in the same frame and naming
as the male ones; the §9.6 pipeline then treats them like any other source.

| Bones | Source | Method |
|---|---|---|
| Vertebrae C1–L6, sacrum, coccyx, discs | HuBMAP | source meshes |
| Hip bones, sternum + manubrium | HuBMAP (Denver hip bones as a cross-check) | source meshes |
| Femur, patella, tibia, fibula | Denver (full length; HuBMAP's are knee-region only) | source meshes |
| Talus, calcaneus, navicular, cuboid, 3 cuneiforms | Denver | source meshes |
| 5 metatarsals + 14 toe phalanges per foot | Denver grouped mesh | split into separate bones (connected pieces; template fit where bones touch) |
| Ribs 1–12 ×2, costal cartilage, clavicles, scapulae, humeri | VHF CT → TotalSegmentator `total` | CT segmentation → surface mesh; costal cartilage split per rib |
| 22 skull bones, hyoid, teeth | VHF CT (`total` gives the skull as one shape) | template fit: each BodyParts3D male bone is deformed onto the female skull surface, keeping one mesh per bone |
| Radius, ulna, 8 carpals, 5 metacarpals, 14 phalanges per side | VHF CT bone threshold (paid hand model not used) | template fit of male bones, then manual fix-up in 3D Slicer |
| Ear ossicles | — (too small for 1 mm CT) | no model, same as male |

Rules:
- **Alignment.** All three sources are the same body, so they are aligned
  with rigid transforms fitted on bones present in more than one source
  (pelvis, vertebrae).
- **Pose (Claude's call).** The donor lay on her back with arms at her
  sides. Limb bones are re-posed rigidly, bone by bone, to match the male
  model's standing pose, so switching sex does not make the body jump.
- **Sixth lumbar vertebra (Claude's call).** Kept, because it is real and
  removing it would leave a gap; marked `variant: true`. If FMA has no ID for
  it, it gets the one documented exception to FMA IDs: a namespaced
  `variant:` ID.
- **Age.** The donor was 59; the female model is shown for every `age`
  value in Phase 1, the same as the male.
- **Same cleanup as male:** simplification, quantisation, metres / Y-up,
  feet on y = 0.

Risks and fallbacks:
- **First female task is a data spike** (~2 days): download the VHF CT,
  confirm slice spacing and that arms and hands are fully in view, run
  TotalSegmentator, and align HuBMAP + Denver + CT on the pelvis. If the
  hands are cut off or unusable, come back to the user before going on.
- **Template fitting** (skull, hands, toes) is the uncertain part. If a
  region cannot be fitted well, ship it as fewer, larger tappable pieces
  (e.g. one "skeleton of right hand") with the individual bones listed but
  without female models, and tell the user.
- The female track is several weeks of 3D-data work; the male package does
  not wait for it.

## 10. Left to the builder

- Exact materials and colours (bone, cartilage, tooth; selection tint).
- Whether `three-mesh-bvh` is needed for fast tap picking on phones.
- Camera animation curves and limits.
- Demo app layout.
- Tools for the female track (e.g. trimesh, pycpd or similar for template
  fitting, 3D Slicer for fix-ups), as long as their licences allow
  commercial use of the outputs.

## 11. Female skeleton: approaches considered

1. **Male base + real female pelvis**, scaled to female proportions. Days of
   work, but only the pelvis is truly female.
2. **Assemble a real female skeleton** from HuBMAP + Denver + CT
   segmentation (§9.8). Most faithful; several weeks; donor was 59 with an
   extra lumbar vertebra. **Chosen by the user.**
3. **Buy a commercial female model** (e.g. Zygote). Fastest high quality;
   costs money; licence may forbid shipping files in a public package.
4. **Male only in Phase 1.**

## 12. Later phases (for orientation only)

- Phase 2+: more systems (muscles, organs, skin…) using the same pipeline
  and API; batching for the full body.
- Age: separate models or deformation for children/older adults (a
  newborn has ~270 bones that fuse to 206, so this is not just scaling).
- Biological age from smartwatch data, driving `partColors` and other
  overlays.
