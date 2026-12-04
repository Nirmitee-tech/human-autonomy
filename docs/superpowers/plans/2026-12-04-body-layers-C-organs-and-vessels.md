# Body Layers, Plan C: Organs, Lungs, Arteries and Veins — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the last three Phase 2 layers, each as a tappable layer in both demos:
- `organs`: BodyParts3D organs plus HuBMAP lung lobes fitted into our body;
- `arteries`;
- `veins`.

Then close Phase 2: every source mesh is assigned or excluded (the `'fail'` gate), the renderer gets its phone fixes, and the package is 0.2.0.

**Architecture:**
- **Rules.** The generated-layer pipeline from Plan B gets a rule context (mesh centroids plus skeleton landmarks), so rules can place a part's body region from where it sits.
- **Organs.** Organ rules place parts in body-system groups through an ordered group table (FMA is-a classes and FMA labels). FMA's is-a has no system membership, and its part-of links are too sparse to rely on: they placed about half of the organ concepts in a trial.
- **Lungs.** The lungs come from a second pinned source: HuBMAP's male lung GLB. Its segment surfaces are merged into five lobes and moved into our body by a similarity fit, airway to airway. Build gates check the result.
- **Vessels.** Arteries and veins share one rules module: claims by vessel class, groups from FMA branch classes cut to four levels, regions from position.

**Tech Stack:**
- TypeScript ~6.0.3; three 0.187; @react-three/fiber 9.8.2; three-mesh-bvh 0.10.
- @gltf-transform 4.5 (also to read the HuBMAP GLB) and meshoptimizer 1.3.
- vitest 5, Playwright 1.65, Expo SDK 58.

**Spec:** `docs/superpowers/specs/2026-12-04-body-layers-design.md`:
- §9.1–9.4 and §9.6–9.12: these steps (5, 6, 7 and 8);
- §9.2: organ groups;
- §9.4: lungs;
- §9.5a: sensitive parts.

Carry-over items are in `docs/superpowers/plans/2026-12-04-body-layers-C-carryover.md`. Plans A and B are complete and merged into `main`, and this plan runs on `feat/organs-and-vessels`. Plan B's decisions are in `2026-12-04-body-layers-B-rulings.md`.

## Global Constraints

Everything in Plans A and B's Global Constraints still holds:
- `KHR_mesh_quantization` only, no Draco or meshopt compression;
- one placement for all layers;
- chunks of at most 65,535 vertices with uint16 indices;
- opacity below 0.5 counts as see-through for taps;
- the `systemOpacity` and `showGenitals` rules;
- `SEE_THROUGH_ORDER`;
- the body regions `Head`, `Neck`, `Thorax`, `Abdomen`, `Pelvis`, `Back`, `Upper limb`, `Lower limb`;
- text is never invented;
- commit trailers;
- never push, merge or publish.

New in this plan:
- **Budgets:**
  - organs GLB (lungs included) ≤ 8,000,000 bytes;
  - arteries GLB ≤ 5,000,000 bytes;
  - veins GLB ≤ 5,000,000 bytes;
  - all catalog modules ≤ 350,000 bytes gzipped (44,397 today).

  The build fails above any of them, before writing. If the catalog budget is ever exceeded, stop and bring it to the user (spec §7).
- **Layer root groups** (each an FMA concept, each in one layer only):
  - organs `FMA67498` "Organ";
  - arteries `FMA45840` "Arterial tree organ", with `FMA49894` Systemic arterial tree and `FMA45842` Pulmonary arterial tree under it;
  - veins `FMA14284` "Venous tree organ", with `FMA49895` Systemic venous tree organ, `FMA49907` Pulmonary venous tree organ and `FMA66645` Portal vein under it.
- **Organ groups (spec §9.2):** under `FMA67498`:
  - `FMA7088` Heart;
  - `FMA50801` Brain;
  - `FMA7158` Respiratory system, holding `FMA7309` Right lung and `FMA7310` Left lung;
  - `FMA7152` Alimentary system, holding `FMA7197` Liver, `FMA7200` Small intestine and `FMA7201` Large intestine;
  - `FMA7159` Urinary system;
  - `FMA7160` Genital system;
  - `FMA7191` Visual system;
  - `FMA9668` Endocrine system;
  - `FMA9607` Thymus.

  The spleen `FMA7196` is a part directly under the root: lymphatic organs never get the lymphatic system as a group (spec §9.2). The pancreas is in the Alimentary system.
- **Organ kind:** every organs-layer part has kind `organ`; arteries have `artery`, veins `vein`.
- **Sensitive parts (spec §9.5a):**
  - organs: Glans penis `FMA18247`, Corpus cavernosum of penis `FMA19618`, Corpus spongiosum of penis `FMA19617`, both testes and both epididymides;
  - the urethra, if its mesh runs into the penis (Task 3 decides by geometry and records the ruling);
  - vessels: every artery or vein whose FMA label names the penis (the dorsal arteries, and the deep and superficial dorsal veins).
- **Lungs:**
  - Source `hubmap-lung-male` in `tools/pipeline/sources.json`: `https://cdn.humanatlas.io/digital-objects/ref-organ/lung-male/v1.4/assets/3d-vh-m-lung.glb`, sha256 `bba95516fa993ac45c3b1c53f32b58d97232ffd78ae56397e5a2589c6ce4903d` (10,942,332 bytes), `unzip: false`.
  - Five lobe parts, each the merge of one lobe node's child surfaces:

    | Lobe | Node |
    |---|---|
    | Upper lobe of right lung `FMA7333` | `VH_M_lungs_R_upper_lobe` |
    | Middle lobe of right lung `FMA7383` | `VH_M_lungs_R_middle_lobe` |
    | Lower lobe of right lung `FMA7337` | `VH_M_lungs_R_lower_lobe` |
    | Upper lobe of left lung `FMA7370` | `VH_M_lungs_L_upper_lobe` |
    | Lower lobe of left lung `FMA7371` | `VH_M_lungs_L_lower_lobe` |

    Each lobe node's children are its segment surfaces plus its hilum piece. The lung-level pieces `VH_M_hilum_R` and `VH_M_hilum_L` join the lobe of their side whose centroid is nearest. The HuBMAP bronchi and cartilage are not shipped.
  - Each lobe's model is `{ dataset: 'HuBMAP VH_M Lung v1.4', method: 'registered-mesh', licence: 'CC BY 4.0' }`, with `sourceIds` the node names.
  - Lobes are not simplified: they are about 1k triangles per segment already.
