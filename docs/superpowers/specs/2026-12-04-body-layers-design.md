# Human Body Viewer — Phase 2: Skin, Muscles, Organs, Arteries, Veins — Design

Date: 2026-12-04 · Status: draft for user approval · Builds on
[Phase 1: Skeleton](2026-12-03-skeleton-viewer-design.md), which this document
does not repeat. Phase 1 rules (FMA IDs, props-only API, one engine, licences,
asset delivery) still hold unless a section below changes them.

## 1. Intent and why

The end product reads a person's smartwatch data, estimates their biological
age, and shows what their body looks like. Phase 1 gave app developers a
tappable 3D skeleton. Phase 2 adds the rest of the body that the product needs
to show: **skin (body surface), muscles, organs, arteries and veins**. A
developer can switch on any combination with the skeleton. Tapping any part
gives their app its full details, exactly as a bone does today.

Heart and lungs matter most to the product, because they are what a watch
measures most directly (heart rate, blood oxygen, breathing). That is why the
lungs must look like lungs (§9.4), not like the airway trees the main data
source has.

## 2. Where Phase 1 left things

- `@nirmitee/human-body` 0.1.0 on branch `feat/skeleton-package` (not yet
  merged to `main`): male skeleton, 275 catalogued parts, 268 with a mesh,
  one GLB (`assets/male/skeleton.glb`, 4.4 MB, 306k triangles).
- One mesh and one material per part; React Three Fiber on web and on
  React Native (`expo-gl`).
- `SystemId` already names `muscles`, `organs`, `skin`, `vascular`,
  `nervous`, `lymphatic`; asking for any of them today reports
  `model-unavailable`.
- Not yet done: the user's phone check of the native demo (frame rate,
  gestures); the LICENSE copyright holder; how to credit FMA. None blocks
  this phase, but the phone check matters more now (§9.7).

## 3. Goals

1. Five new layers for the male body: `skin`, `muscles`, `organs`,
   `arteries`, `veins`. Each can be shown alone or with any others and the
   skeleton.
2. Every named structure in them is a tappable part with an FMA ID, name,
   side, region, group path, description and synonyms where the sources
   have them: the same `BodyPart` shape as bones.
3. Real lung surfaces from HuBMAP, placed inside our body (§9.4).
4. The skin is split into body regions so a tap or a colour can mean
   "skin of the left forearm", not just "skin" (§9.5).
5. Developers control how see-through each layer is. By default the skin
   turns see-through when shown with other layers, so the inside is visible.
6. Everything Phase 1 offers (select, highlight, colour, hide, isolate,
   x-ray, focus, search, hierarchy) works across all layers.
7. All layers on at once stays usable on a mid-range phone (§7).
8. Both demo apps get controls for every new layer and option.
9. Neutral by default: the groin is a smooth, mannequin-like surface and
   the genitals and pubic hair are not drawn, unless the app sets
   `showGenitals` (§9.5a).

## 4. Non-goals

- Female versions of the new layers. BodyParts3D is one male body. Asking
  for `female` with a new layer reports `model-unavailable`, as today. The
  female track (Phase 1 §9.8) can later add HuBMAP's female organs.
- Nerves and the lymphatic system (`nervous`, `lymphatic` stay
  unavailable). The brain is shown in the organs layer (§9.2).
- Age variation (the `age` prop is still validated and ignored).
- Organs the source lacks: the thyroid gland. It is listed in the report
  as missing, not modelled.
- Animation (beating heart, breathing).

## 5. Anti-goals

- Lungs that look like branching trees and are called lungs.
- A full body that only runs on a desktop computer.
- Part IDs invented by us where an FMA concept exists.
- Taking 3D data, names or text from share-alike or non-commercial sources
  (Z-Anatomy, Wikipedia, NIH 3D BY-NC sets).

## 6. Decisions made

