# Attribution

`@nirmitee/human-body` contains data from the sources below. Their licences allow commercial use but require
attribution, and that duty passes to anything you build with this package. Show the exported `attribution`
string somewhere in your app where users can find it (an About screen, a footer or a credits page):

```ts
import { attribution } from '@nirmitee/human-body';
// "Anatomy models adapted from BodyParts3D (© The Database Center for Life Science, CC BY 4.0; its male parts also
//  fitted to the female body) and, for the male lungs, the HuBMAP Human Reference Atlas, 3D Reference Organ for
//  Lung, Male v1.4 (Kristen Browne and Heidi Schlehlein, CC BY 4.0); the female skeleton, skin, lungs, reproductive
//  organs and mammary glands from the HuBMAP Human Reference Atlas, 3D Reference Organ Set for United, Female v1.10
//  (Kristen Browne and Heidi Schlehlein, CC BY 4.0), the Visible Human Female CT (also the source of the gluteal
//  muscles, Courtesy of the U.S. National Library of Medicine; the Library does not endorse this package) and, as a
//  build tool only, TotalSegmentator (Apache-2.0); the spinal cord and palatine tonsils of both bodies from the
//  HuBMAP Human Reference Atlas, 3D Reference Organs for Spinal Cord, Male and Female v1.1, and for Palatine Tonsil,
//  Male and Female v1.2 (Kristen Browne and Heidi Schlehlein, CC BY 4.0); most of the nerves and all the lymphatic
//  vessels and lymph nodes drawn for this package (Nirmitee, CC BY 4.0), illustrative and not from a scan; definitions
//  from Uberon (CC BY 3.0) and NCI Thesaurus OBO Edition (CC BY 4.0). Changes and licences:
//  https://cdn.jsdelivr.net/npm/@nirmitee/human-body@<version>/ATTRIBUTION.md"
```

The package's own code is MIT-licensed. The data keeps the licences listed here.

## BodyParts3D: the 3D model