- **Lung checks** (build gates, spec §9.4), on the fitted lobes of each side:
  - at least 95% of the vertices of that side's BodyParts3D segmental bronchial trees lie inside the side's lobes;
  - no rib vertex, no heart-wall vertex and no diaphragm vertex lies more than 0.005 m inside a lung.

  The heart wall is Wall of left atrium, Wall of right atrium and Wall of ventricle. The diaphragm is muscles part `FMA13295`, mesh FJ3131.
- **Bounds gate:** every built layer's bounding box lies within the skin layer's box grown by 0.01 m on every side.
- **Default colours:**
  - A part may carry `defaultColor` (`#rrggbb`), which wins over its kind's base colour.
  - Organs get theirs from a palette keyed by group id: the nearest palette group in the part's path wins.
  - Starting palette (tune after looking at renders; record the final values in the report):
    - Heart `#a8322d`; Brain `#e8c4c0`;
    - Respiratory system `#d9a3a0`; Right and Left lung `#e3a6a1`;
    - Alimentary system `#d8a07a`; Liver `#7a2e22`;
    - Urinary system `#9c4a3c`; Genital system `#c98b7d`;
    - Visual system `#f0ece4`; Endocrine system `#d6a245`;
    - Spleen `#6e2b3a`; Thymus `#e0c8a0`.
- **Excluded, never claimed** (spec §9.1), each with its reason in `<layer>-excluded.csv`:
  - anatomical spaces and cavities (is-a `FMA5897` Anatomical space);
  - nerves and ganglia (is-a `FMA65132` Nerve or `FMA11195` Segment of neural tree organ, or a label containing "nerve" or "ganglion");
  - ligaments, membranes, fasciae, retinacula, raphes, mesenteries, the iliotibial tracts, the linea alba, the common tendinous rings and the tentorium cerebelli.
- **The assignment gate** becomes `'fail'` in Task 9: from then on, every BodyParts3D mesh is claimed by exactly one layer or excluded with a reason.
- **Version:** `0.2.0` in Task 11, everywhere the package states its version.

## Review Focus

1. **A chest tap with skin and organs on** reports a heart or lung part, not skin (spec §9.11). With skin, muscles and organs on, it reports a muscle, because muscles are solid. Tested in Task 4 (heart) and Task 6 (lung).
2. **All six layers at once** load without blanking each other, `onReady` fires once, and a tap still answers. Tested in Task 8 (e2e with "All layers").
3. **`showGenitals` now hides parts in three layers.** By default no sensitive organ or vessel is drawn or tappable; turning it on shows them with no reload. Tested in Task 4 (organs) and Task 8 (vessels).
4. **Lungs poking through the ribs or into the heart** are caught at build time, not by eye. Task 5's gates fail the build, and its renders go in the report.
5. **Group ids are unique across layers.** A group id in two layers makes `createCatalog` throw at import and break the whole package. Task 1 makes `prepareBuild` reject it first.

---

### Task 1: Rule context and shared rule helpers

**Files:**
- Modify: `tools/pipeline/src/layer-rules.ts`, `src/generate.ts`, `src/mesh-hash.ts`, `src/build.ts`, `src/rules/muscles.ts`, `src/rules/skin.ts`.
- Create: `tools/pipeline/src/body-region.ts`, `src/rules/shared.ts`.
- Tests: `test/body-region.test.ts`, `test/layer-rules.test.ts`, `test/muscle-rules.test.ts`, `test/skin-rules.test.ts`, `test/build.test.ts`, `test/mesh-hash.test.ts`.

**Interfaces:**
- Consumes: `SkinLandmarks`, `skinLandmarks(ctx: SplitContext)` and the segments `classifySkin` uses (`src/skin/landmarks.ts`, `src/skin/regions.ts`).
- Produces:

