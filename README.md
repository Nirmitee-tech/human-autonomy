# Interactive 3D Human Body and Anatomy Viewer for React and React Native

[![npm version](https://img.shields.io/npm/v/@nirmitee/human-body.svg)](https://www.npmjs.com/package/@nirmitee/human-body)
[![npm downloads](https://img.shields.io/npm/dm/@nirmitee/human-body.svg)](https://www.npmjs.com/package/@nirmitee/human-body)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platforms: web, iOS, Android](https://img.shields.io/badge/platforms-web%20%7C%20iOS%20%7C%20Android-informational)
![TypeScript](https://img.shields.io/badge/types-TypeScript-3178c6.svg)

**Human Autonomy** ([`@nirmitee/human-body`](https://www.npmjs.com/package/@nirmitee/human-body) on npm) is an
open-source **3D human anatomy viewer, muscle map and body map component** for React, React Native and Expo, built on
three.js and React Three Fiber. Switch eight layers on and off (skeleton, skin, muscles, organs, arteries, veins, nerves
and lymphatic system) and tap any of about 2,100 bones, muscles, organs, blood vessels, nerves and lymph nodes: your app
receives the part's ID, name, side, body region and description. Show a man or a woman, a boy or a girl: **as a baby, a kid,
a young adult or an old person**.

```bash
npm install @nirmitee/human-body three @react-three/fiber
```

**[React guide](docs/guides/react.md)** · **[React Native guide](docs/guides/react-native.md)** ·
**[API reference](packages/human-body/README.md)** · **[Ages](#ages-baby-kid-young-and-old)** · **[Use cases](#use-cases-body-map-muscle-map-pain-location-picker)** ·
**[Performance](#performance)**

![3D human body in React, layer by layer: skeleton, muscles, organs, arteries and veins, skin, and these layers together](docs/images/layers-lineup.png)

<p align="center"><sub>Skeleton · Muscles · Organs (inside see-through skin) · Arteries and veins · Skin · These layers together</sub></p>

![The nerves and the lymphatic system, each in the male and the female body, inside see-through skin](docs/images/nerves-lymph.png)

<p align="center"><sub>Nerves (male, female) · Lymphatic system (male, female)</sub></p>

![3D skeletons of a baby, a kid, a young adult and an old person, male and female, drawn to the same scale](docs/images/ages.png)

<p align="center"><sub>The four age groups, male and female, to the same scale: <code>ageGroup="baby"</code>, <code>"kid"</code>, <code>"young"</code> and <code>"old"</code></sub></p>

The goal is a complete, explorable human body: **male and female, as a baby, a kid, a young adult and an old person**. It is built only
from open anatomical data whose licences allow commercial use, and from nerves and lymph vessels drawn for it where we
found no such data. Every tappable part is a real anatomical structure with a stable ID (an
[FMA](https://bioportal.bioontology.org/ontologies/FMA) ID for almost all of them), a name, a side, a body region and a
place in the anatomy hierarchy, and most have a plain-language description. Use it in health, fitness, physiotherapy and
medical-education apps, or as a pain or injury location picker.

> **Status:** the adult male and female bodies are complete, each with eight layers and about 2,100 tappable parts. Much
> of the female body is the male's anatomy fitted to hers, and most nerves and lymph vessels are drawn, not scanned:
> every part says how it was made (`models.male.method`, `models.female.method`). The baby, kid and old bodies are the
> adults reshaped to the size and proportions of their age. See [Status](#status) and [Roadmap](#roadmap).

---

## Status

| | Skeleton | Skin | Muscles | Organs | Arteries | Veins | Nerves | Lymphatic |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| **Male, adult** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Female, adult** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Baby, boy and girl** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Kid, boy and girl** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Old, man and woman** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

✅ available

Set `sex="female"` to show the female body. Its bones, skin, lungs, reproductive organs, mammary glands, uterine vessels
and gluteal muscles come from female data. Its other muscles, organs and vessels are the male's, fitted to her skeleton,
skin and CT organs (`method: 'template-fit'`). She has no urethra, ovarian vessels or thyroid gland yet. For
the other ages, see [Ages](#ages-baby-kid-young-and-old).

### Ages: baby, kid, young and old

The `ageGroup` prop picks the body's age. Every age has both sexes and all eight layers.

```tsx
<HumanBody sex="female" ageGroup="baby" systems={['skeleton']} />
```

| `ageGroup` | Ages | Shown at | Bones, male | Bones, female |
|---|---|---|--:|--:|
| `'baby'` | 0–2 | 1 year | 266 (23 still cartilage) | 269 (22 still cartilage) |
| `'kid'` | 3–12 | 8 years | 211 (2 still cartilage) | 212 (2 still cartilage) |
| `'young'` (default) | 13–59 | 30 (male), 59 (female) | 203 | 204 |
| `'old'` | 60 and over | 75 years | 203 | 204 |

- **A child has more bones than an adult**, because many have not joined yet. In the baby, the hip bones, the spine, the
  breastbone and the back of the skull are in pieces with cartilage between, the soft spot of the skull is open, and the kneecaps
  are still cartilage. In the kid, the hip bones and the sacrum are in pieces. Each piece can be tapped and has its own name, and
  the whole bone's ID works on all its pieces.
- **The baby and the kid are our adults reshaped** to published sizes for their age, not a scan of a child. The lines between the
  pieces are drawn from anatomy references, not from a scan. The ends of the long bones, the hands and the feet are not in pieces, the kid has
  an adult's teeth, and the baby has none.
- **A child's body has no sexual or reproductive anatomy**, whatever the props say.
- **The old body is our adult** with a rounder back, less height and thinner limbs, by published amounts.

![A baby's skeleton in 3D, with its bones in pieces and the cartilage in blue, the soft spot of the skull from above, and the hips and sacrum up close](docs/images/baby-bones.png)

[Age groups in the API reference](packages/human-body/README.md#age-groups) says what is and is not a child's, in detail.

### What ships today

The adult bodies:

| Layer | Male parts | Female parts | What it holds | Download (male, female) |
|---|--:|--:|---|--:|
| Skeleton | 268 | 270 | Bones, cartilages, intervertebral discs and teeth | 1.6 MB, 1.4 MB |
| Skin | 22 | 20 | 19 body regions, his hair, and a neutral groin by default | 0.5 MB, 0.2 MB |
| Muscles | 403 | 403 | Skeletal muscles, their heads and tendons | 2.7 MB, 2.7 MB |
| Organs | 257 | 252 | Heart, brain, liver, gut, kidneys, eyes, glands, reproductive organs and airways, plus **real lung lobes from HuBMAP** | 2.5 MB, 2.7 MB |
| Arteries | 424 | 422 | From the aorta to the hands, feet and brain, including the coronary arteries | 1.5 MB, 1.5 MB |
| Veins | 217 | 213 | Systemic, pulmonary and portal veins | 1.1 MB, 1.1 MB |
| Nerves | 405 | 404 | The spinal cord by segment, cranial and spinal nerves, the main nerves of the limbs and trunk, and the sympathetic trunks | 0.8 MB, 0.9 MB |
| Lymphatic | 124 | 124 | The thoracic duct and lymph trunks, the vessels of the limbs, the main groups of lymph nodes, and the palatine tonsils | 0.4 MB, 0.4 MB |

**Most nerves and lymph vessels are drawn, not scanned.** We found no 3D source for them whose licence fits this
package: free for commercial use, with credit and no share-alike terms. So 342 parts of the nervous layer and 122 of the
lymphatic layer were drawn for this package, along each body's own bones and vessels, on the courses anatomy books
describe. They show where a nerve or a group of nodes usually lies, not what a scan found, and each says so
(`method: 'drawn'`). The spinal cords and tonsils are HuBMAP's, a male and a female set, and the nerves round the eyes are
BodyParts3D's.

The female hip bones come from the Visible Human Female CT. The spine, sacrum, coccyx, sternum and leg bones come
from HuBMAP Reference Atlas meshes made from the same donor. The skeleton also includes BodyParts3D male template bones fitted to her CT: the skull and teeth,
ribs, costal cartilages, clavicles, scapulae, humeri, forearms and hands, and feet. The template bones are warped onto
her segmented bones, so they have her size and shape and a smooth surface. All of it is re-posed to the male standing
pose, with her shoulders lowered to the male's.

Her lungs, uterus, ovaries, uterine tubes, mammary glands and uterine vessels are HuBMAP's too, and her gluteal muscles
come from the CT. No open source has the rest of her muscles, organs and vessels as parts that fit together, so those
are the male's, carried onto her body: they follow her bones, skin, muscle wall and CT organ outlines, but their fine
detail is his.

## Performance

- **Small downloads.** Each layer downloads only when it is switched on, and its geometry is compressed (meshopt) to about
  a third of its plain size. All eight male layers together are 11 MB on disk and about 9 MB from the CDN.
- **Fast to appear.** In a test with a 20 Mbit/s connection and a processor slowed down four times (Chrome on an Apple M4
  Pro), the skeleton was on screen in 1.3 seconds and all eight layers in 3.5 seconds.
- **Ready to tap at once.** Nothing is indexed after loading: the model files already say where each part is.
- **Few draw calls.** About 22 per frame for all eight layers, and nothing is redrawn while the view is still, which saves
  phone battery.
- **No WebAssembly.** The models are unpacked in plain JavaScript, on the web and on phones alike.

## Screenshots

| Skeleton | Muscles | Organs |
|:-:|:-:|:-:|
| ![3D human skeleton model](docs/images/skeleton.png) | ![3D human muscle anatomy](docs/images/muscles.png) | ![3D human organs, with the lungs from HuBMAP](docs/images/organs-closeup.png) |
| **Arteries and veins** | **Skin (neutral by default)** | **These layers together** |
| ![3D arteries and veins of the human body](docs/images/circulation.png) | ![3D male body with neutral skin](docs/images/skin.png) | ![Skeleton, muscles, organs, arteries, veins and skin together](docs/images/all-layers.png) |

**Tap a part and get its data.** In the web demo below, six layers are on and the right pectoralis major has just
been tapped. It is highlighted in the scene, and its record (ID, name, system, side, region, hierarchy and
description) appears in the side panel.

![Web demo: six layers on, a tapped chest muscle highlighted, and its data in the side panel](docs/images/demo.png)

**Colour a workout.** A muscle map in a few lines: `partColors` takes any part or group
([the code](packages/human-body/README.md#3d-muscle-map-and-body-highlighter)).

![3D muscle map in React: the chest, triceps and shoulder muscles coloured on the female body, front and back, and on the male body](docs/images/muscle-map.png)

## Features

- **One component, web and mobile.** `<HumanBody>` runs in React DOM and in React Native (iOS and Android, through
  `expo-gl`). It is built on [React Three Fiber](https://r3f.docs.pmnd.rs/) and three.js.
- **Four ages, both sexes.** A baby, a kid, a young adult and an old person, with one prop: `ageGroup`.
- **Every part is tappable.** A tap returns the full part record: ID, name, kind, side, region, group path and
  description.
- **Driven by props.** Select, highlight, colour, hide or isolate any part or group. Set each layer's opacity, turn
  on x-ray, and focus the camera on a part. The package draws no buttons or menus of its own, so your app owns the
  interface.
- **A data API that needs no 3D.** Search parts, walk the anatomy hierarchy and look up any part. This works on
  servers and in tests too, through `@nirmitee/human-body/core`.
- **Neutral by default.** The groin is a smooth, mannequin-like surface, and genital anatomy is shown only when the
  app sets `showGenitals`.
- **Real lungs.** The lung surfaces come from the HuBMAP Human Reference Atlas. They are fitted into the body along
  the airways, and build-time checks ensure they stay inside the ribs and above the diaphragm.

## Installation

### React (web)

```bash
npm install @nirmitee/human-body three @react-three/fiber
```

Works with Vite, webpack 5 and Next.js, with React 19.0 to 19.3. Step-by-step guide: **[React guide](docs/guides/react.md)**.

### React Native and Expo (iOS and Android)

```bash
npx expo install @nirmitee/human-body three @react-three/fiber expo-gl expo-asset expo-file-system
```

Needs React Native 0.79 or later (Expo SDK 53 or later) and two lines of Metro config. Step-by-step guide:
**[React Native guide](docs/guides/react-native.md)**.

## Usage

```tsx
import { useState } from 'react';
import { HumanBody, attribution } from '@nirmitee/human-body';

export function Body() {
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <div style={{ height: 600 }}>
      <HumanBody
        sex="male"
        systems={['skeleton', 'muscles', 'organs', 'skin']}
        selectedIds={selected}
        onPartPress={(part) => setSelected([part.id])}
      />
      <small>{attribution}</small>
    </div>
  );
}
```

The same component runs on React Native: use `<View style={{ flex: 1 }}>` and `<Text>` in place of `<div>` and
`<small>`. By default, the 3D models load from the jsDelivr CDN, and each layer downloads only when it is switched
on. To serve them yourself, see [model hosting](packages/human-body/README.md#model-files-and-hosting).

## Documentation

| | |
|---|---|
| [React guide](docs/guides/react.md) | Install, layers, taps, highlighting, camera, model hosting, Next.js |
| [React Native guide](docs/guides/react-native.md) | Expo and bare React Native, Metro, TypeScript, offline models |
| [API reference](packages/human-body/README.md) | Every prop, event, handle method and data function |
| [Attribution](packages/human-body/ATTRIBUTION.md) | Data sources, licences and the changes made to them |
| [Contributing](CONTRIBUTING.md) | Repository setup, tests, rebuilding the models, releasing |

## Use cases: body map, muscle map, pain location picker

- **Fitness and workout apps:** a muscle map that highlights the muscles an exercise trains.
- **Physiotherapy, pain and injury reporting:** a body map on which a patient taps where it hurts and your app
  records the exact structure.
- **Medical and anatomy education:** an anatomy explorer with layers, x-ray mode, search and descriptions.
- **Health and wearable apps:** colour organs or regions from your own data with `partColors`, on a reference body
  that is clearly labelled illustrative.
- **Symptom checkers and telehealth intake:** a precise body part picker that returns FMA IDs instead of free text.

## How it differs from 2D SVG body highlighters

Packages such as [react-native-body-highlighter](https://github.com/HichamELBSI/react-native-body-highlighter) and
[react-body-highlighter](https://github.com/giavinh79/react-body-highlighter) draw a flat front and back outline of
the body in SVG. They are small and a good fit when a rough muscle map is enough. Choose this package when you need:

- **Real 3D anatomy** that the user can rotate and zoom, with layers you can see through (x-ray mode).
- **Every structure, not only muscle groups:** about 2,100 bones, muscles, organs, blood vessels, nerves and lymph
  nodes, each a separate tappable part.
- **Precise IDs:** almost every part has an [FMA](https://bioportal.bioontology.org/ontologies/FMA) ID, and every part
  has a place in the anatomy hierarchy and a body region, so a tap can be stored, searched and mapped to other
  data.
- **One component for the web, iOS and Android.**

The trade-off is size: a 3D layer is a 0.2 to 2.7 MB download, while an SVG body map is a few kilobytes.

## Repository layout

```
packages/human-body   the library: <HumanBody>, the data API, the 3D models (assets/) and part catalogs
tools/pipeline        builds the models and catalogs from the source anatomy data (rules, checks, simplification)
tools/ages            makes the maps that reshape the adults into the other age groups
apps/web-demo         React web demo (Vite) with a control for every option, plus Playwright end-to-end tests
apps/native-demo      Expo demo for iOS and Android, with an on-screen frame-time readout
docs/guides           step-by-step guides for React and React Native
```

## How it is built

1. **Source anatomy.** [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/) provides about 2,200
   meshes of one adult male body, each tied to an FMA concept.
2. **Rules.** Rules written in code sort the meshes into layers and group them by anatomy. A hand-checked overrides
   file per layer fixes what the rules get wrong.
3. **Every mesh accounted for.** Each of the 2,234 source meshes is either assigned to exactly one layer or
   excluded with a written reason (for example, empty spaces such as heart chambers, or ligaments). The build fails
   otherwise.
4. **Lungs from a second source.** The lungs come from [HuBMAP](https://humanatlas.io/). Because they belong to a
   different body, they are fitted into ours by their airways and then checked automatically.
5. **Nerves and lymph vessels drawn in code.** Each course is written as places on the bones and vessels it runs beside,
   after *Gray's Anatomy* (1918, public domain), and drawn in each body on that body's own bones. Tests check that none
   runs through a bone or out of the skin.
6. **Models made for phones.** Each layer is one merged, quantised and compressed mesh in a few chunks. A small lookup texture
   gives every part its colour and visibility, so changing a prop rewrites a few pixels instead of rebuilding
   materials.
7. **Other ages made from the adults.** One smooth map per age carries every part to the sizes published for it. Before that, the
   bones a child has in pieces are cut from the whole ones. Tests check that the pieces of a bone add up to it.
8. **Text that is sourced, never invented.** Names come from FMA. Descriptions and synonyms come from the NCI
   Thesaurus and Uberon.

## Roadmap

- **Female body.** All eight layers are available. Next: her own urethra, ovarian vessels and thyroid gland, and her own
  muscles and vessels in place of fitted ones as open sources appear.
- **Ages.** All four age groups are available, with a child's bones in pieces. Next: what is still an adult's in the baby and
  the kid, such as the ends of the long bones and the kid's teeth, as open sources appear.
- **Nerves and lymph vessels.** Finer branches, and scanned models in place of drawn ones as open sources appear.
- **Missing muscles.** BodyParts3D has no models for some muscles (face and jaw, latissimus dorsi, rectus
  abdominis, the deep abdominal wall). Filling them needs a second open source.
- **Phone performance.** The renderer will be tuned against real-device measurements.

## Data, licences and credit

The anatomy comes from open data. All of it allows commercial use with credit:

| Source | Used for | Licence |
|---|---|---|
| BodyParts3D 4.0 (Database Center for Life Science) | the male skeleton, skin, muscles, vessels, organs except the lungs, and the nerves round the eyes; fitted to the female body: template bones, the skin of her feet, the nerves round the eyes, and most muscles, organs and vessels | CC BY 4.0 |
| HuBMAP Human Reference Atlas, Lung (Male) v1.4 | the lung surfaces | CC BY 4.0 |
| HuBMAP Human Reference Atlas, 3D Reference Organ Set for United, Female v1.10 | the female spine, sacrum, coccyx, sternum and leg bones, her skin, lungs, reproductive organs, mammary glands and uterine vessels | CC BY 4.0 |
| Visible Human Female CT (U.S. National Library of Medicine) | the female hip bones and gluteal muscles, and the scan used to fit template bones and organs | NLM Terms and Conditions (credit "Courtesy of the U.S. National Library of Medicine") |
| HuBMAP Human Reference Atlas, Spinal Cord v1.1 and Palatine Tonsil v1.2 (Male and Female) | the spinal cords and palatine tonsils of both bodies | CC BY 4.0 |
| Drawn for this package (Nirmitee) | most nerves, and all lymph vessels and lymph nodes: illustrative, not from a scan | CC BY 4.0 |
| Uberon | definitions and synonyms | CC BY 3.0 |
| NCI Thesaurus (OBO edition) | descriptions | CC BY 4.0 |
| Foundational Model of Anatomy (FMA), University of Washington | part IDs, names and hierarchy | credit wording being finalised |

Apps must show the exported `attribution` string. The full credits and the list of changes made to the data are in
[`packages/human-body/ATTRIBUTION.md`](packages/human-body/ATTRIBUTION.md).

The code is open source under the [MIT licence](LICENSE). The anatomy data keeps its own licences, listed above.

> **Illustrative, not diagnostic.** The models show typical anatomy from reference bodies. They are not medical
> images and are not for diagnosis or treatment.

## Contributing

Issues and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setting up the repository, the
demos, the tests, rebuilding the models from the source data, and releasing.

```bash
pnpm install
pnpm web-demo       # web demo on http://localhost:5199
pnpm native-demo    # Expo app: scan the QR code with Expo Go
pnpm test           # unit tests
```

## Licence

MIT for the code: see [LICENSE](LICENSE). The anatomy data is CC BY 4.0 or CC BY 3.0 and needs the credit
described in [Data, licences and credit](#data-licences-and-credit).