- **What:** the meshes in `assets/male/young/skeleton.glb`, `assets/male/young/skin.glb`, `assets/male/young/muscles.glb`, `assets/male/young/organs.glb`,
  `assets/male/young/arteries.glb` and `assets/male/young/veins.glb`
  (all but the five lung lobes, which are HuBMAP's: see below), 33 nerves and ganglia round the eyes in
  `assets/male/young/nervous.glb`, and the part names and part-to-mesh mapping in the
  catalog (`src/data/skeleton.ts`, `src/data/skin.ts`, `src/data/muscles.ts`, `src/data/organs.ts`,
  `src/data/arteries.ts`, `src/data/veins.ts` and `src/data/nervous.ts`, built to `lib/module/data/`). Also the 207 male template bones
  fitted to the female CT in `assets/female/young/skeleton.glb` (the skull bones, teeth, hyoid, ribs, costal cartilages,
  clavicles, scapulae and humeri, forearms and hands, and feet), the skin of the feet in `assets/female/young/skin.glb`, and
  the 1,299 male parts carried onto her body in `assets/female/young/muscles.glb`, `organs.glb`, `arteries.glb`, `veins.glb` and
  `nervous.glb`
  (see [the female skeleton](#the-female-skeleton-hubmap-the-visible-human-female-ct-and-bodyparts3d-templates)).
- **Source:** BodyParts3D 4.0, the is-a tree OBJ files (`isa_BP3D_4.0_obj_99.zip`).
- **Credit, in the form the licensor asks for:** "BodyParts3D, © The Database Center for Life Science licensed
  under CC Attribution 4.0 International".
- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0).
  - Licence terms for this database: https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html
  - Dataset: https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html
  - Licence text: https://creativecommons.org/licenses/by/4.0/
- **Publication:** Mitsuhashi N, et al. BodyParts3D: 3D structure database for anatomical concepts. *Nucleic
  Acids Research* 37 (Database issue), D782–D785 (2009). doi:10.1093/nar/gkn613
  (https://doi.org/10.1093/nar/gkn613).

**Changes made to the data.** CC BY 4.0 asks that adaptations be indicated. The model is an adaptation of
BodyParts3D, changed as follows:

1. **Units and axes.** Millimetres with Z up became metres with Y up: (x, y, z) mm → (x, z, −y) / 1000 m.
2. **Placement.** The body is centred on x = 0 and z = 0 with the soles of the feet on the floor (y = 0). The
   placement is taken from the skeleton together with the whole-body skin mesh (FJ2810), whose soles are lowest.
3. **Simplification.** Each part was simplified with meshoptimizer, at most 0.2% error relative to the part's
   size for the skeleton, 0.1% for the skin, 0.3% for the muscles and 0.2% for the organs, the arteries, the veins and the nerves. The skin's parts kept their borders, so
   they still meet edge to edge. Before that, each muscle mesh was welded: BodyParts3D gives a vertex one copy
   per normal along creases, and copies whose normals lie within 60° of each other were merged into one vertex
   with their mean normal, so the muscles are shaded smooth across gentle creases; sharper folds stay sharp.
4. **Quantisation and compression.** Positions are stored as 16-bit integers and normals as 8-bit integers
   (`KHR_mesh_quantization`). The triangles and vertices of each part were then put in an order that compresses well, and
   the files compressed without further loss (`EXT_meshopt_compression`). This holds for every model in the package,
   whatever its source.
5. **Merged meshes.** Where BodyParts3D has several meshes for one part, they were merged into one part. All the
   parts of a layer (the skeleton, the skin, the muscles, the organs, the arteries, the veins) were then merged into one mesh per layer, stored in
   chunks of at most 65,535 vertices, each vertex tagged with its part's index.
6. **Curated grouping.** Meshes were selected and arranged into a curated skeleton hierarchy (skull, vertebral
   column, limbs, hands, feet and so on), keyed by FMA IDs, with a side, region and kind for every part.
7. **One duplicate removed.** Mesh FJ2772 (hyoid bone), a byte-identical duplicate of FJ3201, was dropped.
8. **Skin cut into regions.** BodyParts3D's skin is one mesh (FJ2810). This package's build pipeline cut it into
   19 regional parts, each an FMA "Skin of …" concept (head, neck, anterior chest, abdomen, back, pelvis,
   buttock, and each side's arm, forearm, hand, thigh, leg and foot), at planes placed at the joints of the
   skeleton. The skin of the male external genitalia was cut out as a part of its own. The pieces were grouped
   under FMA's skin concepts (skin of trunk, skin of each limb); hair of head (FJ2813) and pubic hair (FJ2815)
   are parts of their own, under Hair.
9. **Genital area replaced by a smoothed surface in the default model.** The build pipeline also filled the
   hole left by the genital skin with a new, smoothed surface (a neutral, mannequin-like groin), shipped in
   `skin.glb` as a stand-in for Skin of pelvis. The viewer draws it unless the app sets `showGenitals`. The
   real genital skin and the pubic hair still ship, unchanged apart from the steps above, as parts marked
   `sensitive`, drawn only when `showGenitals` is true.
10. **Muscles selected and grouped.** The muscle layer's meshes were chosen by their FMA classes (muscles, their
    heads and parts, tendons and aponeuroses, muscle sets and segments) and grouped under FMA's classes of
    muscles. Six ligament meshes and six mirrored copies that duplicate other meshes were left out. Four meshes
    whose side BodyParts3D labels the wrong way round (the flexor pollicis brevis and the middle pharyngeal
    constrictor) were given to the part on the side where they lie. Eleven right-side meshes that BodyParts3D
    gives no concept of their own were joined to their left mirror's concept, which FMA names for both sides.
11. **Specks removed from the muscles.** Seventy tiny disconnected pieces (2 to 34 triangles, under 1.3 mm
    across) lying 9 mm to 11 cm from the rest of their muscle were removed from nine muscle meshes.
12. **Two labels corrected and one description dropped.**
    - Part FMA258850 was renamed from "Right intermediate tendon" to "Intermediate tendon of right digastric":
      the source label names no muscle.
    - Group FMA323234 was renamed from "Extensor carpi radiali muscle" to "Extensor carpi radialis muscle":
      the FMA label has a typo.
    - Part FMA258850 ships with no description. It would otherwise take NCIt's definition of tendon, through
      Uberon's *tendon*: "A band of fibrous connective tissue that joins bone to muscle." This tendon joins the
      digastric's two bellies, not bone to muscle.
13. **Organs selected and grouped.** The organ layer's meshes were chosen by their FMA classes and names and grouped
    by body system (heart, brain, respiratory system with each lung's segmental bronchial trees, alimentary system
    with the liver, small intestine and large intestine, urinary, genital, visual and endocrine systems, thymus),
    keyed by FMA IDs; the spleen and the external ear are parts directly under the root. Fifty-eight meshes were
    left out: 17 anatomical spaces and cavities, 40 ligaments, membranes and fasciae, and the eyebrow. The 36 meshes of
    nerves and ganglia are in the nervous layer (item 15). One part per FMA concept holds its meshes; the heart's parts all have side `midline`, since "right
    ventricle" names a chamber, not a side of the body.
    - Rulings: the urethra, both epididymides and both deferent ducts are marked `sensitive` (the urethra's mesh runs
      into the penis; the epididymides and the deferent ducts lie in or descend into the scrotum with the testes); the external ear ships as an organ because the skin
      mesh has no auricle; the eyebrow is left out because the skin layer ships hair of head and pubic hair only.
    - The duodenum is grouped under the small intestine.
    - Mesh FJ1825 (labelled Stria terminalis, with no side) lies on the right of the midline and is the Right stria
      terminalis (FMA72939); FJ1735 and FJ1736 (brachia of the superior colliculi) were labelled with the wrong side
      and were moved to the other side's part.
    - Uberon text that reached an organ part through is-a hops and named a broader structure was dropped: "organ
      part", "organ subunit", "respiratory tube" and "anatomical structure".
14. **Arteries and veins selected and grouped.** The arteries layer holds 426 parts in 166 groups, the veins layer 219
    parts in 77 groups (the uterine arteries and veins are the female body's alone), each under a root FMA concept ("Arterial tree organ" and "Venous tree organ"); the arteries
    split into the systemic and pulmonary arterial trees, the veins into the systemic and pulmonary venous trees and
    the portal vein. The meshes were chosen by their FMA classes (arteries and veins and their branches, tributaries,
    trunks and sets), with a few more by their labels, and grouped under the FMA classes of the vessel's branch, at
    most four levels deep below a tree's root. Every vessel mesh is kept except three byte-identical duplicates (FJ2013, FJ2386 and FJ2394),
    which are three arteries' copies of other meshes. A vessel's side is the
    side its FMA name gives; for vessels named after an organ's side (coronary, hepatic, portal and gastric vessels)
    that is the organ's side, not a side of the body.
    - Rulings: the ten vessels whose label names the penis or a testis (the dorsal arteries and the deep and
      superficial dorsal veins of the penis, and the testicular arteries and veins) are marked `sensitive`.
    - **Label fixes.** Meshes FJ2041 and FJ2044, which BodyParts3D labels Right anterior segmental artery (a lung
      artery, FMA8620), lie at the right kidney, beside its other segmental branches, and are filed under the Anterior
      superior and Anterior inferior segmental branch of right renal artery (FMA86342 and FMA86344). Meshes FJ3589
      and FJ3493 (labelled Right and Left ascending lumbar vein) were labelled with the wrong side and were moved to
      the other side's part, and so was FJ2190 (labelled Right fibular vein), which lies in the left thigh and
      mirrors a perforating vein, so it is filed under the Set of perforating veins.
    - Four meshes that BodyParts3D gives no concept (FJ1656, FJ1664, FJ1665 and FJ1719), each the mirror image of a
      claimed mesh, joined the part of that mirror's concept.
15. **Nerves round the eyes selected.** BodyParts3D has nerves in the orbits alone. Its 36 meshes of nerves and ganglia
    there are 33 parts of the nervous layer, under the cranial nerves, simplified as the vessels are. The brain's own
    tracts, with the optic chiasm, stay in the organs layer. The rest of the nervous layer is not BodyParts3D's: see
    [the spinal cords](#hubmap-human-reference-atlas-the-spinal-cords-and-palatine-tonsils) and
    [the drawn parts](#drawn-for-this-package-most-nerves-the-lymph-vessels-and-the-lymph-nodes).

The Database Center for Life Science does not endorse this package or any use of it.

## The female skeleton: HuBMAP, the Visible Human Female CT and BodyParts3D templates

- **What:** the meshes in `assets/female/young/skeleton.glb` (270 parts), and the `models.female` entries of the skeleton
  catalog (`src/data/skeleton.ts`).
- **How it is assembled.** Her own geometry is the spine, discs, sacrum, coccyx, sternum and manubrium
  (HuBMAP's reference organs, made from her data), and the femurs, tibias, fibulas and patellas (HuBMAP's, fitted to her
  CT). Both complete hip bones come directly from her CT. Every other bone is a BodyParts3D male template bone fitted to her CT: the skull and teeth, the hyoid, the ribs,
  all 14 costal cartilages, the clavicles, scapulae and humeri, the forearms and hands, and the feet. The ribs,
  clavicles, scapulae and humeri were warped onto her CT-segmented bones, so they have her size and shape and the
  template's smooth surface. All of it is re-posed to the male standing pose, including the shoulder girdle: her
  collarbones are turned to the male's angle and her scapulae are seated on her ribs and on the clavicle at the
  acromioclavicular joint.

### HuBMAP Human Reference Atlas: 3D Reference Organ Set for United, Female v1.10

- **What:** 97 parts. In the organs, 14: the five lobes of her lungs, the uterus, its cervix, the ovaries, the uterine
  tubes, the vagina and the mammary glands; the uterine arteries (2) and veins (2). In the skin, 18: every region but the feet, and the skin of the female external genitalia. In
  the skeleton, 61: the spine from C1 to L6 with its discs, the sacrum, the coccyx, the sternum, the
  manubrium, the femurs, the tibias, the fibulas and the patellas. Their `models.female` names this dataset
  (`'HuBMAP VH_F v1.10'`), with method `'registered-mesh'`.
- **Source:** the Human Reference Atlas (HRA) 3D Reference Organ Set for United, Female, v1.10, published by HuBMAP:
  the file `3d-vh-f-united.glb`,
  https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/3d-vh-f-united.glb (the build tools
  check it against its pinned sha256,
  `95f0c3d2f918582608692ca1139e8bdb18c147a16470e9ee9af8b276bd77c422`), and its node-to-ontology crosswalk,
  https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/crosswalk.csv (sha256
  `2a367d3ad8c1cf1b083c884aed7d99fb3b504d482e1e49570ecdb4f03c84d55f`). The HRA describes it as created using data
  from the Visible Human Dataset, provided by the National Library of Medicine.
- **Creators:** Kristen Browne and Heidi Schlehlein.
- **Citation, as the HRA gives it:** Browne, Kristen, and Heidi Schlehlein. 2026. *3D Reference Organ Set for Female, v1.10*. https://doi.org/10.48539/HBM637.DWBM.744. Accessed on June 15, 2026.
- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/
- **Dataset page:** https://lod.humanatlas.io/ref-organ/united-female/v1.10/

HuBMAP and the HRA's creators do not endorse this package or any use of it.

### The Visible Human Female CT

- **What:** the body every template bone was fitted to, and the source of her segmentation: TotalSegmentator's labels
  of her ribs, costal cartilages, clavicles, scapulae, humeri and the rest of her skeleton are the targets the
  BodyParts3D bones were warped onto. The hip bones and six gluteal muscles are surfaces extracted directly from
  series 370. Each muscle was smoothed, simplified and moved with its side's pelvis and femur to fit the standing pose.
- **Source:** the U.S. National Library of Medicine's Visible Human Project, the Female's normal CT,
  https://data.lhncbc.nlm.nih.gov/public/Visible-Human/Female-Images/radiological/
- **Credit:** Courtesy of the U.S. National Library of Medicine.
- **Terms:** the NLM Terms and Conditions for the Visible Human Project data,
  https://www.nlm.nih.gov/databases/download/terms_and_conditions.html. The Library does not endorse this package or
  any use of it.

### BodyParts3D 4.0: the template bones, the skin of the feet, and the parts carried onto her

- **What:** 1,475 parts. 1,266 are his muscles (397), organs (238), arteries (420) and veins (211), carried onto her
  body: **they are his anatomy in her shape, not hers** (see the changes below). Two are the skin of her right and left foot: his skin (FJ2810) below the ankle, scaled with her
  foot bones. The other 207 are BodyParts3D's male bones, fitted to her CT: the 22 skull bones, the 28 teeth,
  the hyoid, the 24 ribs, the 14 costal cartilages, the clavicles, scapulae and humeri (6), the forearms and hands (58)
  and the feet (54). Their
  `models.female` names this dataset (`'BodyParts3D 4.0'`), with method `'template-fit'` and licence `'CC BY 4.0'`.
  Credited, with its licence and publication, as in [BodyParts3D](#bodyparts3d-the-3d-model) above.

### TotalSegmentator

- **TotalSegmentator** (Apache-2.0, https://github.com/wasserth/TotalSegmentator). A build tool only: its `total`
  task segmented the CT. No TotalSegmentator model or code ships in the package.

### Each part's model

Each female part's `models.female` names the dataset its geometry comes from, with that dataset's licence; `method`
says how it was made. These are the only pairs:

| `dataset` | `licence` | `method` | Parts |
|---|---|---|--:|
| `'HuBMAP VH_F v1.10'` | `'CC BY 4.0'` | `'registered-mesh'` | 97 (61 of the skeleton, 18 of the skin, 14 organs, 2 arteries and 2 veins) |
| `'VHF CT'` | `'NLM Terms and Conditions'` | `'ct-segmentation'` | 8 (2 hip bones and 6 gluteal muscles) |
| `'BodyParts3D 4.0'` | `'CC BY 4.0'` | `'template-fit'` | 1,508 (207 of the skeleton, 2 of the skin, 397 muscles, 238 organs, 420 arteries, 211 veins and 33 nerves and ganglia) |
| `'HuBMAP VH_F Spinal Cord v1.1'` | `'CC BY 4.0'` | `'registered-mesh'` | 29 spinal cord segments |
| `'HuBMAP VH_F Palatine Tonsil v1.2'` | `'CC BY 4.0'` | `'registered-mesh'` | 2 tonsils |
| `'Drawn for this package'` | `'CC BY 4.0'` | `'drawn'` | 465 (342 nerves and ganglia, 122 lymph vessels and groups of lymph nodes, and the baby's anterior fontanelle) |
| `'HuBMAP VH_F v1.10'` | `'CC BY 4.0'` | `'divided'` | 112 pieces of the baby's and the kid's vertebrae, sacrum and sternum |
| `'VHF CT'` | `'NLM Terms and Conditions'` | `'divided'` | 8 pieces of the baby's and the kid's hip bones |
| `'BodyParts3D 4.0'` | `'CC BY 4.0'` | `'divided'` | 5 pieces of the baby's occipital bone |

`sourceIds` are the part's IDs in that dataset's own terms:

- **Visible Human Female CT.** Each segmented part lists its TotalSegmentator class, such as `TotalSegmentator:hip_left` or `TotalSegmentator:gluteus_maximus_right`.
- **HuBMAP:** the node names in `3d-vh-f-united.glb`, such as `VH_F_sacrum` (`VH_F_skin` for all of her skin). A femur lists its own node,
  `VH_F_femur_L` or `VH_F_femur_R`, then the six condyle patches merged into it (such as
  `VH_F_lateral_condyle_of_femur_inf_L`).
- **BodyParts3D:** the male part's BodyParts3D file IDs, as in his `models.male`, such as `FJ3372` and `FJ3376` (the
  sesamoid bones of the right foot).
- **HuBMAP's spinal cord and tonsils:** the node's name in that organ's own file, such as `VH_F_eighth_thoracic_spinal_cord_segment`.
- **Drawn parts:** the part's name in the drawing code, such as `drawn:set-of-right-prelaryngeal-lymph-nodes`.

**Her right humerus.** The scan cuts her right humerus off along about 20 cm of its shaft, so the male right humerus
was warped onto her CT-segmented left humerus, mirrored, and fitted to what the scan holds of the right. It is a
BodyParts3D template like the others, and `sourceIds` is its BodyParts3D file ID.

### Changes made to the data, and the donor

- **Changes made to the data:**
  1. **Registration.** HuBMAP's bones were moved onto the CT with rigid fits.
  2. **CT segmentation.** TotalSegmentator segmented her bones from the CT. The segmentation is not shipped; it is
     the target of the next step.
  3. **Template fits.** BodyParts3D's male skull, teeth and hyoid, ribs, clavicles, scapulae and humeri were warped
     non-rigidly onto her segmented bones (to within about 2.5 mm of their surface, 3 mm for the scapulae), so they
     keep her shape and the template's smooth surface. The 14 costal cartilages were fitted between her ribs and
     sternum. The forearms and hands are one scaled rigid copy of the male template per side, and so are the feet.
  4. **Mirroring.** The right humerus (as the target it is warped onto), and the right forearm and hand, are mirror
     images of the left.
  5. **Re-posing.** The bones were moved to the male standing pose so the body does not jump when the sex changes:
     the trunk bend is spread over the spine, the limbs turn about their joints, and the joints are seated. The
     shoulder girdle is lowered: each clavicle turns about the sternoclavicular joint to the male's angle (12.3 and
     11.3 degrees of elevation against his 11.7 and 11.3), rolled to where the scapula lies most as his does, the scapula is seated on the ribs and closed on the
     clavicle at the acromioclavicular joint, and the arm follows.
  6. **Simplification.** The same simplification as the male skeleton (error 0.002), then the body's
     placement offset and quantisation (`KHR_mesh_quantization`).
  7. **Skin.** HuBMAP's skin was moved to the standing pose of her skeleton: each patch follows the bone nearest to it,
     blended along the surface, and the head was fitted to the skin of her head in the CT. It was then moved outwards
     where a bone came within 2.5 mm of it (at most 1 cm), and the thighs pressed in beside the hands. Below the ankles
     it was replaced by the male's skin, because HuBMAP's has no separate toes. It was simplified to 120,000 triangles,
     cut into the same 19 regions as his by the same rules on her own bones (her chest goes down to the fold under the
     breasts), and simplified again as his is. The skin of the external genitalia is a part of its own; a smoothed copy of that
     patch, which the viewer draws unless the app sets `showGenitals`, stands in for it.
  8. **His parts carried onto her.** His muscles, organs, arteries, veins and the nerves round his eyes were simplified as in his own layers, then
     carried onto her body by one smooth map. The map takes his bones to hers and his skin to hers, the outside of his
     belly and chest muscles to her muscle wall in the CT, his heart, liver, stomach, spleen, kidneys, bowel, bladder and
     other organs to TotalSegmentator's outlines of hers, his rectum to HuBMAP's, and the lobes of his lungs to hers.
     His bowel and bladder were moved clear of her uterus, cervix and vagina. What came within 8 mm of her skin or
     outside it was drawn in under it. Not carried: his genital organs and their vessels, his urethra, and his outer
     ears (her skin has hers). **Her branching vessels, muscle borders and organ details are therefore his, not
     observed in her.**
  9. **Her own organs.** HuBMAP's lobes of the lungs, uterus, cervix, ovaries, uterine tubes, vagina, mammary glands and
     uterine vessels were moved to the standing pose with the bones beside them. Each lobe's segments were merged, with
     the walls between them dropped, and the larger parts simplified.
- **What she does not have:** a urethra, ovarian vessels and a thyroid gland. No source used here has one that fits.
- **What to know about the donor.** The Visible Human Female was 59 years old. She had no upper teeth and six lower
  front teeth, so the teeth are the template's, not hers. The hands and feet are scaled male template shapes in the
  standard pose, not her own bones. The sixth lumbar vertebra and its disc are real anatomical variants of this donor
  and are marked `variant`. Their IDs start with `variant:` because the FMA has no concept for them.

## HuBMAP Human Reference Atlas: the lungs

- **What:** the five lung lobes in `assets/male/young/organs.glb`: the upper, middle and lower lobes of the right lung
  (`FMA7333`, `FMA7383`, `FMA7337`) and the upper and lower lobes of the left lung (`FMA7370`, `FMA7371`). In the
  catalog (`src/data/organs.ts`) each lobe's `models.male` names this dataset, with method `'registered-mesh'`, and
  lists in `sourceIds` the HuBMAP nodes merged into it.
- **Source:** the Human Reference Atlas (HRA) 3D Reference Organ for Lung, Male, v1.4, published by HuBMAP: the file
  `3d-vh-m-lung.glb`, https://cdn.humanatlas.io/digital-objects/ref-organ/lung-male/v1.4/assets/3d-vh-m-lung.glb
  (the build checks it against a pinned sha256). The HRA describes it as created using data from the Visible Human
  Male, provided by the National Library of Medicine.
- **Creators:** Kristen Browne and Heidi Schlehlein.
- **Citation, as the HRA gives it:** Browne, Kristen, and Heidi Schlehlein. 2024. "3D Reference Organ for Lung, Male v1.4." https://doi.org/10.48539/HBM532.KLZD.394. Accessed on June 15, 2024.
- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/
- **Dataset page:** https://lod.humanatlas.io/ref-organ/lung-male/v1.4/

**Changes made to the data.** The lobes are an adaptation of HuBMAP's lung: segment surfaces merged into five lobes; moved, rotated and scaled into the BodyParts3D body by a rigid pose from the segmental airway landmarks, then per-axis scale factors, then a smooth warp. In detail:

1. **Five lobes.** Each lobe is the merge of the surfaces under its HuBMAP lobe node: its bronchopulmonary segment
   surfaces and its hilum piece. The lung-level hilum surfaces `VH_M_hilum_R` and `VH_M_hilum_L` were dropped: they
   repeat the lobes' hilum pieces triangle for triangle. HuBMAP's bronchi and their cartilage are not shipped; they
   were read only to fit the lobes.
2. **Fitted into the BodyParts3D body, each lung on its own.** HuBMAP's lung comes from another man's body, so each
   lung was fitted to the BodyParts3D airways and checked against the BodyParts3D ribs, heart and diaphragm:
   - **Rigid pose from airway landmarks.** HuBMAP's 19 segmental bronchi (10 right, 9 left) were paired with
     BodyParts3D's segmental bronchial trees of the same segments. The lung was turned and moved, without scaling, to
     match each pair's origin (where the bronchus leaves the hilum) and a point 50 mm along it: 7.8° on the right and
     7.2° on the left.
   - **Per-axis factors.** It was then scaled along each axis about its airway hilum and moved by at most 16 mm, by a
     bounded search against the checks below. The factors (left–right, up–down, front–back) are 1.071, 1.120 and
     0.910 for the right lung and 0.965, 1.160 and 0.936 for the left.
   - **A smooth warp.** A radial-basis warp (support radius 8 cm, no triangle turned over) pushed the lung surface off
     the ribs, heart walls and diaphragm and pulled it over the airways. Its largest displacement is 27.4 mm on the
     right and 20.9 mm on the left.
   - **Checked.** The build fails unless each lung holds at least 95% of its side's segmental airway vertices and no
     rib, heart-wall or diaphragm vertex lies more than 5 mm inside it: right 95.8%, deepest 3.5 mm; left 96.2%,
     deepest 3.5 mm.
3. **Not simplified.** The lobes ship with every triangle of their surfaces (16,664 in all). Like the rest of the
   layer, they were moved by the body's placement offset, quantised (`KHR_mesh_quantization`) and merged into the
   organs layer's mesh.

HuBMAP and the HRA's creators do not endorse this package or any use of it.

## HuBMAP Human Reference Atlas: the spinal cords and palatine tonsils

- **What:** the spinal cord, one part per segment, in `assets/male/young/nervous.glb` (30 segments) and
  `assets/female/young/nervous.glb` (29: this cord has no separate S5 segment), and the two palatine tonsils in
  `assets/male/young/lymphatic.glb` and in `assets/female/young/lymphatic.glb`. In the catalog (`src/data/nervous.ts` and
  `src/data/lymphatic.ts`) each part's `models` entry names its dataset (`'HuBMAP VH_M Spinal Cord v1.1'`,
  `'HuBMAP VH_F Spinal Cord v1.1'`, `'HuBMAP VH_M Palatine Tonsil v1.2'` or `'HuBMAP VH_F Palatine Tonsil v1.2'`), with
  method `'registered-mesh'`, and lists the HuBMAP node in `sourceIds`.
- **Source:** the Human Reference Atlas (HRA) 3D Reference Organs for Spinal Cord, Male and Female, v1.1, and for
  Palatine Tonsil, Male and Female, right and left, v1.2, published by HuBMAP. The HRA describes them as created using
  data from the Visible Human Male and Female, provided by the National Library of Medicine. The build checks each file
  against a pinned sha256:

  | File | sha256 |
  |---|---|
  | https://cdn.humanatlas.io/digital-objects/ref-organ/spinal-cord-male/v1.1/assets/3d-vh-m-spinal-cord.glb | `b8a2c2a288a8f7af84d5b93900b3c506a7996aa28518e9fb8a3ab9b6db6e6827` |
  | https://cdn.humanatlas.io/digital-objects/ref-organ/spinal-cord-female/v1.1/assets/3d-vh-f-spinal-cord.glb | `ececed633894787f9b0d22f2c68b65831202bc7b5f8b46f7517877a38fbcdb80` |
  | https://cdn.humanatlas.io/digital-objects/ref-organ/palatine-tonsil-male-right/v1.2/assets/3d-vh-m-palatine-tonsil-r.glb | `7164e38f8cdbee2d6f107ce63bb666e52786871e78bd6724e9200a71eea59961` |
  | https://cdn.humanatlas.io/digital-objects/ref-organ/palatine-tonsil-male-left/v1.2/assets/3d-vh-m-palatine-tonsil-l.glb | `6bacedee00b821f05f24a06a434f867814ca233d2ec1b898bc8344c56aa7be80` |
  | https://cdn.humanatlas.io/digital-objects/ref-organ/palatine-tonsil-female-right/v1.2/assets/3d-vh-f-palatine-tonsil-r.glb | `89efbc8f90a26b6e5e3d55c9105e1fef2c00540daef5ee771740f913f72b1da6` |
  | https://cdn.humanatlas.io/digital-objects/ref-organ/palatine-tonsil-female-left/v1.2/assets/3d-vh-f-palatine-tonsil-l.glb | `16735909f46d5514de0c0ca08dccb3fc9cc5c8654278fcd711ec07f2ec6f7c87` |
- **Creators:** Kristen Browne and Heidi Schlehlein.
- **Citations, as the HRA gives them:**
  - Browne, Kristen, and Heidi Schlehlein. 2024. *3D Reference Organ for Spinal Cord, Male, v1.1*. https://doi.org/10.48539/HBM575.VDJW.494. Accessed on June 15, 2024.
  - Browne, Kristen, and Heidi Schlehlein. 2024. *3D Reference Organ for Spinal Cord, Female, v1.1*. https://doi.org/10.48539/HBM242.QQQB.777. Accessed on June 15, 2024.
  - Browne, Kristen, and Heidi Schlehlein. 2024. "3D Reference Organ for Palatine Tonsil, Male, Right v1.2." https://doi.org/10.48539/HBM867.FQCX.589. Accessed on June 15, 2025.
  - Browne, Kristen, and Heidi Schlehlein. 2024. "3D Reference Organ for Palatine Tonsil, Male, Left v1.2." https://doi.org/10.48539/HBM366.GHGT.974. Accessed on June 15, 2025.
  - Browne, Kristen, and Heidi Schlehlein. 2024. "3D Reference Organ for Palatine Tonsil, Female, Right v1.2." https://doi.org/10.48539/HBM549.HTLQ.527. Accessed on June 15, 2025.
  - Browne, Kristen, and Heidi Schlehlein. 2024. "3D Reference Organ for Palatine Tonsil, Female, Left v1.2." https://doi.org/10.48539/HBM245.VCTP.795. Accessed on June 15, 2025.
- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/

**Changes made to the data.**

1. **The cords were laid along each body's own vertebral canal.** Each cord was modelled in its donor's spine. Its line
   was bent to run from the lower end of the brain stem down the canal to the disc below the first lumbar vertebra. A
   point keeps its place across the cord, so the cord keeps its thickness. Along it, each segment is given the share of
   the cord's length it has in the male cord, in both bodies.
2. **The tonsils were made smaller and moved.** They are 68% of their size, to fit between the muscles of these throats,
   and were placed between the arches of the palate, beside the back of the tongue.
3. **Simplified.** The female cord and all four tonsils were welded and simplified; the male cord keeps every triangle.
   Like the rest of their layers, they were then moved by the body's placement offset, quantised
   (`KHR_mesh_quantization`) and merged into the layer's mesh.

HuBMAP and the HRA's creators do not endorse this package or any use of it.

## Drawn for this package: most nerves, the lymph vessels and the lymph nodes

- **What:** 342 parts of the nervous layer and 122 of the lymphatic layer, in each body: every nerve but the 33 round the
  eyes, every lymph vessel and every group of lymph nodes. In the catalog their `models` entries read
  `{ dataset: 'Drawn for this package', method: 'drawn', licence: 'CC BY 4.0' }`.
- **They are illustrative. They do not come from a scan or from another 3D model.** They show the usual course of a nerve
  or vessel, and where a group of nodes usually lies. The number of nodes drawn is not a count.
- **How they were made:** code in this project's repository (`tools/pipeline/src/drawn`) writes each course as places on
  the bones, arteries and veins it runs beside, after the descriptions in Henry Gray, *Anatomy of the Human Body*, 20th
  edition (1918), which is in the public domain. The code then draws tubes and nodes along those courses in each body, on
  that body's own bones and vessels, keeping them out of the bones and under the skin. Hers follow her own skeleton and
  skin; the vessels beside them are his, fitted to her.
- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/.
  Credit: "Nirmitee".

## The baby's and the kid's bodies: MakeHuman's shapes and published sizes

- **What:** the models in `baby/` and `kid/` under `assets/male/` and `assets/female/`. They are this package's own adult
  models (all the sources above, under the same licences), reshaped to the size and proportions of a child of one and of
  eight. No child was scanned.
- **Changes:** every part is moved by one smooth map, the hands and forearms by a second one; the chest and the front of
  the hips are laid flat and plain; the hidden inner sheet of the male skin is dropped below the neck; the sexual and
  reproductive parts and their vessels are left out, and the baby's teeth.
- **Bones in pieces:** the bones that have not joined yet at that age were cut from the whole ones (`method: 'divided'`), with
  cartilage in the gaps: in both, the hip bones and the sacrum; in the baby also the other vertebrae, the body of the sternum and
  the occipital bone. The baby's frontal and parietal bones were cut back round the anterior fontanelle, whose membrane was drawn for this
  package. The lines were drawn from anatomy references, not from a scan. The ends of the bones are not separated.
- **Shapes:** the map follows the body shapes of [MakeHuman](http://www.makehumancommunity.org) (CC0), as packaged in
  [Anny](https://github.com/naver/anny) (`src/anny/data/mpfb2`, CC0). None of their meshes ship in this package.
- **Height:** the kid's, WHO growth reference for school-aged children, median at 8 years: de Onis M. et al., *Bulletin of the
  World Health Organization* 85 (2007), 660–667. The baby's, and its head circumference: WHO Child Growth Standards (2006,
  2007), median at 12 months.
- **Sizes:** Snyder R.G. et al., *Anthropometry of Infants, Children, and Youths to Age 18 for Product Safety Design*,
  Highway Safety Research Institute, University of Michigan, UM-HSRI-77-17 (1977). The baby's are the mean of its infants of
  9 to 11 and of 12 to 15 months. It gives them fewer measures, so the lengths of the upper arm, forearm and shin and the
  heights of the hips and breastbone are worked out from its infants' and its children's of 2 to 3½.

## The old body: published changes with age

- **What:** the models in `assets/male/old/` and `assets/female/old/`. They are this package's own adult models (all the
  sources above, under the same licences), changed to what is typical at 75. No older person was scanned.
- **Changes:** every part is moved by one smooth map, the hands and forearms by a second one. The upper back is rounded, by 15
  degrees for him and 22 for her, whose adult back is flatter than most; the spine is shortened; the limbs are made thinner
  and his waist wider; the face changes as MakeHuman's (CC0, as above) does between the two ages; the ears are lengthened.
  The hidden inner sheet of the male skin is dropped below the neck. The figures below are the only thing taken from their
  sources.
- **Height:** 4 cm less, read from Sorkin J.D. et al., "Longitudinal change in height of men and women", *American Journal of
  Epidemiology* 150 (1999), 969–977.
- **Limbs and waist:** the mean at 70 to 79 beside the mean at the adult's age, from McDowell M.A. et al., *Anthropometric
  Reference Data for Children and Adults: United States, 2003–2006*, National Health Statistics Reports 10 (2008). It has
  no forearm: ours takes half the upper arm's change.
- **Back:** that it rounds with age, and a woman's faster, is from Fon G.T. et al., "Thoracic kyphosis: range in normal
  subjects", *American Journal of Roentgenology* 134 (1980), 979–983. By how much is our choice.
- **Ears:** 0.22 mm a year, from Heathcote J.A., "Why do old men have big ears?", *BMJ* 311 (1995), 1668.

## Uberon: mapping, synonyms and fallback definitions

- **What:** the mapping from FMA IDs to anatomy terms, the part synonyms in the catalog, and part descriptions
  where NCIt has none.
- **Source:** Uberon multi-species anatomy ontology, `uberon-basic` release v2026-11-05.
- **Licence:** Creative Commons Attribution 3.0 Unported (CC BY 3.0), https://creativecommons.org/licenses/by/3.0/
- **Project:** https://github.com/obophenotype/uberon
- **Changes:** synonyms are Uberon's exact synonyms and label, without those equal to the part's name;
  definitions lost their trailing source tags (such as `[VSAO, modified]`). A part with no Uberon term of its
  own takes the term of its nearest more general FMA class (for example *femur* for *Right femur*).
  Definitions Uberon generates from its logical axioms (tagged `OBOL:automatic` or "Automatically generated
  definition", or in the form "A … that is part of …") are not used; such a part is described by the
  nearest more general FMA class that has a written definition, at most three classes further up (for
  example NCIt's *clavicle* text for *Right clavicle*).

## NCI Thesaurus OBO Edition: definitions

- **What:** most part descriptions in the catalog.
- **Source:** NCI Thesaurus OBO Edition, release v2026-03-19.
- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/
- **Project:** https://github.com/ncit-obo-org/ncit-obo-edition

## Foundational Model of Anatomy (FMA): identifiers

- **What:** part and group IDs (for example `FMA24474`, the right femur), and the FMA English labels used as
  names for most groups, for the seven bones that have no mesh (the coccyx and the ear ossicles), for the spinal cord's
  segments, and for most drawn nerves, lymph vessels and lymph nodes (some shortened: "Right popliteal lymph nodes" for
  "Set of right popliteal lymph nodes"). No FMA data files ship in the package. IDs that start with `own:` or `variant:`
  are this package's, for what the FMA has no concept for.
- **Project:** Structural Informatics Group, University of Washington,
  http://sig.biostr.washington.edu/projects/fm/

## Code: the model decoder

The viewer unpacks the models with its own code (`src/scene/meshopt.ts`), written after the reference decoder of
[meshoptimizer](https://github.com/zeux/meshoptimizer), by Jasper St. Pierre, which is under this licence:

> MIT License. Copyright (c) 2016-2026 Arseny Kapoulkine
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
> persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
> Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