| Decision | Choice | Who |
|---|---|---|
| Layers in this phase | Skin, muscles, organs, arteries, veins | User |
| Lungs | Real lung surfaces from HuBMAP, fitted into our body | User (B) |
| How to build | Extend our own pipeline, one layer at a time (§8) | User (1) |
| Arteries and veins | Two separate layers, as the user listed them; `vascular` is removed | Claude's call |
| Skin when combined | See-through by default; app can change it | Claude's call |
| Tappable unit | One part per named FMA structure | Claude's call |
| Skin regions | Skin split into ~20 regional parts | Claude's call (§9.5) |
| Genitals | Neutral by default; one prop shows the real anatomy (§9.5a) | User (B) |
| Lung parts | Five lobes, grouped under right and left lung | Claude's call (§9.4) |
| Brain | In the organs layer | Claude's call (§9.2) |
| Rendering | Each layer drawn as one merged mesh, not one mesh per part | Claude's call (§9.7) |
| Branch | New branch `feat/body-layers` from `feat/skeleton-package` | Claude's call |
| Taps through see-through parts | Below 50% opacity counts as see-through; selected parts are drawn solid (§9.8) | Claude's call |
| Who checks generated lists and lung renders | Claude, during the build; the committed lists and report are the record the user can review | Claude's call |
| Female skeleton track | Waits for this phase, then builds in the new file format (§9.6) | Claude's call |
| Floor | One placement for all layers, from the lowest point of any layer (the skin's soles) | Claude's call |

## 7. Constraints

- **Licences.** Every new source allows commercial use with credit:
  - BodyParts3D 4.0 (DBCLS), CC BY 4.0: all layers except the lung surfaces.
  - HuBMAP Human Reference Atlas, 3D Reference Organ "Lung, Male" v1.4,
    CC BY 4.0 (creator: Kristen Browne; the HRA citation goes in
    `ATTRIBUTION.md`). Credit goes into the exported `attribution` string.
  - Uberon (CC BY 3.0) and NCI Thesaurus OBO (CC BY 4.0) for text, as in
    Phase 1.
- **Same runtime limits as Phase 1:** no Draco or meshopt (Hermes has no
  WebAssembly), `KHR_mesh_quantization` only, metres, Y-up, feet on y = 0.
- **Download size per layer** (GLB bytes, enforced by the build report like
  the skeleton's 5 MB budget):

  | Layer | Raw triangles in source | Budget |
  |---|---|---|
  | skeleton (today) | 0.62 M | 5 MB (4.4 MB used) |
  | skin | 0.22 M | 2 MB |
  | muscles | ~1.9 M | 8 MB |
  | organs (incl. lungs) | ~1.5 M (estimate) | 8 MB |
  | arteries | 0.74 M | 5 MB |
  | veins | 0.79 M | 5 MB |

  All layers together are about 33 MB and ~2 M triangles after
  simplification. A layer downloads only when it is switched on.
- **CDN limits.** The default delivery is jsDelivr from the npm package;
  the builder confirms its per-file and per-package limits (believed to be
  20 MB per file and 150 MB per package) and keeps every file under them.
- **Performance targets** (goals, not gates, as in Phase 1): skeleton plus
  any one layer at 60 fps, all layers at ≥ 30 fps, tap-to-event under
  100 ms, on a mid-range phone (iPhone 12 / Pixel 6a class).
- **Catalog size.** Part data ships as synchronous typed modules (Phase 1
  §9.4). With ~2,000 parts the catalog grows about 8×. Budget: ≤ 350 KB
  gzipped for all catalog data, measured in the build report. If it goes
  over, stop and bring it to the user: the fix (loading descriptions
  lazily) would change the API.

## 8. Approaches considered

1. **Extend our own pipeline, one layer at a time.** Same source and tools as
   the skeleton. A script proposes parts and groups from FMA; a person
   reviews only the exceptions. Each layer is its own file. Lungs from
   HuBMAP. Most work, but every layer uses the same IDs and data shape, and
   the licence stays "free with credit". **Chosen by the user.**
2. **Start from Z-Anatomy**, a free full-body atlas built on the same
   BodyParts3D body. Faster start, but CC BY-SA 4.0: shipped 3D files would
   have to carry the share-alike licence. Its names are not FMA IDs, so taps
   would not match the skeleton's data.
3. Dropped: one combined file for everything (too heavy for phones); buying
   a commercial model (cost, licence limits, not owned).

## 9. The design

### 9.1 What the source has (measured from the BodyParts3D 4.0 is-a archive)

| Layer | What BodyParts3D has |
|---|---|
| skin | One whole-body skin mesh (203k triangles), head hair, pubic hair |
| muscles | ~330 muscle meshes plus tendons, aponeuroses and separate muscle heads |
| organs | Heart (atrial walls, ventricle wall, valves, papillary muscles), brain (~80 parts), liver (8 segments plus the caudate lobe), stomach, duodenum, jejunum, ileum, colon, pancreas, spleen, gallbladder, kidneys, ureters, bladder, adrenal glands, pituitary gland, oesophagus, trachea, bronchial trees, prostate, testes, penis, eyes |
| arteries | ~560 meshes, from the aorta down to small brain and coronary branches |
| veins | ~340 meshes, including the portal and pulmonary veins |
| missing | Lung surfaces (only airways and lung vessels), thyroid gland |

Some named structures come as several meshes (a branch split in pieces).
They become one part with several source meshes, as in Phase 1.
Byte-identical duplicate meshes (like the hyoid in Phase 1) are found
automatically, dropped, and listed in the report.

**Assignment rules** (by what the tissue is, not where it sits):
- Arteries go to `arteries` and veins to `veins` wherever they are: the
  coronary arteries, the pulmonary vessels inside the lungs, and the
  hepatic vessels all go there.
- Parts of an organ go to `organs`: the heart's walls, valves and
  papillary muscles; the bronchial trees.
- Skeletal muscles, their heads, tendons and aponeuroses go to `muscles`.
- **Excluded:**
  - anatomical spaces and cavities (e.g. "Cavity of left ventricle",
    "Anterior chamber of eyeball"): they are spaces, not tissue;
  - ligaments, fascia and joint capsules;
  - nerves and lymph nodes.

  Every BodyParts3D mesh is either assigned to exactly one layer or listed
  in the report as excluded, with a reason. The build fails on any mesh
  that is neither.

### 9.2 IDs, kinds, groups

```ts
type SystemId = 'skeleton' | 'skin' | 'muscles' | 'organs' | 'arteries' | 'veins'
              | 'nervous' | 'lymphatic';          // 'vascular' removed; last two still have no geometry

interface BodyPart {                               // unchanged except:
  kind: 'bone' | 'cartilage' | 'disc' | 'tooth'    // skeleton
      | 'skin' | 'hair'                            // skin
      | 'muscle' | 'tendon'                        // muscles (aponeuroses count as tendon)
      | 'organ'                                    // organs (an organ or a part of one)
      | 'artery' | 'vein';
  region: string;                                  // see below
  sensitive?: true;                                // new: genital parts and pubic hair (§9.5a)
}
interface PartModel {
  method: 'source-mesh' | 'ct-segmentation' | 'template-fit'
        | 'registered-mesh';                       // new: another body's mesh moved and scaled into ours (lungs)
}
```

- **Group IDs.** As in Phase 1, groups are FMA concepts and belong to one
  layer. Each layer has an FMA root:
  - Skin (FMA7163)
  - Musculature (FMA32558)
  - Systemic arterial tree (FMA49894) plus Pulmonary arterial tree
    (FMA45842) under the arteries root
  - the venous tree for veins
  - for organs, a root the builder picks from FMA, documented in the
    report.

  The builder picks the exact roots for arteries, veins and organs within
  this rule.
- **Group trees.**
  - **Muscles** follow FMA's is-a classes, which are already regional
    (Muscle of lower limb → Muscle of thigh → Muscle of posterior
    compartment of thigh → Right biceps femoris). These classes have no
    side, so muscle groups contain both sides; apps filter by `side`. A
    muscle with separately modelled heads becomes a group whose parts are
    the heads.
  - **Arteries and veins** follow FMA's branch classes (Branch of external
    iliac artery → Right femoral artery), cut to at most four levels below
    the root.
  - **Organs** are grouped by body system: respiratory (FMA7158),
    alimentary (FMA7152), urinary (FMA7159), genital (FMA7160), visual
    (FMA7191) and endocrine (FMA9668: adrenal glands, pituitary gland). Where a system's FMA concept would be the root of a future
    layer (cardiovascular, nervous, lymphatic), the organ itself is the
    group instead: Heart (FMA7088), Brain (FMA50801). This way no group ID
    has to move when the nerves layer arrives. The spleen and the pancreas
    are placed by the builder within this rule.
  - **Skin** is covered in §9.5.
- **Regions.** New layers use body regions: Head, Neck, Thorax, Abdomen,
  Pelvis, Back, Upper limb, Lower limb. Regions come from the FMA
  hierarchy where it says (e.g. "Muscle of thigh" → Lower limb). Otherwise
  they come from where the part sits relative to skeleton landmarks. The
  skeleton keeps its Phase 1 regions.
- **Typed constants.** `Groups` gains the layer roots and the main organ
  and organ-system groups (e.g. `Groups.heart`, `Groups.rightLung`,
  `Groups.musculature`).

### 9.3 Building the part lists

The skeleton's 275 rows were reviewed by hand. About 1,700 more meshes are
too many to review row by row, so:

- **Who reviews.** Claude reviews the exceptions and the lung renders
  during the build; there is no stop for the user after each layer. The
  committed lists and the report are the record the user can check at any
  time.
- **Rules in code** turn FMA data into proposed parts, groups, kinds, sides
  and regions per layer, using the assignment rules in §9.1.
- **A hand-edited overrides file per layer** fixes what the rules get
  wrong: names, a group, a region, an exclusion.
- **The full generated list** (one CSV per layer, the same columns as the
  skeleton's) is committed, so every change shows up in review. The build
  regenerates it and fails if the committed copy is stale.
- **The build report** lists, per layer:
  - counts: parts, meshes, triangles, bytes;
  - the excluded meshes, with reasons;
  - the parts without a description;
  - the overrides used.

  The skeleton keeps its hand-curated CSVs unchanged.
- **Data source.** The FMA index the pipeline builds today keeps only is-a
  links. If organ membership needs part-of links, the builder adds them
  from `fma.owl` or uses BodyParts3D's own part-of tables
  (`partof_element_parts.txt`).

### 9.4 Lungs from HuBMAP

**Source.**
- HRA 3D Reference Organ "Lung, Male" v1.4, `3d-vh-m-lung.glb`: 10.9 MB,
  225k triangles. It is pinned by checksum like the other sources.
- It holds 18 bronchopulmonary segment surfaces and hilum pieces (about
  1k triangles each), plus bronchi and their cartilage.

**What we use.** Only the lung surfaces, merged into the five lobes:
- right lung (FMA7309): upper lobe FMA7333, middle lobe FMA7383, lower
  lobe FMA7337;
- left lung (FMA7310): upper lobe FMA7370, lower lobe FMA7371.

Both lungs sit under the respiratory group. HuBMAP's bronchi are not used:
BodyParts3D's airways are, because they are already in our body. Each lobe
lists its source node names in `sourceIds`.

**Placement.** HuBMAP's lungs come from a different man (the Visible Human
Male), so they must be fitted:
1. **Match.** Both models name the same 18 segmental airways. Fit one
   similarity transform per side (rotate, uniform scale, move) that best
   matches HuBMAP's segmental bronchi to BodyParts3D's segmental bronchial
   trees.
2. **Check automatically.**
   - The lungs enclose at least 95% of the airway-tree points on their
     side.
   - The lungs cross the inside of the rib cage by no more than 5 mm.
   - They overlap the heart wall by no more than 5 mm.
   - They stay above the diaphragm.
3. **Check by eye.** Renders from the five standard views go into the
   report.
4. **If the checks fail,** allow a gentle smooth warp on top of the fit
   (builder's choice of method, licence permitting). If it still fails,
   stop and bring it to the user.

The lungs' `PartModel` is `{ dataset: 'HuBMAP VH_M Lung v1.4', method:
'registered-mesh', licence: 'CC BY 4.0' }`. The fitting goes into
`ATTRIBUTION.md` as a change made to the data.

### 9.5 Skin regions

BodyParts3D's skin is one mesh. It is cut into about 20 regional parts,
each an FMA "Skin of …" concept:
- head (FMA12166) and neck (FMA23021);
- the trunk, front and back;
- each arm, forearm, hand, thigh, leg and foot, per side (e.g. skin of
  right thigh FMA37791).

**Cutting rule.** The cut planes are placed at joints found from the
skeleton (neck, shoulders, elbows, wrists, hips, knees, ankles), so a
region's edge sits where a person expects it. The pieces fit edge to edge,
so the skin still looks like one surface. Head hair (FMA54241) and pubic
hair (FMA54319) are separate parts of kind `hair`. Head hair is visible by
default; pubic hair follows §9.5a.

### 9.5a Neutral by default (user's choice B)

The source is a full male scan, so the skin and organs include the
external genitals. A consumer health app should not show them unless it
chooses to.

- **New prop `showGenitals?: boolean`, default `false`.**
- **When false:**
  - The skin region around the groin is drawn from a **neutral variant**:
    the same region with the genitals removed and the hole filled with a
    smooth, mannequin-like surface. It keeps the region's part ID, so
    taps and colours behave the same.
  - Parts marked `sensitive` are not drawn and cannot be tapped, whatever
    the other props say. These are:
    - the external genital organs (glans penis, corpora cavernosa and
      spongiosum, testes);
    - the vessels of the penis;
    - pubic hair.
  - The prostate and other internal organs are drawn as usual.
- **When true:** the real skin region and the sensitive parts are drawn
  like any other part.
- **Data API.** Sensitive parts are still listed and searchable, with
  `sensitive: true`, so apps can filter them out of their own lists.
- **Build.** Both skin variants ship in `skin.glb`. Two things are the
  builder's choice:
  - how to fill the neutral surface (e.g. cut, fill the hole, smooth),
    using a tool whose licence allows commercial use of its outputs;
  - which FMA skin concept names the groin region.

  The report includes renders of the neutral groin for Claude's review.

**Grouping.** Groups follow FMA where concepts exist (Skin of trunk
FMA12167, skin of each limb); the exact list is the builder's, within
the FMA rule.

### 9.6 Assets

- **One GLB per layer:** `assets/male/{skin,muscles,organs,arteries,
  veins}.glb`, next to `skeleton.glb`. The skeleton GLB is rebuilt in the
  new format (below).
- **Format change.** Each layer's parts are merged at build time into one
  mesh, or a few if one would overflow 16-bit indices or the quantisation
  range. Each vertex carries its part's index. A table in the node's
  `extras` maps index to FMA ID and gives each part's bounding box (for
  `focus`). The asset format is internal; apps never parse it.
  Each layer's mesh is split into chunks of at most 65,535 vertices
  (whole parts packed in table order), so indices stay 16-bit: about a
  quarter smaller than one chunk with 32-bit indices.
- **One placement for all layers.** Every layer uses the same
  mm-to-metres transform, with the floor at the lowest point of any layer
  (the skin's soles), so nothing sinks below y = 0. The skeleton rises by
  about the thickness of the sole compared with 0.1.0.
- **Simplification.** meshoptimizer, as today, with the limits tuned per
  layer to meet the §7 budgets. Thin vessels and smooth skin can be
  simplified harder than bones. Tuned settings go in the report.

### 9.7 Rendering many parts

Phase 1 draws each part as its own mesh with its own material: about 270
draw calls. All layers would be about 2,200. On `expo-gl` every draw
costs many calls between JavaScript and native, so that many would be far
too slow on a phone. Each layer is therefore drawn as its merged mesh:

- **Look per part.** A small lookup texture, one texel per part, holds its
  colour (base, `partColors`, selection or highlight tint) and its state
  (visible, hidden, see-through). The layer's material reads it in the
  shader, which is injected into `MeshStandardMaterial`. Changing a prop
  rewrites texels, not materials.
- **See-through parts.** The layer is drawn from the same geometry in up
  to three passes:
  1. an opaque pass that skips see-through parts;
  2. a depth-only pre-pass (no colour) of the see-through parts, which
     leaves each pixel with the depth of the layer's nearest see-through
     surface;
  3. a translucent colour pass of the see-through parts (no depth write,
     depth test "less or equal"), so only that nearest surface blends
     over what lies behind it.

  Without the pre-pass, overlapping see-through parts of one layer blend
  in the order they sit in the merged mesh (part index order), not by
  depth. That looks wrong at opacities of about 0.5–0.99, where a farther
  part can show over a nearer one. Opaque layers draw before see-through
  ones, and see-through layers draw from the inside out (skin last), each
  with its pre-pass and colour pass together, so one layer's pre-pass
  never hides a see-through layer beneath it.

  *Status: the pre-pass and the inside-out order are implemented (Plan B
  Task 4). A pass draws only while some part of the layer is in it (Plan B
  final review): one draw call per chunk for a fully opaque layer, two for a
  fully see-through one, three when it has both. A layer's pre-pass and colour pass
  take render orders 1 + 2·rank and 2 + 2·rank, where rank is its place in
  `SEE_THROUGH_ORDER` (skeleton, organs, arteries, veins, nervous,
  lymphatic, muscles, skin); opaque meshes keep 0. The pre-pass shares the colour
  pass's shader program, so both compute the same depth for a surface.*
- **Taps and hover** map the hit triangle to its part through the vertex
  part index. Phase 1's rules still apply:
  - an opaque part beats a see-through one;
  - hidden parts are never hit;
  - a drag is not a tap.

  The builder chooses between a bounding-volume tree (`three-mesh-bvh`,
  plain JavaScript) and GPU picking, to meet the 100 ms tap target. Hover
  on web must stay smooth.
- **Render on demand.** Frames are drawn only when something changes (a
  prop, the camera, a load), not 60 times a second, to save phone battery.
  (Phase 1 deferred this until the phone numbers came in. With layers this
  heavy it is worth doing now.)
- **The skeleton moves to this same renderer.** All Phase 1 behaviour and
  tests must still pass.
- **Measuring.** The demos show frame time with any set of layers on. Two
  phone runs decide whether a lighter mobile model is needed (the Phase 1
  fallback ladder: less detail first, then faster picking, then back to
  the user before any engine change):
  - after the renderer rework (skeleton only);
  - after the last layer (all layers).

  The user's phone check gates nothing, but it decides those settings.

  *Status: all six layers are built and the renderer has its phone fixes (vertex-shader culling of out-of-pass
  parts, an sRGB state texture, see-through programs compiled at load). Run 1 (skeleton only) is the user's; run 2
  (all six layers) waits for the user's phone: frame time with all six layers, the first x-ray toggle, colours on
  `expo-gl`, and iOS Safari web performance (flat varyings on Metal-backed WebGL). Per-chunk pass flags and a
  depth-only pre-pass program wait for those numbers. The checklist is in the README ("Phone check").*

### 9.8 API changes

```tsx
<HumanBody
  systems={['skeleton', 'organs', 'skin']}    // any combination of the six layers
  systemOpacity={{ skin: 0.3 }}               // new: 0–1 per layer; out-of-range values are clamped (dev warning)
  showGenitals={false}                        // new: default false, neutral groin (§9.5a)
  ...                                         // every Phase 1 prop unchanged
/>
```

- **`systemOpacity` default.** The skin is 0.3 when shown with any other
  layer, and 1 when shown alone; every other layer is 1. An explicit value
  always wins.
- **Opacity and taps.** A part drawn below 50% opacity (from
  `systemOpacity` or `xray`) counts as see-through for taps; at 50% or
  more it counts as solid. Phase 1's rule then applies: the nearest solid
  part wins, else the nearest see-through one. So tapping the chest with
  skin (0.3) and organs on reports the heart or a lung, and tapping where
  nothing is behind the skin reports the skin region. Selected and
  highlighted parts are drawn solid in any layer (as `xray` already does),
  so they always count as solid. (Claude's call, from the builder check.)
- **`xray`** keeps its Phase 1 meaning across all layers: everything not
  selected or highlighted becomes see-through.
- **Cross-layer props.** Selection, highlight, colour, hide, isolate,
  `focus` and the data API work across layers with no change. Group IDs
  expand to their parts in any layer.
- **New layers and sex.** `getAvailableModels()` lists the new male
  layers. `female` with a new layer reports `model-unavailable`.
- **Breaking.** `'vascular'` is no longer a `SystemId`; untyped code
  passing it gets `unknown-system`. The kind union grows. The package goes
  to 0.2.0; it is unpublished, so nothing outside this repo breaks.
- **Default colours.** Each kind has a default colour (muscle red-brown,
  artery red, vein blue, skin a neutral skin tone). Organs get per-organ
  defaults (heart, liver, lungs, brain, gut, kidneys look different); the
  builder picks the palette. The pipeline ships it with the part data.

### 9.9 Text

- **Sources.** Same as Phase 1: an NCI Thesaurus description through
  Uberon, Uberon's own definition as fallback, up to 3 is-a hops for sided
  or split concepts, and Uberon synonyms.
- **Fix first.** The Phase 1 filter for machine-generated Uberon text
  (`GENERATED_SENTENCE` in `tools/pipeline/src/text.ts`) also rejects some
  human-written definitions. It is fixed first, because muscles and organs
  hit it far more often.
- **Gaps.** Small vessel branches will often have no description. That is
  allowed (the field is optional) and counted in the report. Text is never
  invented.

### 9.10 Demo apps

Both demos get:
- a checkbox per layer;
- an "all layers" toggle;
- an opacity slider per layer;
- the existing selection, colour, hide, isolate and x-ray controls, now
  working across layers.

The native demo's frame-time display stays, so the user can report numbers.

### 9.11 Testing and checks

- **Pipeline unit tests:**
  - assignment rules, with real excerpts as fixtures as in Phase 1;
  - duplicate detection;
  - the overrides file;
  - skin cutting (each skin triangle lands in exactly one region);
  - the lung-fit checks;
  - catalog size budget.
- **Build report gates:**
  - every mesh assigned once or excluded with a reason;
  - per-layer byte budgets;
  - the catalog budget;
  - the lung checks;
  - height and bounds still match the skeleton.
- **Package unit tests:**
  - `systemOpacity` defaults, explicit values and clamping;
  - tap rules across layers (opaque beats see-through, skin passes taps
    through);
  - the lookup-texture state for every Phase 1 visual combination;
  - expanding groups across layers.
- **Web demo end-to-end (Playwright):**
  - all four Phase 1 tests pass unchanged on the new renderer;
  - tap a known muscle and get its payload;
  - tap the chest with skin and organs on and get a heart or lung part,
    not skin;
  - hide a muscle group and taps fall through to bone;
  - with default props, a tap on the groin reports the skin region, and no
    sensitive part is drawn; with `showGenitals` on, the sensitive parts
    are drawn and tappable.
- **Phones:** the user's runs, as in §9.7.

### 9.12 Order of work

Each step ends working, tested and shown in the demos before the next
starts:

1. **Renderer rework.** Merged layers, the lookup texture, picking and
   render on demand, applied to the skeleton alone. Phase 1 tests pass.
   Phone run 1.
2. **Shared plumbing.** The multi-layer pipeline (rules, overrides,
   report, duplicates), the text fix, the `SystemId` and kind changes, and
   `systemOpacity`.
3. **Skin:** regions, hair, and the neutral groin with `showGenitals`.
4. **Muscles.**
5. **Organs** from BodyParts3D.
6. **Lungs** from HuBMAP.
7. **Arteries and veins.**
8. **Wrap-up:** attribution, README, version 0.2.0, phone run 2.

*Status: steps 1 to 8 are built on `feat/organs-and-vessels` (version 0.2.0, the assignment gate is `'fail'`, the
native demo mounts each layer when its own file is ready). Phone run 2 is the user's and still pending (§9.7);
nothing is published.*

## 10. Left to the builder

- **Organs:** the exact FMA roots for the arteries, veins and organs
  layers, and where the spleen and pancreas sit.
- **Skin:** the exact regions and their cut planes.
- **Simplification:** the settings per layer, within the budgets.
- **Picking:** a bounding-volume tree or GPU picking.
- **Colours:** the default palette per kind and per organ.
- **Lungs:** the warp method, only if one is needed.
- **Neutral groin:** how to build the surface, within §9.5a.
- **Muscles:** how far the muscle group tree goes before it stops
  (depth), as long as each level is an FMA concept.
- **Demos:** the layout of the new controls.

## 11. Carried over from Phase 1 (unchanged, still the user's)

- Phone check of the native demo (now covers §9.7).
- LICENSE copyright holder; how or whether to credit FMA.
- Whether to merge `feat/skeleton-package` into `main`; this phase
  branches from it either way.
- The female skeleton track waits for this phase, then builds in the new
  file format; female versions of these layers come after it.
