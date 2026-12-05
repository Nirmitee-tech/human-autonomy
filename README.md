# Human Autonomy

**An open-source, interactive 3D human body for React and React Native.** You can tap any bone, muscle, organ or
blood vessel, and your app receives a structured record of that part.

![The male body, layer by layer: skeleton, muscles, organs, arteries and veins, skin, and all layers together](docs/images/layers-lineup.png)

<p align="center"><sub>Skeleton · Muscles · Organs (inside see-through skin) · Arteries and veins · Skin · All layers</sub></p>

The goal is a complete, explorable human body: **male and female, at every age from 1 to 100**. It is built only
from open anatomical data whose licences allow commercial use. Every tappable part is a real anatomical structure
with a stable [FMA](https://bioportal.bioontology.org/ontologies/FMA) ID, a name, a side, a body region, a place in
the anatomy hierarchy and a plain-language description. You can use it in health, fitness and education apps.

> **Status:** the adult male body is complete, with six layers and about 1,600 tappable parts. The female body and
> age variation are under development. See [Status](#status) and [Roadmap](#roadmap).

---

## Status

| | Skeleton | Skin | Muscles | Organs | Arteries | Veins | Nerves | Lymphatic |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| **Male, adult** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | 📋 | 📋 |
| **Female, adult** | 🚧 | 🚧 | 🚧 | 🚧 | 🚧 | 🚧 | 📋 | 📋 |
| **Ages 1–100** | 🚧 | 🚧 | 🚧 | 🚧 | 🚧 | 🚧 | 📋 | 📋 |

✅ available · 🚧 in development · 📋 planned

The `sex` and `age` props already exist and are validated, so apps can be built against the final API today. Until
the female models land, `sex="female"` reports `model-unavailable`. Until age variation lands, every age shows the
adult body.

### What ships today (version 0.2.0, male)

| Layer | Parts | What it holds | Download |
|---|--:|---|--:|
| Skeleton | 275 | Bones, cartilages, intervertebral discs and teeth | 4.8 MB |
| Skin | 22 | 19 body regions, hair, and a neutral groin by default | 1.4 MB |
| Muscles | 403 | Skeletal muscles, their heads and tendons | 7.6 MB |
| Organs | 257 | Heart, brain, liver, gut, kidneys, eyes, glands and airways, plus **real lung lobes from HuBMAP** | 7.3 MB |
| Arteries | 424 | From the aorta to the hands, feet and brain, including the coronary arteries | 4.4 MB |
| Veins | 217 | Systemic, pulmonary and portal veins | 3.2 MB |

Each layer downloads only when it is switched on. All six together cost about 20 draw calls per frame, and nothing is
redrawn while the view is still, which saves phone battery.

## Screenshots

| Skeleton | Muscles | Organs |
|:-:|:-:|:-:|
| ![Skeleton](docs/images/skeleton.png) | ![Muscles](docs/images/muscles.png) | ![Organs with HuBMAP lungs](docs/images/organs-closeup.png) |
| **Arteries and veins** | **Skin (neutral by default)** | **All layers** |
| ![Arteries and veins](docs/images/circulation.png) | ![Skin](docs/images/skin.png) | ![All layers](docs/images/all-layers.png) |

**Tap a part and get its data.** In the web demo below, every layer is on and the right pectoralis major has just
been tapped. It is highlighted in the scene, and its record (ID, name, system, side, region, hierarchy and
description) appears in the side panel.

![Web demo: all layers on, a tapped chest muscle highlighted, and its data in the side panel](docs/images/demo.png)

## Features

- **One component, web and mobile.** `<HumanBody>` runs in React DOM and in React Native (iOS and Android, through
  `expo-gl`). It is built on [React Three Fiber](https://r3f.docs.pmnd.rs/) and three.js.
- **Every part is tappable.** A tap returns the full part record: FMA ID, name, kind, side, region, group path and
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

## Quick start

The package is not on npm yet. Run it from this repository:

```bash
pnpm install
pnpm web-demo       # web demo on http://localhost:5199
pnpm native-demo    # Expo app: scan the QR code with Expo Go
```

Using it in an app:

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

The full API covers props, events, handle methods, the data API, installation on web, Expo, bare React Native and
Next.js, and model hosting. It is documented in [`packages/human-body/README.md`](packages/human-body/README.md).

## Repository layout

```
packages/human-body   the library: <HumanBody>, the data API, the 3D models (assets/) and part catalogs
tools/pipeline        builds the models and catalogs from the source anatomy data (rules, checks, simplification)
apps/web-demo         React web demo (Vite) with a control for every option, plus Playwright end-to-end tests
apps/native-demo      Expo demo for iOS and Android, with an on-screen frame-time readout
docs/superpowers      design specs, implementation plans and the log of decisions made while building
```

## How it is built

1. **Source anatomy.** [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/) provides about 2,200
   meshes of one adult male body, each tied to an FMA concept.
2. **Rules.** Rules written in code sort the meshes into layers and group them by anatomy. A hand-checked overrides
   file per layer fixes what the rules get wrong.
3. **Every mesh accounted for.** Each of the 2,234 source meshes is either assigned to exactly one layer or
   excluded with a written reason (for example, empty spaces such as heart chambers, or nerves). The build fails
   otherwise.
4. **Lungs from a second source.** The lungs come from [HuBMAP](https://humanatlas.io/). Because they belong to a
   different body, they are fitted into ours by their airways and then checked automatically.
5. **Models made for phones.** Each layer is one merged, quantised mesh in a few chunks. A small lookup texture
   gives every part its colour and visibility, so changing a prop rewrites a few pixels instead of rebuilding
   materials.
6. **Text that is sourced, never invented.** Names come from FMA. Descriptions and synonyms come from the NCI
   Thesaurus and Uberon.

The full designs and the reasoning behind each decision are in [`docs/superpowers`](docs/superpowers).

## Roadmap

- **Female body.** A real female skeleton assembled from open scan data, then the other female layers.
- **Ages 1–100.** The `age` prop changes the body.
- **Nervous and lymphatic systems.** Open sources for these are still being researched.
- **Missing muscles.** BodyParts3D has no models for some muscles (face and jaw, latissimus dorsi, rectus
  abdominis, the deep abdominal wall). Filling them needs a second open source.
- **Phone performance.** The renderer will be tuned against real-device measurements.

## Data, licences and credit

The anatomy comes from open data. All of it allows commercial use with credit:

| Source | Used for | Licence |
|---|---|---|
| BodyParts3D 4.0 (Database Center for Life Science) | all body meshes except the lungs | CC BY 4.0 |
| HuBMAP Human Reference Atlas, Lung (Male) v1.4 | the lung surfaces | CC BY 4.0 |
| Uberon | definitions and synonyms | CC BY 3.0 |
| NCI Thesaurus (OBO edition) | descriptions | CC BY 4.0 |
| Foundational Model of Anatomy (FMA), University of Washington | part IDs, names and hierarchy | credit wording being finalised |

Apps must show the exported `attribution` string. The full credits and the list of changes made to the data are in
[`packages/human-body/ATTRIBUTION.md`](packages/human-body/ATTRIBUTION.md).

The code is open source under the MIT licence, as declared in the package manifest. The LICENSE file and copyright
holder will be added before the first public release.

> **Illustrative, not diagnostic.** The models show typical anatomy from reference bodies. They are not medical
> images and are not for diagnosis or treatment.

## Contributing

Issues and pull requests are welcome. Before opening a pull request, run the checks:

```bash
pnpm test           # unit tests: pipeline and package
pnpm -r typecheck
pnpm test:e2e       # browser tests against the web demo
```