```ts
// layer-rules.ts
export type BodyRegion = 'Head' | 'Neck' | 'Thorax' | 'Abdomen' | 'Pelvis' | 'Back' | 'Upper limb' | 'Lower limb';
export interface RuleContext {
  /** The mean vertex position of a source mesh in glTF space (metres, Y-up), before the placement offset. */
  centroid(meshId: string): Vec3;
  /** Landmarks from the skeleton, as the skin split uses them. */
  landmarks: SkinLandmarks;
}
export interface LayerRules {
  layer: GeneratedLayerId;
  propose(meshes: MeshInfo[], fma: FmaIndex, ctx: RuleContext): Proposal;
  split?(meshId: string, mesh: ObjMesh, ctx: SplitContext): Map<string, ObjMesh>;
  /** Group id → default colour (`#rrggbb`) for the parts under it (Task 2 uses it). */
  palette?: Readonly<Record<string, string>>;
}
// body-region.ts
export function regionAt(p: Vec3, lm: SkinLandmarks): BodyRegion;
export function partCentroid(meshIds: string[], ctx: RuleContext): Vec3; // mean of the meshes' centroids
// rules/shared.ts (moved out of rules/muscles.ts, behaviour unchanged)
export function isAChains(fma: FmaIndex): (id: string) => string[];
export function collapseSingleChildGroups(groups: Map<string, GroupRow>, parts: LayerPartRow[], keep?: ReadonlySet<string>): void;
/** "<part> of right|left <X>" → the id of "Right|Left <X>" when that concept is under one of `topClasses`. */
export function sidedWholeByName(fma: FmaIndex, ancestors: (id: string) => string[], topClasses: readonly string[]): (name: string) => string | undefined;
```

**Rules:**
- **`regionAt`:**
  1. Take the nearest landmark segment (head, neck, trunk and the limb segments, as `classifySkin` uses them).
  2. A point lower than the head segment's lower end is never `Head`, and a point lower than the neck segment's lower end (the top of the manubrium) is never `Neck`: it falls to the next segment down. Otherwise structures behind the manubrium, such as the aortic arch, would be called neck.
  3. head → `Head`; neck → `Neck`; arm, forearm or hand → `Upper limb`; thigh, leg or foot → `Lower limb`.
  4. trunk → `Thorax` when `y ≥ chestAbdomenY`, `Abdomen` when `y ≥ abdomenPelvisY`, else `Pelvis`.

  It never returns `Back`, which stays a muscle-class region.
- **Centroids:**
  - They are computed in the same pass that hashes each OBJ, and cached next to its hash in `.cache/mesh-hashes.json`.
  - An entry without a numeric `centroid` triple is a cache miss.
  - They use the skeleton's mm-to-metres, Y-up transform (`src/coords.ts`).
- **`generateFromSources`** builds the `RuleContext` (centroids from the cache, landmarks from the skeleton's meshes via `splitContext`) and passes it to every rule.
- **`SplitContext.skeletonMesh`** returns a shared cached object (carry-over): document it read-only on the interface, and have `skinLandmarks` treat it so.
- **Skin and muscle rules** ignore `ctx`. Their committed CSVs, `src/data/*.ts`, GLBs and `report.json` must not change.
- **Duplicate ids across layers** (carry-over): `prepareBuild` throws `duplicate id <id> in layers <a> and <b>` when a part or group id appears in two built layers. It runs before anything is written.
- **Freshness test** (carry-over): a test, gated on `.cache` like the other real-data tests, runs `prepareBuild` in memory. Each `packages/human-body/src/data/*.ts` and `tools/pipeline/out/report.json` must equal what it would write.

- [ ] **Step 1: Write failing tests:**
  - **`regionAt` on synthetic landmarks** (marked synthetic): a point beside the right forearm segment gives `Upper limb`; trunk points above, between and below the two levels give `Thorax`, `Abdomen` and `Pelvis`; a point by the skull gives `Head`.
  - **`regionAt` on real data** (gated), via `partCentroid` of these concepts' meshes:
    - Urinary bladder → `Pelvis`; Left kidney → `Abdomen`; Wall of ventricle → `Thorax`;
    - Right femoral artery → `Lower limb`; Left brachial artery → `Upper limb`;
    - Arch of aorta → `Thorax`; Abdominal aorta → `Abdomen`.
  - **Mesh-hash cache:** an entry without `centroid` is recomputed; centroids round-trip.
  - **`collapseSingleChildGroups`:** ids in `keep` survive with one child.
  - **`sidedWholeByName`:** "Insular part of right middle cerebral artery" → the id of "Right middle cerebral artery" when given the artery classes.
  - **Duplicate ids:** a test build with a group id shared by two layers fails with nothing written.
  - **Freshness:** the freshness test above.
  - **Existing tests:** `muscle-rules.test.ts` and `skin-rules.test.ts` pass a fake `RuleContext` and are otherwise unchanged.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL on the new tests.
- [ ] **Step 3:** Implement. Muscles import the helpers from `rules/shared.ts`.
- [ ] **Step 4:** Run `pnpm --filter pipeline test`, then `pnpm pipeline:build`. Expected: PASS, and `git status` shows no change under `assets/`, `src/data/`, `curation/` or `out/report.json`.
- [ ] **Step 5:** Commit `feat(pipeline): rule context (centroids, landmarks, regionAt); shared rule helpers; cross-layer id gate`.

---

### Task 2: Per-part default colours

**Files:**
- Modify: `packages/human-body/src/core/types.ts`, `src/core/catalog.ts` (if the data shape needs it), `src/scene/layer-state.ts`, `src/scene/LayerModel.tsx`; `tools/pipeline/src/layer-catalog.ts`, `src/build.ts`.
- Tests: `packages/human-body/test/layer-state.test.ts`, `test/catalog.test.ts`; `tools/pipeline/test/layer-catalog.test.ts`.

**Interfaces:**
- Consumes: `LayerRules.palette` (Task 1).
- Produces:
  - `BodyPart.defaultColor?: string`, documented: "The part's own default colour, when it differs from its kind's (organs)."
  - `assembleLayerCatalog(layer, p, textOf, palette?)`.
  - `writeLayerState` takes each table entry's base colour as `defaultColor ?? BASE_COLORS[kind]`.

**Rules:**
- `defaultColor` is the palette colour of the part's nearest group (walking its `path` from the part up) that has one. It is absent when none has one, so the skeleton, skin and muscles data modules do not change.
- `partColors` and selection or highlight tints still win over `defaultColor`, exactly as they win over a kind colour today.
- A variant entry (`X~neutral`) uses `X`'s default colour. This covers the carry-over's `baseIdOf` item.

- [ ] **Step 1: Write failing tests:**
  - a part with `defaultColor: '#7a2e22'` and no `partColors` writes the bytes of `#7a2e22`;
  - `partColors` overrides it;
  - a selected part is tinted from `defaultColor`;
  - `assembleLayerCatalog` with palette `{ G1: '#112233' }` gives a part under G1 that colour, and a part under a child group of G1 the same;
  - without a palette, no part has `defaultColor`.
- [ ] **Step 2:** Run both packages' tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run both test suites, `pnpm -r typecheck` and `pnpm pipeline:build`. Expected: PASS with no generated file changed.
- [ ] **Step 5:** Commit `feat: per-part default colours (organ palette support)`.

---

### Task 3: Organ rules

**Files:**
- Create: `tools/pipeline/src/rules/organs.ts`; `tools/pipeline/test/fixtures/organ-headers.json` (real OBJ header excerpts, about 40 meshes covering every group and exclusion below); `tools/pipeline/test/organ-rules.test.ts`.
- Modify: `src/rules/index.ts` (register `organs`).
- Generated: `tools/pipeline/curation/organs-{parts,groups,excluded}.csv`, plus `organs-overrides.csv` for what the rules cannot place.

**Interfaces:**
- Consumes: `RuleContext`, `regionAt`, `partCentroid`, the shared helpers (Task 1); `sideFromName`.
- Produces: `organsRules: LayerRules`, with `palette` holding the Global Constraints palette.

**Rules:**
- **Claims.**
  - A mesh is claimed when the ordered group table places it. The table is a list of `{ group, match }` entries, evaluated in order; the first match wins.
  - `match` is a set of FMA is-a classes and/or FMA label patterns.
  - Nothing else is claimed: bones, muscles, vessels and skin are Organs in FMA too, and must not be double-assigned.
- **Exclusions** (Global Constraints list) are checked before the table and go into the proposal's `excluded`. The organs layer owns these exclusions for every layer.
- **Required placements.** Every label listed below must land as stated; these are the test cases. Labels are the FMA labels of real meshes. List the currently unassigned meshes with a scratch script over `generateFromSources` (`assignment.unassigned`), with their FMA labels.

  | Group | Labels |
  |---|---|
  | Heart | Wall of left atrium, Wall of right atrium, Wall of ventricle, every papillary muscle (5), every mitral and tricuspid leaflet (5), every aortic and pulmonary valve cusp (6) |
  | Brain | the gyri, lobes and parts of the brain stem (Pons, Midbrain, Medulla oblongata), thalami, the basal nuclei (caudate, putamen, globus pallidus), hippocampi, amygdalae, white matter of each hemisphere, internal capsules, Cerebellum, Corpus callosum, fornices, commissures, colliculi and their brachia, geniculate bodies, Optic chiasm, optic tracts, Mammillary body, Hypothalamus, Habenula, Tuber cinereum, Pineal body, Choroid plexus of cerebral hemisphere, Septum of telencephalon, Lamina terminalis, striae |
  | Respiratory system | Trachea, Right main bronchus proper, Left main bronchus, Thyroid cartilage, Cricoid cartilage, arytenoid, corniculate and cuneiform cartilages, Epiglottis, nasal cartilages (major alar, lateral nasal, septal) |
  | Right lung / Left lung | every segmental and lingular bronchial tree, by side. Unsided labels ("Lateral segmental bronchial tree", "Medial segmental bronchial tree") go by centroid: x < 0 is right. Parts in a lung group take that lung's side. |
  | Alimentary system | Tongue, Lip, both gingivae, sublingual and submandibular glands, Esophagus, Stomach, Duodenum, Gallbladder, Common hepatic duct, Cystic duct, Pancreas, Pancreatic duct, Pancreatic duct tree, Parenchyma of pancreas |
  | Liver | the hepatovenous segments II–IX, Caudate lobe of liver, the hepatic biliary tree tributaries, Right/Left hepatic duct, Left duct of caudate lobe of liver |
  | Small intestine | the proximal, middle and distal parts of jejunum and ileum, Ileocecal junction |
  | Large intestine | Appendix, Ascending/Transverse/Descending colon, Rectum, the three taeniae |
  | Urinary system | Right/Left kidney, Right/Left ureter, Urinary bladder, Urethra |
  | Genital system | Prostate, seminal vesicles, deferent ducts, epididymides, testes, Glans penis, Corpus cavernosum of penis, Corpus spongiosum of penis |
  | Visual system | cornea, sclera, choroid, iris, lens, vitreous body, corona ciliaris, optic part of retina, lacrimal gland, canaliculus and sac, nasolacrimal duct, the four tarsal plates (all by side) |
  | Endocrine system | Right/Left adrenal gland, Pituitary gland |
  | Thymus | Right/Left lobe of thymus |
  | (root, as a part) | Spleen |

- **Excluded by these rules:**
  - the cavities of the heart chambers, the anterior chambers of the eyeballs, the brain ventricles, Cerebral aqueduct, Central canal of spinal cord, Interventricular foramen, Interpeduncular fossa and the lacrimal lakes (spaces);
  - every optic, ciliary, ophthalmic-branch, oculomotor-branch and trochlear nerve, and the ciliary ganglia (nerves);
  - the suspensory ligaments of the lenses, the vocal, stylohyoid, thyrohyoid, cricothyroid, hyo-epiglottic and thyro-epiglottic ligaments, the thyrohyoid membranes, the conus elasticus, the raphes, the interosseous membranes, the flexor retinacula, the long plantar ligaments, the iliotibial tracts, Linea alba, the common tendinous rings, Tentorium cerebelli, Mesentery of small intestine, Mesoappendix and Transverse mesocolon (ligaments, membranes, fascia).
- **Two judgement calls**, each a ruling in the report:
  - **Eyebrow:** excluded, "facial hair: the skin layer ships hair of head and pubic hair only".
  - **External ear:** excluded only if a render shows that the skin mesh FJ2810 already covers the auricle. Otherwise claim it under the root, as a part.
- **Part fields:**
  - one part per FMA concept, kind `organ`;
  - name: the FMA label;
  - side: `sideFromName`, except in the lung groups (above);
  - `sensitive`: see Global Constraints. For the urethra, measure whether its mesh reaches more than 0.02 m below the pubic symphysis (landmark `pubicSymphysis`); if so it is sensitive. Record the ruling.
- **Region:**
  - from the group: Heart, Right and Left lung → `Thorax`; Brain and Visual system → `Head`; Liver → `Abdomen`;
  - otherwise `regionAt(partCentroid(...))`;
  - overrides fix the rest.
- **Groups:**
  - the Global Constraints organ tree, each group an FMA concept with its FMA label;
  - `collapseSingleChildGroups` runs with `keep` = every group in the table (an organ group with one part stays);
  - a part never shares its id with a group (throw, as the muscle rules do).
- **Leftovers.** Anything vascular is left unclaimed for Task 7. Any other mesh neither claimed nor excluded is listed in the report; fix it with an override or a table entry before committing.

- [ ] **Step 1: Write failing tests** on the fixture:
  - **Placement:** one case per table row and per exclusion class, using the labels above. Each case checks group, kind, side and `sensitive`.
  - **No double claims:** a bone, a muscle, an artery and the skin mesh in the fixture are not claimed.
  - **Regions:** a lung-group part is `Thorax` without a centroid lookup; an alimentary part takes `regionAt` from a fake context.
  - **Collapse:** a single-part organ group (Thymus with one lobe in the fixture) is kept.
  - **Output:** the CSVs are byte-stable.
  - **Real data** (gated): `pnpm pipeline:generate organs` produces no double assignment with any layer, and every non-vascular mesh that was unassigned before this task is now claimed or excluded, except the six concept-less meshes (FJ1450, FJ1465, FJ1656, FJ1664, FJ1665 and FJ1719: Tasks 7 and 9).
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL.
- [ ] **Step 3: Implement and generate.**
  1. Implement the rules, then run `pnpm pipeline:generate organs`.
  2. Read the generated CSVs and add overrides, each with a reason, until every part has a group and a region.
  3. Report counts: parts, groups, excluded by reason, overrides, sensitive parts.
- [ ] **Step 4:** Run `pnpm --filter pipeline test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pipeline): organ rules (body-system groups, exclusions, sensitive parts)`.

---

### Task 4: The organs layer

**Files:**
- Modify:
  - `tools/pipeline/src/build.ts` (append `'organs'` to `BUILT_LAYERS`; organ settings; the bounds gate);
  - `packages/human-body/src/core/groups.ts`, `README.md`, `ATTRIBUTION.md`;
  - `apps/web-demo/e2e/interactions.spec.ts`;
  - `apps/native-demo/App.tsx` (bundle `organs.glb`).
- Generated: `packages/human-body/src/data/organs.ts`, `assets/male/organs.glb`, `tools/pipeline/out/report.json`.
- Maybe: `tools/pipeline/curation/text-skip.csv`.

**Interfaces:**
- Consumes: Task 3's `organsRules`; Task 2's `defaultColor`.
- Produces:
  - the organs layer in `getAvailableModels()`;
  - `Groups.organs = 'FMA67498'`, `heart 'FMA7088'`, `brain 'FMA50801'`, `respiratorySystem 'FMA7158'`, `rightLung 'FMA7309'`, `leftLung 'FMA7310'`, `alimentarySystem 'FMA7152'`, `liver 'FMA7197'`, `urinarySystem 'FMA7159'`, `genitalSystem 'FMA7160'`, `visualSystem 'FMA7191'`, `endocrineSystem 'FMA9668'`.

**Rules:**
- **Budget.** Tune the organ `ratio`/`error` (weld and speck removal as for muscles, if they help) until `organs.glb` ≤ 7,500,000 bytes, which leaves room for the lungs. Record the settings.
- **Bounds gate** (carry-over, Global Constraints). Before writing, each built layer's box must lie within the skin's box grown by 0.01 m. A failure names the layer and the axis.
- **Text scan** (carry-over). List the organ parts whose synonyms or description came through an is-a hop and name a broader or different structure. Drop those Uberon nodes with `node` rows in `curation/text-skip.csv`, each with a reason. The skeleton, skin and muscles data modules must not change.

- [ ] **Step 1: Write failing e2e tests** in `interactions.spec.ts`:
  - **`organs: a tap on the heart reports a heart part`.** Organs only, `/?focus=<id of Wall of ventricle>`. The centre tap reports an id whose payload `path` contains `FMA7088`.
  - **`skin and organs: a chest tap reports a heart part, not skin`.** Skin and organs on, same focus. The centre tap reports a heart id.
  - **`organs: sensitive parts are hidden by default`.** Organs only, focus `FMA18247`. The centre tap does not report any of the Global Constraints' sensitive ids. After checking "Show genitals" it reports one of them.
- [ ] **Step 2:** Run `pnpm test:e2e`. Expected: FAIL.
- [ ] **Step 3: Build the layer.**
  1. Append the layer, add the bounds gate, run `pnpm pipeline:build`, and tune to the budget.
  2. Do the text scan.
  3. Update `Groups`; add `organs.glb` to the native demo's bundled models.
  4. Update the README: organs available; organ groups; the sensitive organ parts; organs the source lacks (thyroid gland, spec §4).
  5. Update `ATTRIBUTION.md`'s changes list (organ parts grouped by body system; meshes excluded as spaces, nerves or ligaments).
- [ ] **Step 4: Verify.**
  1. Run `pnpm --filter pipeline test`, the package tests and typecheck, and `pnpm test:e2e`.
  2. Screenshot the web demo and look at each:
     - organs alone, front and back;
     - organs with skin (default see-through);
     - organs with the skeleton.

     Check that the palette reads well: heart, liver, lungs' airways, gut and brain look different.
  3. Report bytes, triangles, chunks, parts and the catalog gzip total.
- [ ] **Step 5:** Commit `feat: organs layer`.

---

### Task 5: HuBMAP lungs — source, lobes and fit

**Files:**
- Modify: `tools/pipeline/sources.json`, `src/fetch.ts` (`SourceId` gains `'hubmap-lung-male'`).
- Create: `tools/pipeline/src/lungs/hubmap.ts` (read the GLB, merge lobes), `src/lungs/fit.ts` (pairs, similarity fit), `src/lungs/checks.ts` (inside tests and gates).
- Tests: `tools/pipeline/test/lungs-fit.test.ts`, `test/lungs-checks.test.ts`, `test/lungs-hubmap.test.ts`.

**Interfaces:**
- Consumes: `ObjMesh`, `Vec3`; the organs proposal (Task 3) for the BodyParts3D bronchial-tree parts; skeleton parts (ribs) and muscles part `FMA13295` through `readPartMeshes`.
- Produces:

```ts
// lungs/hubmap.ts
export const LOBE_NODES: Readonly<Record<string, string>>; // FMA lobe id → HuBMAP node name (Global Constraints)
export interface HubmapLung { lobes: Map<string, { mesh: ObjMesh; sourceIds: string[] }>; bronchi: Map<string, ObjMesh> } // HuBMAP's own space, metres
export function readHubmapLung(glbPath: string): Promise<HubmapLung>;
// lungs/fit.ts
export interface Similarity { scale: number; rotation: number[]; translation: Vec3 } // rotation: 3×3, row-major
export const AIRWAY_PAIRS: readonly { side: 'right' | 'left'; hubmap: string; bp3d: string }[]; // HuBMAP bronchus node ↔ BodyParts3D bronchial-tree FMA label
export function fitSimilarity(from: Vec3[], to: Vec3[]): Similarity; // least squares (Umeyama)
export function applySimilarity(m: ObjMesh, s: Similarity): ObjMesh;
// lungs/checks.ts
export function insideFraction(points: Vec3[], surfaces: ObjMesh[]): number;
export function maxPenetration(points: Vec3[], surfaces: ObjMesh[]): number; // metres; 0 when no point is inside
export interface LungCheckInput { airway: Record<'right' | 'left', Vec3[]>; ribs: Vec3[]; heart: Vec3[]; diaphragm: Vec3[] } // vertices, glTF space before the offset
export interface LungCheck { side: 'right' | 'left'; airwayInside: number; ribs: number; heart: number; diaphragm: number; pass: boolean } // inside fraction; max penetrations in metres
export function checkLungs(lobes: Map<string, ObjMesh>, input: LungCheckInput): LungCheck[];
```

**Rules:**
- **Pairs.** Each HuBMAP tertiary (segmental) bronchus node maps to the BodyParts3D segmental or lingular bronchial tree of the same segment and side, for example `VH_M_right_apical_bronchus` ↔ "Right apical segmental bronchial tree". Write the table from the two name lists; every HuBMAP segmental bronchus must have a pair.
  - Unsided BodyParts3D labels take their side by centroid (Task 3's rule).
  - BodyParts3D merges the left apical and posterior segments into one apicoposterior tree only if it has no separate "Left apical" and "Left posterior" trees. It has both, so pair them separately.
- **Fit.** Per side, fit one similarity transform from the paired centroids (each centroid is the mean of a part's or node's vertices). HuBMAP world positions come from the node hierarchy's world matrices.
- **Inside test.** Use a winding-number or ray-parity test over the union of a side's lobe surfaces. HuBMAP segment surfaces meet along shared borders, so do not assume one closed shell per lobe.
- **Penetration.** For a point inside a lung, its depth is the distance to the nearest lobe surface point.
- **Gates** (Global Constraints): at least 95% of airway points inside; ribs, heart walls and diaphragm each at most 0.005 m inside. The ribs are every skeleton part whose name contains "rib"; costal cartilages are not ribs.
- **If a gate fails after the plain fit,** you may refine:
  1. first, an iterative-closest-point pass between the two airway point sets, still a similarity transform;
  2. then a gentle smooth warp: a radial-basis displacement that pushes lung vertices out of the obstacles, with its largest displacement ≤ 0.02 m.

  If the gates still fail, stop and report BLOCKED with the numbers (spec §9.4: bring it to the user).
- **Renders.**
  - Five views of the fitted lungs inside the skeleton, heart walls and diaphragm (front, back, left, right, top) go to `docs/superpowers/renders/body-layers-C/lungs-*.png`.
  - Also render the airways inside see-through lobes, from the front.
  - Look at every image before reporting.

- [ ] **Step 1: Write failing tests:**
  - **`fitSimilarity` recovers a known transform** (scale 1.07, a 12° rotation about y, a translation) from 10 synthetic point pairs, to 1e-9.
  - **`insideFraction`:** a unit cube's interior points give 1 and exterior points 0. This holds for a cube built from 6 separate face meshes (open pieces whose union is closed).
  - **`maxPenetration`:** a point 3 mm inside a face reports 0.003.
  - **`readHubmapLung` on the real file** (gated on `.cache`):
    - exactly the 5 lobe ids;
    - each lobe's `sourceIds` lists its node's children (plus the lung-level hilum of its side for one lobe);
    - the total triangle count equals the sum of the lung surface nodes;
    - every node in `AIRWAY_PAIRS` exists.
  - **Gates on real data** (gated): each side's `LungCheck.pass` is true.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Add the source to `sources.json` (pinned). Run the fit, look at the renders, and iterate (refinement only as the rules allow).
- [ ] **Step 4:** Run `pnpm --filter pipeline test`. Expected: PASS. In the report, give each side's check numbers and the fit's scale, rotation angle and translation.
- [ ] **Step 5:** Commit `feat(pipeline): HuBMAP lung lobes fitted into the body by their airways (checked)`.

---

### Task 6: Lungs in the organs layer

**Files:**
- Modify:
  - `tools/pipeline/src/rules/organs.ts` (the lobe parts);
  - `src/layer-input.ts` and `src/build.ts` (registered parts come from the fitted lobes, not OBJs; they are not simplified; the lung gates run in the build);
  - `src/layer-catalog.ts` (`models.male` per part: `registered-mesh` for lobes);
  - `packages/human-body/src/core/types.ts` (`PartModel.method` gains `'registered-mesh'` if not already there), `src/core/attribution.ts`, `README.md`, `ATTRIBUTION.md`;
  - `apps/web-demo/e2e/interactions.spec.ts`.
- Generated: `organs.glb`, `src/data/organs.ts`, `curation/organs-parts.csv`, `report.json`.

**Interfaces:**
- Consumes: Task 5's `readHubmapLung`, `fitSimilarity`, `applySimilarity`, `checkLungs`.
- Produces: five lobe parts in the organs layer, under `FMA7309` and `FMA7310`.

**Rules:**
- **Lobe rows** in `organs-parts.csv` are kind `organ`, side by lung, region `Thorax`. Their mesh column lists the HuBMAP node names prefixed `hubmap:`, for example `hubmap:VH_M_lungs_R_upper_lobe`, so the CSV stays the single list of parts.
- **The assignment report** counts BodyParts3D meshes only. `hubmap:` ids are not source meshes.
- **The build** reads the GLB, fits, runs the gates (a failure fails the build, before writing), and gives each lobe its fitted mesh in glTF space before the layer offset. The bounds gate (Task 4) covers the lobes.
- **The lung check numbers** go in the report, under `layers.organs.lungs`.
- **Attribution string:** `attribution` names HuBMAP's lung with its licence, as the spec requires. `ATTRIBUTION.md` gets:
  - the HRA citation, from the HRA's own citation text for the v1.4 lung;
  - the creator Kristen Browne;
  - the URL and licence;
  - in the changes list: "segment surfaces merged into five lobes; moved, rotated and scaled into the BodyParts3D body by a similarity fit of the segmental airways".
- The organs GLB stays ≤ 8,000,000 bytes.

- [ ] **Step 1: Write failing tests:**
  - **Pipeline:** the organs catalog has the five lobes with `models.male.method === 'registered-mesh'` and the HuBMAP dataset; `curation/organs-parts.csv` round-trips the `hubmap:` mesh ids; a build with a forced failing lung gate (test hook) writes nothing.
  - **e2e `organs: a tap on the right lung reports a right lobe`.** Organs only, `/?focus=FMA7333`. The centre tap reports one of FMA7333, FMA7383, FMA7337.
  - **e2e `skin and organs: a chest tap left of the heart reports a lung or heart part`.** Skin and organs on, focus `FMA7370`. The centre tap reports a lung lobe or a heart part, not skin.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement, run `pnpm pipeline:build`, update the README (lungs from HuBMAP) and `ATTRIBUTION.md`.
- [ ] **Step 4: Verify.**
  1. Run all test suites, typecheck and `pnpm test:e2e`.
  2. Screenshot the web demo and look at each:
     - organs alone from the front, with the lungs around the heart;
     - organs with skeleton, where the lungs sit inside the ribs;
     - skin and organs.
  3. Report the organs GLB bytes.
- [ ] **Step 5:** Commit `feat: real lung lobes from HuBMAP in the organs layer`.

---

### Task 7: Artery and vein rules

**Files:**
- Create: `tools/pipeline/src/rules/vessels.ts` (exports `arteriesRules` and `veinsRules`); `tools/pipeline/test/fixtures/vessel-headers.json` (about 40 real header excerpts); `tools/pipeline/test/vessel-rules.test.ts`.
- Modify: `src/rules/index.ts` (register both).
- Generated: `tools/pipeline/curation/{arteries,veins}-{parts,groups,excluded}.csv`, plus overrides where needed.

**Interfaces:**
- Consumes: Task 1's context and helpers.
- Produces: `arteriesRules`, `veinsRules`.

**Rules:**
- **Claims by class** (is-a ancestry contains any of these):
  - Arteries: Artery `FMA50720`, Arborial segment of arterial tree organ `FMA86187`, Arterial trunk `FMA30313`, Segment of arterial trunk `FMA86256`, Set of arteries `FMA63812`, Arterial anastomosis `FMA3728`.
  - Veins: Venous tree `FMA50723`, Arborial segment of venous tree organ `FMA86188`, Venous trunk `FMA30314`, Set of veins `FMA279937`, Venous anastomosis `FMA3729`, Venous tree organ `FMA14284`.
- **Claims by name,** for meshes no class claims:
  - "<part> of right|left <X>" where "Right|Left <X>" is under the artery classes → arteries. Use `sidedWholeByName`; the part is grouped under that whole vessel. Example: "Insular part of right middle cerebral artery".
  - Otherwise, a label ending in "artery" or "arteries" → arteries; a label ending in "vein", "veins" or "vena cava", or containing "venous arch" or "venous network" → veins.

  Measured on the current data: about 620 artery meshes by class plus about 12 by name, and about 395 vein meshes. A mesh claimed by both layers is a build failure; fix it with a rule, not an override.
- **Kind** is `artery` or `vein`; the name is the FMA label; the side comes from `sideFromName`; `sensitive` is set when the label contains "penis".
- **Subtrees:**
  - Arteries: a part goes under `FMA45842` Pulmonary arterial tree when its ancestry contains Pulmonary artery `FMA66326` or Pulmonary arterial trunk `FMA8615`. Otherwise it goes under `FMA49894` Systemic arterial tree.
  - Veins:
    - pulmonary (`FMA49907`) when the ancestry contains Pulmonary vein `FMA66643`, Pulmonary venous tree organ `FMA49907` or Trunk of pulmonary vein `FMA8648`;
    - portal (`FMA66645`) when it contains Portal vein `FMA66645`, Trunk of portal vein `FMA14329` or Tributary of pre-hepatic portal vein `FMA50736`;
    - otherwise systemic (`FMA49895`).
- **Groups (spec §9.2: FMA's branch classes, at most four levels below the root):**
  1. Take the part's is-a chain, nearest first, up to (not including) the first *generic* class.
     - Generic: a claim class, any ancestor of one, Systemic artery `FMA66464`, Systemic vein `FMA66644`, Systemic arterial trunk `FMA49918`, Trunk of systemic vein `FMA62512`, Set of systemic veins `FMA63814`.
     - Also generic: any class labelled "Segment of systemic arterial tree", "Regional segment of arterial tree" or "Segment of …tree" in the same filler style. List each one you add, with its label, in the rules module.
  2. Reverse the chain (root first) and keep its first three classes. The part goes into the last one kept, or straight into its subtree root.
  3. A sided name-rule part ("Insular part of right middle cerebral artery") goes into a group of its whole vessel, under that vessel's own chain.
  4. Run `collapseSingleChildGroups`, keeping the layer root and the subtree roots.
- **Region:** `regionAt(partCentroid(...))`, then overrides.
- **Concept-less meshes** (carry-over). FJ1656, FJ1664, FJ1665 and FJ1719 sit at head level, and their mirror twins are arteries.
  - Inspect each. Where it is the mirror of a claimed artery mesh, join it to that artery's part (or its unsided concept, as ruling R13′ did) with `add_mesh`.
  - Otherwise leave it for Task 9's exclusion route.

  Record each decision.

- [ ] **Step 1: Write failing tests** on the fixture:
  - Left axillary artery → arteries, kind `artery`, side `left`, in a group chain under `FMA49894`.
  - Pulmonary trunk → under `FMA45842`.
  - Arch of aorta, Celiac trunk and Posterior intercostal arteries → arteries.
  - Superior vena cava, Coronary sinus and Set of perforating veins → veins, under `FMA49895`.
  - Left superior pulmonary vein and Trunk of right apical segmental vein → under `FMA49907`.
  - Trunk of left portal vein → under `FMA66645`.
  - Insular part of right middle cerebral artery → a part in group "Right middle cerebral artery".
  - Left dorsal artery of penis and Deep dorsal vein of penis → `sensitive`.
  - Hepatovenous segment II and a heart valve cusp → not claimed.
  - No group is deeper than 4 below the layer root.
  - The CSVs are byte-stable.
  - **Real data** (gated): no double assignment across all layers; every vessel mesh found unassigned before this task is claimed, except the concept-less meshes left for Task 9.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL.
- [ ] **Step 3: Implement and generate.**
  1. Implement, then run `pnpm pipeline:generate arteries` and `pnpm pipeline:generate veins`.
  2. Read the CSVs and the group trees, and add overrides with reasons until every part has a group and a region.
  3. Report counts per layer: parts, groups, sensitive parts, overrides; also the generic classes you added.
- [ ] **Step 4:** Run `pnpm --filter pipeline test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pipeline): artery and vein rules (vessel classes, branch groups, regions by position)`.

---

### Task 8: The arteries and veins layers

**Files:**
- Modify:
  - `tools/pipeline/src/build.ts` (append `'arteries'`, `'veins'` to `BUILT_LAYERS`; their settings);
  - `packages/human-body/src/core/groups.ts` (`Groups.arteries = 'FMA45840'`, `systemicArterialTree 'FMA49894'`, `pulmonaryArterialTree 'FMA45842'`, `veins 'FMA14284'`, `systemicVenousTree 'FMA49895'`, `pulmonaryVenousTree 'FMA49907'`, `portalVein 'FMA66645'`);
  - `README.md`, `ATTRIBUTION.md`;
  - `apps/web-demo/e2e/interactions.spec.ts`;
  - `apps/native-demo/App.tsx` (bundle both GLBs).
- Maybe: `tools/pipeline/curation/text-skip.csv`.
- Generated: `src/data/{arteries,veins}.ts`, `assets/male/{arteries,veins}.glb`, `report.json`.

**Rules:**
- **Budgets and settings.** Tune each layer's `ratio`/`error`, weld and specks until each GLB ≤ 5,000,000 bytes, and record them. Thin vessels must stay tubes: screenshot a hand and a brain close-up and look before accepting the settings.
- **Text scan** for both layers, as in Task 4. Small branches without a description are expected and counted.
- **The existing e2e `turning on arteries reports it unavailable and the skeleton still taps`** now uses `nervous`, which is still unavailable.

- [ ] **Step 1: Write failing e2e tests:**
  - **`arteries: a tap on the aortic arch reports it`.** Arteries only, `/?focus=FMA3768`. The centre tap reports `"id": "FMA3768"`.
  - **`veins: a tap on the inferior vena cava reports a vein`.** Veins only, focus `FMA10951`. The centre tap reports a part of kind `vein`.
  - **`all layers: everything loads and a tap answers`.** Check "All layers", wait for ready (one `onReady`), tap the centre: some part is reported, and the errors box has no `model-unavailable`.
  - **`vessels: sensitive vessels hidden by default`.** Arteries and veins only, focus `FMA20818` (Right dorsal artery of penis). The centre tap reports no sensitive vessel id until "Show genitals" is checked.
- [ ] **Step 2:** Run `pnpm test:e2e`. Expected: FAIL.
- [ ] **Step 3:** Build both layers (`pnpm pipeline:build`), tune to the budgets, do the text scan, then update `Groups`, the native demo's bundled models, the README (arteries and veins available; their groups) and `ATTRIBUTION.md`.
- [ ] **Step 4: Verify.**
  1. Run all test suites, typecheck, `pnpm test:e2e`, and the native-demo typecheck plus the expo export into the SDD workspace.
  2. Screenshot and look at each:
     - arteries alone;
     - veins alone;
     - arteries and veins with the skeleton;
     - "All layers" with default opacities.
  3. Report bytes, triangles and chunks per layer, draw calls with all six layers, the catalog gzip total, and the idle draw count (should be 0).
- [ ] **Step 5:** Commit `feat: arteries and veins layers`.

---

### Task 9: Every mesh accounted for (the `'fail'` gate)

**Files:**
- Modify: `tools/pipeline/src/layer-rules.ts` (`ASSIGNMENT_GATE = 'fail'`), `src/layer-curation.ts` (a new override kind), `curation/*-overrides.csv`, `curation/muscles-overrides.csv` (FMA46442), `README.md` of the pipeline if it documents override kinds.
- Tests: `test/layer-curation.test.ts`, `test/build.test.ts`.

**Rules:**
- **New override kind `exclude_mesh`** (carry-over): `exclude_mesh,<mesh id>,,<reason>`, in any layer's overrides file. It excludes a mesh that no part holds (a mesh some part holds is an error naming the part). It is reported like other exclusions. An unused one fails the build, as other overrides do.
- **FJ1450 and FJ1465** (copies of FJ2548 and FJ2553 that are not byte-identical) get `exclude_mesh` rows: "copy of <id>, which <layer> ships". So does any concept-less mesh Task 7 did not join to a part.
- **`ASSIGNMENT_GATE = 'fail'`.** The build fails while any mesh is unassigned. Bring the count to 0 with rules or overrides; never with a blanket exclusion.
- **FMA46442** (carry-over): one `description` row in `curation/muscles-overrides.csv` drops the hopped tendon text.

- [ ] **Step 1: Write failing tests:**
  - `exclude_mesh` on an unheld mesh excludes it;
  - `exclude_mesh` on a held mesh fails naming the part;
  - an unused `exclude_mesh` fails;
  - with the gate at `'fail'`, a toy build with one unassigned mesh fails and writes nothing;
  - real data (gated): the assignment report shows 0 unassigned, and `assigned + excluded + duplicates = 2234` meshes.
- [ ] **Step 2:** Run `pnpm --filter pipeline test`. Expected: FAIL.
- [ ] **Step 3:** Implement, add the rows, set the gate, and run `pnpm pipeline:build`.
- [ ] **Step 4:** Run `pnpm --filter pipeline test`, the package tests and `pnpm test:e2e`. Expected: PASS. `report.json` shows `gate: 'fail'` and `unassigned: 0`.
- [ ] **Step 5:** Commit `feat(pipeline): every source mesh assigned or excluded (fail gate); exclude_mesh override`.

---

### Task 10: Renderer fixes for phones (carry-over)

**Files:**
- Modify: `packages/human-body/src/scene/layer-material.ts`, `src/scene/layer-state.ts`, `src/scene/LayerModel.tsx`, `src/scene/layer-raycast.ts` (only if its state reads change), `src/scene/Scene.tsx`, and the prebuild scheduler (`prebuildPicking`).
- Tests: `test/layer-material.test.ts`, `test/layer-state.test.ts`, `test/layer-model.test.tsx`, `test/scene.test.tsx`.

**Rules:**
- **No fragment `discard` for pass membership.**
  - The vertex shader reads the part's state texel and moves vertices of parts outside the current pass outside the clip volume (`gl_Position = vec4(2.0, 2.0, 2.0, 1.0)`), so they are culled before rasterisation.
  - The part index reaches the fragment shader as a `flat` varying.
  - Hidden parts are culled the same way.
- **sRGB state texture.** The state texture stores colour bytes sRGB-encoded (three `SRGBColorSpace` on the `DataTexture`, internally `SRGB8_ALPHA8`), and alpha stays linear. The shader output must not change by more than 1/255 per channel on the existing visual-combination tests (convert their expected values).
- **See-through programs compiled at load.** After a layer mounts, compile its see-through depth and colour materials once (`gl.compile` or `compileAsync` with those meshes made visible for the call). The first x-ray or opacity change then needs no shader compile.
- **Prebuild pacing.** Without `requestIdleCallback`, steps are spaced with `setTimeout(step, 16)`, not run back to back.
- **Out of scope:** per-chunk pass flags and a depth-only pre-pass program stay for phone run 2 (note it in the carry-over record at the end).

- [ ] **Step 1: Write failing tests:**
  - the material's vertex shader source contains the culling branch, and its fragment shader has no `discard` for pass membership;
  - the state texture's `colorSpace` is sRGB and a texel for `#b5473a` holds bytes `181, 71, 58`;
  - `LayerModel` calls the compile hook once per mount with the see-through meshes;
  - with `requestIdleCallback` removed (fake timers), prebuild steps run 16 ms apart.
- [ ] **Step 2:** Run the package tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the package tests, typecheck and `pnpm test:e2e`. Screenshot "All layers" and the skeleton at opacity 0.6, and compare by eye with the Task 8 screenshots: no visible change.
- [ ] **Step 5:** Commit `perf(scene): cull out-of-pass parts in the vertex shader; sRGB state texture; compile see-through programs at load`.

---

### Task 11: Wrap-up (0.2.0)

**Files:**
- Modify:
  - `apps/native-demo/App.tsx` (mount each layer when its own GLB is ready);
  - `packages/human-body/package.json` and every place that states `0.1.0` as the package version (the pipeline writes the catalog version, so rebuild);
  - `README.md` (the `layerOpacities` signature as the `.d.ts` has it; every layer; `defaultColor`; Groups; phone run 2 instructions);
  - `ATTRIBUTION.md`;
  - `packages/human-body/test/pack.test.ts` (the tarball limit);
  - the spec's status lines (§9.7 phone runs, §9.12).
- Create: `docs/superpowers/plans/2026-12-04-body-layers-C-rulings.md` (the controller writes it from the ledger at the end; the implementer leaves it alone).

**Rules:**
- **Native demo** (carry-over): one failed download blocks only its own layer. Each layer mounts as soon as its file is ready, and the others keep working.
- **Tarball limit:** set it to the measured packed size plus 10%, rounded up to a whole MB, and not above 40 MB. Every file in the package stays under jsDelivr's 20 MB per-file limit (test it).
- **README `layerOpacities`:** document `layerOpacities(shownSystems: readonly SystemId[], systemOpacity: Record<string, unknown> | undefined)` exactly as exported.
- **Version** `0.2.0`. The catalog `version` field and `VERSION` export agree, and `createCatalog`'s version check passes.

- [ ] **Step 1: Write failing tests:**
  - `VERSION === '0.2.0'` and every layer's catalog version is `0.2.0`;
  - the pack test with the new limit, and the per-file limit;
  - a native-demo unit test, if the demo has a test setup; otherwise typecheck plus the expo export, with a manual check that one missing GLB leaves the others mounted (by temporarily renaming one in the export output).
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement, rebuild (`pnpm pipeline:build`), and update the docs.
- [ ] **Step 4: Verify.** Run every suite, `pnpm -r typecheck`, `pnpm test:e2e`, `pnpm pipeline:build` (no diff afterwards) and the expo export. Report the packed size.
- [ ] **Step 5:** Commit `chore: 0.2.0 — organs, lungs, arteries and veins; native demo mounts layers independently`.
