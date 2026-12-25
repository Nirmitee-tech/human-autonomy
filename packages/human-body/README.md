# 3D Human Body and Anatomy Viewer for React and React Native

[![npm version](https://img.shields.io/npm/v/@nirmitee/human-body.svg)](https://www.npmjs.com/package/@nirmitee/human-body)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/Nirmitee-tech/human-autonomy/blob/main/LICENSE)
![Platforms: web, iOS, Android](https://img.shields.io/badge/platforms-web%20%7C%20iOS%20%7C%20Android-informational)
![TypeScript](https://img.shields.io/badge/types-TypeScript-3178c6.svg)

**`@nirmitee/human-body`** is an open-source, interactive **3D human anatomy component** for React, React Native and
Expo, built on three.js. It shows a male or a female body, as a baby, a kid, a young adult or an old person, in eight layers: skeleton, muscles, organs, arteries, veins,
nerves, lymphatic system and skin. Tap any of about 2,100 parts, and your app gets its name, ID, side, body region and
description.

Use it as a 3D muscle map, as a body map for pain and symptoms, or as an anatomy explorer.

![3D human body in React, layer by layer: skeleton, muscles, organs, arteries and veins, skin, and these layers together](https://raw.githubusercontent.com/Nirmitee-tech/human-autonomy/main/docs/images/layers-lineup.png)

## Quick start

```sh
npm install @nirmitee/human-body three @react-three/fiber
```

```tsx
import { useState } from 'react';
import { HumanBody, attribution } from '@nirmitee/human-body';

export function Viewer() {
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <div style={{ height: 600 }}>
      <HumanBody
        sex="male"
        systems={['skeleton', 'muscles']}
        selectedIds={selected}
        onPartPress={(part) => setSelected([part.id])}
      />
      <small>{attribution}</small>
    </div>
  );
}
```

That is a body you can rotate, zoom and tap. The 3D models load from a CDN, so there is nothing else to set up.

**Step-by-step guides:** [React (web)](https://github.com/Nirmitee-tech/human-autonomy/blob/main/docs/guides/react.md) ·
[React Native and Expo](https://github.com/Nirmitee-tech/human-autonomy/blob/main/docs/guides/react-native.md)

## Contents

- [Features](#features)
- [What you can build](#what-you-can-build): [muscle map](#3d-muscle-map-and-body-highlighter),
  [pain and symptom body map](#body-map-for-pain-and-symptoms), [anatomy explorer](#anatomy-explorer)
- [Layers and download size](#layers-and-download-size)
- [Performance](#performance)
- [Install](#install): [web](#web-react), [Expo](#expo), [bare React Native](#bare-react-native),
  [Metro setup](#metro-setup-react-native), [Next.js](#nextjs)
- [`<HumanBody>` props](#humanbody-props), [events](#events) and [handle methods](#handle-methods)
- [Age groups](#age-groups): baby, kid, young and old
- [Data API](#data-api), and its [3D-free entry](#3d-free-entry-nirmiteehuman-bodycore)
- [Model files and hosting](#model-files-and-hosting)
- [Anatomy coverage in detail](#anatomy-coverage-in-detail)
- [Questions](#questions)
- [Illustrative, not diagnostic](#illustrative-not-diagnostic)
- [Attribution](#attribution) and [licence](#licence)

## Features

- **Male and female 3D anatomy**, eight layers each, that you can combine and make see-through.
- **Four ages**: a baby, a kid, a young adult and an old person, with the `ageGroup` prop. The baby and the kid have the bones
  that have not joined yet in pieces.
- **Every part is tappable**: in the adults, 2,143 bones, muscles, organs, blood vessels, nerves and lymph nodes. Almost all have an
  [FMA](https://bioportal.bioontology.org/ontologies/FMA) ID, so a tap can be stored and matched to other data.
- **One component for the web, iOS and Android.** The same `<HumanBody>` runs in React DOM and in React Native.
- **Controlled by props.** Select, highlight, colour, hide or isolate any part or group, turn on x-ray mode, and move the
  camera to a part. It draws no buttons of its own, so your app keeps its own design.
- **A data API without 3D.** Search the parts and walk the anatomy hierarchy on a server, in a script or in a test.
- **Typed and light.** Written in TypeScript, with no dependencies of its own beyond the peers you install.
- **Neutral by default.** Genital anatomy is drawn only when you ask for it with `showGenitals`.

## What you can build

### 3D muscle map and body highlighter

For fitness and workout apps: colour the muscles an exercise trains, by part or by group, on a body the user can turn.

```tsx
<HumanBody
  sex="female"
  systems={['skeleton', 'muscles']}
  partColors={{
    [Groups.musculature]: '#cfc6bf', // every other muscle
    FMA9627: '#e4572e', // pectoralis major
    FMA37688: '#f3a712', // triceps brachii
    FMA32521: '#f7d154', // deltoid
  }}
/>
```

![3D muscle map in React: the chest, triceps and shoulder muscles coloured on the female body, front and back, and on the male body](https://raw.githubusercontent.com/Nirmitee-tech/human-autonomy/main/docs/images/muscle-map.png)

Find IDs with `searchParts('biceps brachii')`, and the group a part belongs to with `getAncestors(id)`.

### Body map for pain and symptoms

For physiotherapy, injury reports and patient intake: the user taps where it hurts, and you save the exact structure and
side instead of free text.

```tsx
<HumanBody
  sex="male"
  systems={['skin', 'skeleton', 'muscles']}
  selectedIds={painful}
  onPartPress={({ id, name, side, region }) => save({ id, name, side, region })}
/>
```

### Anatomy explorer

For medical and anatomy education: layers, x-ray mode, search, descriptions, and a camera that flies to a part.

```tsx
<HumanBody ref={body} sex="male" systems={['organs', 'skeleton']} xray highlightedIds={[Groups.heart]} />
<button onClick={() => body.current?.focus(Groups.heart)}>Show the heart</button>
```

![The nervous system and the lymphatic system in 3D, each in the male and the female body, inside see-through skin](https://raw.githubusercontent.com/Nirmitee-tech/human-autonomy/main/docs/images/nerves-lymph.png)

## Layers and download size

| Layer | `systems` name | Male parts | Female parts | Model file (male, female) |
|---|---|--:|--:|--:|
| Skeleton: bones, cartilages, discs, teeth | `'skeleton'` | 268 | 270 | 1.6 MB, 1.4 MB |
| Skin: 19 body regions | `'skin'` | 22 | 20 | 0.5 MB, 0.2 MB |
| Muscles and tendons | `'muscles'` | 403 | 403 | 2.7 MB, 2.7 MB |
| Organs, with the brain, heart and lungs | `'organs'` | 257 | 252 | 2.5 MB, 2.7 MB |
| Arteries | `'arteries'` | 424 | 422 | 1.5 MB, 1.5 MB |
| Veins | `'veins'` | 217 | 213 | 1.1 MB, 1.1 MB |
| Nerves and spinal cord | `'nervous'` | 405 | 404 | 0.8 MB, 0.9 MB |
| Lymph vessels, lymph nodes, tonsils | `'lymphatic'` | 124 | 124 | 0.4 MB, 0.4 MB |

A layer is downloaded only when `systems` asks for it. Much of the female body is the male's anatomy fitted to hers, and
most nerves and lymph vessels are drawn, not scanned: every part says how it was made. See
[Anatomy coverage in detail](#anatomy-coverage-in-detail).

## Performance

- **Small models.** The geometry is compressed (meshopt), about a third of its plain size. All eight male layers together
  are 11 MB on disk and about 9 MB from the CDN.
- **Fast to appear.** In a test with a 20 Mbit/s connection and a processor slowed down four times (Chrome on an Apple M4
  Pro), the skeleton was on screen in 1.3 seconds and all eight layers in 3.5 seconds.
- **Ready to tap at once.** The files already say where each part is, so nothing is indexed after loading.
- **Few draw calls.** Each layer is one merged mesh in a few pieces: about 22 draw calls for all eight layers.
- **Idle when still.** Frames are drawn only when something changes, which saves battery on phones.
- **No WebAssembly.** The models are unpacked in plain JavaScript, so the viewer runs on Hermes and needs no WebAssembly
  exception in your Content Security Policy.

To keep a page light, start with the layers you need and add others when the user asks, and load the viewer itself with
`React.lazy` or `next/dynamic` when it is not the first thing on the page.

## Install

The package has peer dependencies, so your app installs React, three.js and React Three Fiber itself:
`react` (>=19 <19.4), `three` (>=0.187) and `@react-three/fiber` (^9.8).

### Web (React)

```sh
npm install @nirmitee/human-body react react-dom three @react-three/fiber
```

`<HumanBody>` fills its parent (`width: 100%; height: 100%`), so give the parent a height.

### Expo

```sh
npx expo install @nirmitee/human-body three @react-three/fiber expo-gl expo-asset expo-file-system
```

React and React Native come with Expo. **React Native 0.79 or later** (Expo SDK 53 or later) is required: the
package imports `three/addons/...`, which Metro resolves through the `exports` field of three's
`package.json`, and Metro does that by default from React Native 0.79. Then
[set up Metro](#metro-setup-react-native).

### Bare React Native

React Three Fiber's native renderer runs on the Expo modules `expo-gl`, `expo-asset` and `expo-file-system`.
A bare React Native app (0.79 or later, as above) can use them after adding Expo modules support once:

```sh
npx install-expo-modules@latest
npx expo install @nirmitee/human-body three @react-three/fiber expo-gl expo-asset expo-file-system
cd ios && pod install
```

Then [set up Metro](#metro-setup-react-native).

### Metro setup (React Native)

Every React Native host app needs two Metro changes:

1. **`glb` as an asset type**, so the model file can be bundled (see
   [offline models](#offline-models-on-react-native)).
2. **One copy of three.js.** React Three Fiber's native build is CommonJS, so Metro resolves its
   `require('three')` to three's CommonJS build, while ES imports (this package, `three/addons`) get the ES
   module build. Two copies of three in one bundle break `instanceof` checks and waste memory. Pin every
   bare `three` import to the ES module build.

`metro.config.js` for Expo (this is the native demo's working config):

```js
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// 1. The models ship as GLB assets inside the package.
config.resolver.assetExts.push('glb');

// 2. One copy of three: pin every bare 'three' request to the ES module build.
const threeModule = path.join(path.dirname(require.resolve('three')), 'three.module.js');
const upstreamResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'three') return { type: 'sourceFile', filePath: threeModule };
  return (upstreamResolve ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
```

In a bare React Native app whose `metro.config.js` uses `@react-native/metro-config`, make the same two
changes to the config object it builds (`getDefaultConfig(__dirname)` returns one with `resolver.assetExts`
and an optional `resolver.resolveRequest`).

Metro compiles the package's TypeScript source (see [How the package resolves](#how-the-package-resolves));
the Babel preset your app already uses handles it, so there is nothing else to set up.

**TypeScript on React Native.** The package's types describe the web `style` (CSS properties) unless
TypeScript looks for `.native` files first. Add this to your app's `tsconfig.json` to type `style` as a
React Native `StyleProp<ViewStyle>`:

```json
{ "compilerOptions": { "moduleSuffixes": [".native", ""] } }
```

### Next.js

`<HumanBody>` uses React state, effects and WebGL, so render it from a Client Component:

```tsx
'use client';
import { HumanBody } from '@nirmitee/human-body';

export default function Viewer() {
  return <HumanBody sex="male" />;
}
```

On the server it renders only its wrapper `<div>` and an empty `<canvas>`; the model loads in the browser. To
skip server rendering of the viewer altogether, load it with `next/dynamic` (also from a Client Component):

```tsx
'use client';
import dynamic from 'next/dynamic';

const HumanBody = dynamic(() => import('@nirmitee/human-body').then((m) => m.HumanBody), { ssr: false });
```

The web build is plain ES modules with fully specified imports and no JSON imports, so it loads both when
Next bundles it for the server (App Router) and when Next hands `node_modules` to Node (Pages Router).

In a **Server Component**, import the data API from
[`@nirmitee/human-body/core`](#3d-free-entry-nirmiteehuman-bodycore). The main entry also exports the
viewer, which pulls in React Three Fiber and three.js, and that does not belong in server code:

```tsx
// app/parts/[id]/page.tsx: a Server Component
import { getPart } from '@nirmitee/human-body/core';

export default async function PartPage({ params }: { params: Promise<{ id: string }> }) {
  const part = getPart((await params).id);
  return part ? <h1>{part.name}</h1> : <p>Unknown part</p>;
}
```

## `<HumanBody>` props

Only `sex` is required. Array and object props are compared by content, so passing a fresh array on every
render does not reset anything.

| Prop | Type | Default | What it does |
|---|---|---|---|
| `sex` | `'male' \| 'female'` | (required) | Which body. Both have the same eight layers. |
| `ageGroup` | `AgeGroup` | `'young'` | Which age's body: `'baby'` (0–2), `'kid'` (3–12), `'young'` (13–59) or `'old'` (60 and over). Each has all eight layers for both sexes. See [Age groups](#age-groups). For a person's age, use `ageGroupOf`. |
| `systems` | `SystemId[]` | `['skeleton']` | Body systems to show. Unknown names report `unknown-system`; known ones without a model report `model-unavailable`. |
| `selectedIds` | `string[]` | none | Controlled selection: part or group IDs (a group selects all its parts). Selected parts get a blue tint. |
| `highlightedIds` | `string[]` | none | Softer emphasis than selection (amber tint). Selection wins where both apply. |
| `partColors` | `Record<string, string>` | none | Colour per part or group ID, as a CSS colour string (`'#e4572e'`, `'rgb(…)'`, `'red'`). A part's own colour beats its nearest group's. |
| `hiddenIds` | `string[]` | none | Parts or groups to hide. Hidden parts cannot be tapped. |
| `isolateIds` | `string[]` | none | Show only these parts or groups (and their children). `hiddenIds` still applies inside them. An empty array, or one holding only unknown IDs, isolates nothing. |
| `xray` | `boolean` | `false` | Everything not selected or highlighted becomes translucent. Translucent parts can still be tapped, but an opaque part behind them wins. |
| `systemOpacity` | `Partial<Record<SystemId, number>>` | none | Opacity per layer, 0-1. Values outside it are clamped, and non-numbers and unknown keys ignored, each with a development warning; `undefined` means the default. Default 1, except skin is 0.3 when shown with another system. Selected and highlighted parts stay at 1; `xray` caps the rest at 0.15. Parts below 0.5 are see-through for taps: a solid part behind them wins. At 0 (after clamping) a layer's parts are neither drawn nor tappable, except its selected and highlighted parts. |
| `showGenitals` | `boolean` | `false` | Show parts marked sensitive. While false they are neither drawn nor tappable, whatever the other props say, and the skin's groin is drawn as a smooth neutral surface (taps on it report Skin of pelvis). It does nothing in the baby's and the kid's bodies, which have no such parts. |
| `initialView` | `View` | `'front'` | `'front' \| 'back' \| 'left' \| 'right' \| 'top'`: where the camera frames the body from on load and on `resetCamera()`. Any other value means `'front'` (with a console warning in development builds). |
| `assetBaseUrl` | `string` | `DEFAULT_ASSET_BASE` | Base URL of the model files; the viewer loads `<assetBaseUrl>/<sex>/<ageGroup>/<system>.glb` (for example `male/young/skeleton.glb`). See [hosting](#model-files-and-hosting). |
| `modelUrls` | `ModelUrls` | none | Exact URL per model, keyed `'male/young/skeleton'` etc. (for example a bundled local file); beats `assetBaseUrl`. |
| `onPartPress` | `(part, info) => void` | none | A tap on a part. See [Events](#events). |
| `onPartHover` | `(part \| null) => void` | none | The part under the mouse changed. Web only. |
| `onReady` | `() => void` | none | Loading is over: the requested models have loaded, failed to load, or there was nothing to load. See [Events](#events). |
| `onError` | `(error: HumanBodyError) => void` | none | A problem with the props or a model. |
| `style` | web: `CSSProperties`; native: `StyleProp<ViewStyle>` | fills the parent | Style of the wrapper (`<div>` on the web, `<View>` on React Native). |
| `className` | `string` | none | Class of the wrapper `<div>`. Web only; ignored on React Native. |
| `ref` | `Ref<HumanBodyHandle>` | none | Camera controls; see [Handle methods](#handle-methods). |

Unknown IDs in `selectedIds`, `highlightedIds`, `hiddenIds`, `isolateIds` and the keys of `partColors` are
skipped and reported as `unknown-id`.

The camera orbits with one finger or the left mouse button, zooms with a pinch or the wheel, and pans with two
fingers or the right mouse button. Zoom and pan are limited so the body cannot be lost off-screen.

## Events

**`onPartPress(part, info)`** fires for a tap or click on a visible part. `part` is the `BodyPart`; `info` is
a `PartPressInfo`:

```ts
type PartPressInfo = {
  point: [number, number, number]; // world-space hit point, metres (Y up, feet at y = 0)
  screen: { x: number; y: number }; // canvas pixels from the top-left corner
  sex: Sex;
  system: SystemId;
};
```

- A tap that hits nothing fires nothing; there is no "deselect" event, so your app decides what an empty tap
  means.
- A drag (more than 6 px of movement) rotates the camera and is not a tap.
- The nearest opaque part wins. In x-ray mode a selected or highlighted (opaque) part wins over translucent
  parts in front of it; with no opaque part under the pointer, the nearest translucent one is picked.
- `onPartPress` does not change the selection by itself: set `selectedIds` from it if you want tap-to-select.

**`onPartHover(part | null)`** fires on the web when the part under the mouse changes, and with `null` when the
mouse leaves the body. It never fires on React Native (there is no mouse); leaving it out also saves the
per-move hit test.

**`onReady()`** fires once per distinct set of requested models, when loading is over. The ref is attached by
then, so calling `focus` from it works. It also fires when there is nothing to load (for example
`systems={[]}`) and after a model failed to load, in both cases together with `onError`
(`model-unavailable` or `model-load-failed`), so loading spinners can stop. `onReady` alone does not mean a
model is on screen: check `onError` for what is missing.

**`onError(error)`** receives a `HumanBodyError` (an `Error` with `code` and `details`). Each problem is
reported once, until it goes away and comes back.

| `code` | When | `details` |
|---|---|---|
| `unknown-sex` | `sex` is not `'male'` or `'female'`. | `{ sex }` |
| `unknown-age-group` | `ageGroup` is not one of the four groups. The `'young'` body renders. | `{ ageGroup }` |
| `unknown-system` | A `systems` entry is not a known system, or `systems` is not an array (then `['skeleton']` is used). | `{ system }` or `{ systems }` |
| `model-unavailable` | The sex, age group and system are valid but no model exists for that combination. In this version every combination has one. Nothing renders for it: no other age or sex takes its place. | `{ sex, ageGroup, system }` |
| `unknown-id` | An ID in a prop, or passed to `focus`, is not a part or group. | `{ id }` |
| `model-load-failed` | A model file could not be downloaded or parsed, or holds another layer than the one asked for (e.g. a `modelUrls` entry under the wrong key). Asking for the model again (after it was no longer requested) retries. | `{ sex, ageGroup, system, url }` |

## Handle methods

Pass a ref to control the camera:

```tsx
const body = useRef<HumanBodyHandle>(null);
<HumanBody ref={body} sex="male" onReady={() => body.current?.focus('FMA24474')} />;
```

| Method | What it does |
|---|---|
| `focus(id)` | Animates the camera to fit a part or group (for example `Groups.skull`). Unknown IDs call `onError` with `unknown-id`; IDs with no mesh in the body shown (the coccyx in the male, the xiphoid process in the female) do nothing. |
| `setView(view)` | Animates the camera to frame the whole body from `'front'`, `'back'`, `'left'`, `'right'` or `'top'`. Any other value is ignored (with a console warning in development builds). |
| `resetCamera()` | Animates back to the whole body from `initialView`. |

## Data API

The catalog ships inside the package, so these work offline and without rendering anything. The parts,
groups and models they return are frozen (read-only; writing to them throws in strict mode), so one
caller cannot change what another sees: copy one (`{ ...part }`) before changing it.

| Export | What it does |
|---|---|
| `getPart(id)` | The `BodyPart` or `BodyGroup` with this ID, or `undefined`. |
| `listParts(filter?)` | Parts matching a `PartFilter`: `{ sex?, ageGroup?, system?, kind?, region?, side? }`. `sex` keeps parts that have a mesh for that sex; `ageGroup` keeps the parts that age's body has (none for a group without models). |
| `searchParts(query, limit = 20)` | Parts whose name or synonyms match `query`: case- and accent-insensitive, every word as a prefix. Exact name first, then name prefix, then name words, then synonyms; shorter names first within each. |
| `getChildren(id)` | A group's children: child groups first, then parts. `[]` for a part or unknown ID. |
| `getAncestors(id)` | The groups above a part or group, from its layer's root (such as `Groups.skeleton` or `Groups.musculature`) down. |
| `getAvailableModels()` | The models that exist: `ModelInfo[]` (`{ sex, ageGroup, system, file, representsAge, reshapedFrom? }`). In this version `skeleton.glb`, `skin.glb`, `muscles.glb`, `organs.glb`, `arteries.glb`, `veins.glb`, `nervous.glb` and `lymphatic.glb`, each under `male/` and `female/`, in `baby/`, `kid/`, `young/` and `old/`. |
| `AGE_GROUPS` | The age groups, youngest first: `{ id, ages }[]`, with each group's first and last age in whole years (`old` ends at `Infinity`). |
| `ageGroupOf(age)` | The `AgeGroup` for an age in years (12.5 counts as 12), or `undefined` when it is not a number from 0 up. |
| `partInAgeGroup(part, ageGroup)` | Whether that age's body has the part: the baby and the kid have no `adultOnly` part, the baby no teeth, and both have some bones in pieces instead of whole (`ageGroups`). Use it to filter `searchParts` for the body you show. |
| `kindInAgeGroup(part, ageGroup)` | The part's `kind` in that age's body: `'cartilage'` for a bone that has not turned to bone yet (`cartilageIn`), such as the baby's kneecaps, and `part.kind` otherwise. `listParts({ ageGroup, kind })` goes by it. |
| `expandIds(ids)` | `{ partIds, unknownIds }`: groups expanded to their parts, and a bone that a child has in pieces to itself and its pieces; duplicates removed. |
| `Groups` | IDs of common groups: `skeleton`, `axialSkeleton`, `appendicularSkeleton`, `skull`, `vertebralColumn`, `ribCage`, `sternum`, `teeth`, `rightUpperLimb`, `leftUpperLimb`, `rightLowerLimb`, `leftLowerLimb`, `rightHand`, `leftHand`, `rightFoot`, `leftFoot`; the skin layer's roots, `skin` and `hair`; the muscles layer's root, `musculature`; the organs layer's root and groups, `organs`, `heart`, `brain`, `respiratorySystem`, `rightLung`, `leftLung`, `alimentarySystem`, `liver`, `urinarySystem`, `genitalSystem`, `visualSystem` and `endocrineSystem`; the arteries layer's root and trees, `arteries`, `systemicArterialTree` and `pulmonaryArterialTree`; the veins layer's root and trees, `veins`, `systemicVenousTree`, `pulmonaryVenousTree` and `portalVein`; the nervous layer's root and groups, `nervousSystem`, `spinalCord`, `cranialNerves`, `spinalNerves` and `autonomicNervousSystem`; and the lymphatic layer's root and groups, `lymphaticSystem`, `lymphaticVessels` and `lymphNodes`. |
| `attribution` | The credit line you must show; see [Attribution](#attribution). |
| `VERSION` | This package's version, e.g. `'0.2.0'`. |
| `DEFAULT_ASSET_BASE` | The default model location: this version's `assets` folder on jsDelivr. |
| `modelUrl(model, { assetBaseUrl?, modelUrls? })` | The URL `<HumanBody>` would load for a `ModelInfo`. |
| `createCatalog(data)` | A catalog (all of the lookup functions above) over your own `CatalogData`, or over an array of them (for example one per layer), merged into one: their parts, groups and models together. An ID may appear only once across the array; a duplicate throws. It keeps a frozen copy of `data`. The exported functions use the bundled data. |
| `validateProps({ sex, ageGroup, systems }, catalog)` | The `HumanBodyError`s those props would report and the models they would load, without rendering. |
| `resolveVisuals(catalog, partIds, inputs)` | How each part would be drawn (`PartVisual`: visible, emphasis, colour, opacity) for the selection props in `inputs` (a `ViewInputs`, which also takes `xray`, `systemOpacity`, `showGenitals` and `systems`, the systems drawn), plus their unknown IDs. `opacity` is the part's layer opacity (as `layerOpacities` gives it), capped at 0.15 by `xray`, and 1 for a selected or highlighted part. `visible` is false for a part that is hidden, outside the isolated set, sensitive while `showGenitals` is not true, or in a layer at opacity 0 (unless selected or highlighted): such a part is neither drawn nor tappable. |
| `layerOpacities(shownSystems, systemOpacity)` | `(shownSystems: readonly SystemId[], systemOpacity: Record<string, unknown> \| undefined) => { opacity: Record<SystemId, number>; warnings: string[] }`. Each layer's opacity as `<HumanBody>` resolves it: 1, except the skin at 0.3 when `shownSystems` holds the skin and another system; a `systemOpacity` value wins, clamped to 0–1 (non-numbers and unknown keys are skipped). `warnings` are the development warnings those `systemOpacity` values give. Pass as `shownSystems` the systems drawn: those with a model for the sex (`getAvailableModels()`). It is the layer opacity before `xray`: the viewer then draws each part that is neither selected nor highlighted at the lower of it and 0.15 (`resolveVisuals` gives the per-part result). Use it to start an opacity control where the viewer is. |
| `HumanBodyError` | The error class passed to `onError`; `code` is an `IssueCode`. |
| `HumanBody` | The component. |

`getPart` and `searchParts` are not filtered by sex: they also find parts with no mesh in the body you show (the
xiphoid process while the female body is shown; her sixth lumbar vertebra while the male is), and `focus` on such a
part does nothing. Check `part.models[sex]`, or use `listParts({ sex })`. They are not filtered by age either: for the kid,
filter with `partInAgeGroup(part, 'kid')`, or use `listParts({ sex, ageGroup: 'kid' })`. `listParts()` without an `ageGroup`
gives the parts of every age, a child's pieces of bone among them.

A part looks like this:

```ts
getPart('FMA24474');
// {
//   id: 'FMA24474', name: 'Right femur', system: 'skeleton', kind: 'bone', side: 'right',
//   region: 'Lower limb', path: ['FMA23881', 'FMA71222', 'FMA24169', 'FMA24174'],
//   models: {
//     male: { dataset: 'BodyParts3D 4.0', method: 'source-mesh', licence: 'CC BY 4.0', sourceIds: [...] },
//     female: { dataset: 'HuBMAP VH_F v1.10', method: 'registered-mesh', licence: 'CC BY 4.0', sourceIds: ['VH_F_femur_R', ...] },
//   },
//   description: 'The upper leg bone positioned between the pelvis and the knee.',
//   synonyms: ['thigh bone', 'femur'],
// }
```

- `id`: an [FMA](https://bioportal.bioontology.org/ontologies/FMA) ID (`FMA24474`) for almost every part and group. Where
  the FMA has no concept, the ID is this package's own: `variant:` for the female donor's sixth lumbar vertebra and its
  disc, and `own:` in the nervous and lymphatic layers (such as `own:right-brachial-plexus`) and for some of a child's
  pieces of bone (such as `own:left-half-of-arch-of-axis`). Those IDs mean nothing outside this package.
- `kind`: `'bone' | 'cartilage' | 'disc' | 'tooth' | 'membrane' | 'skin' | 'hair' | 'muscle' | 'tendon' | 'organ' | 'artery' | 'vein' | 'nerve' | 'ganglion' | 'spinal-cord' | 'lymph-vessel' | 'lymph-node'`
  (the skeleton uses the first five, `'membrane'` for the baby's soft spot only, the skin `'skin'` and `'hair'`, the muscles `'muscle'` and `'tendon'`, the organs `'organ'`, the arteries `'artery'`, the veins `'vein'`, the nervous system `'nerve'`, `'ganglion'` and `'spinal-cord'`, the lymphatic system `'lymph-vessel'`, `'lymph-node'` and, for the tonsils, `'organ'`).
  `side`: `'left' | 'right' | 'midline'`.
- `sensitive`: `true` on parts that `<HumanBody>` neither draws nor taps unless `showGenitals` is set; absent on
  every other part.
- `adultOnly`: `true` on the parts a child's body leaves out: every sexual or reproductive part and its vessels.
  Absent on every other part.
- `ageGroups`: the age groups whose bodies have the part, on a bone that a child has in pieces and on those pieces. Absent on
  every other part.
- `partOf`: on a piece, the ID of the whole bone it grows into. An ID prop that holds the whole bone's ID works on its pieces too.
- `cartilageIn`: the age groups in which this bone is still cartilage. Absent on every other part.
- `region`: for the skeleton, `'Skull'`, `'Ear'`, `'Neck'`, `'Vertebral column'`, `'Thoracic cage'`,
  `'Pectoral girdle'`, `'Upper limb'`, `'Pelvic girdle'`, `'Lower limb'` or `'Teeth'`; for the other layers, a body region: `'Head'`, `'Neck'`, `'Thorax'`, `'Abdomen'`, `'Pelvis'`, `'Back'`, `'Upper limb'` or
  `'Lower limb'`. A muscle's region follows FMA's classes: the trapezius, deltoid and pectoralis major are
  muscles of the upper limb. The region of a vessel, a nerve or a spinal cord segment is where it lies.
- `defaultColor`: optional, `#rrggbb`: the colour the part is drawn in unless `partColors` says otherwise. Present on
  every organ part, absent on the parts of the other layers.
- `path`: group IDs from the system root down to the part's own group.
- `models`: one entry per sex that has a mesh for the part, with its source dataset, its licence and how it was made
  (`method`): `'source-mesh'` (the dataset's own mesh), `'registered-mesh'` (a dataset's mesh moved into this body),
  `'ct-segmentation'` (outlined in a CT scan), `'template-fit'` (the male's part fitted to the female body), `'divided'`
  (a piece of a child's bone, cut from the whole one along lines drawn from anatomy references) or `'drawn'` (drawn for this package, not from a scan). To tell your users which parts are illustrative routes, check for `'drawn'`.

Exported types: `BodyPart`, `BodyGroup`, `PartModel`, `ModelInfo`, `CatalogData`, `Sex`, `SystemId`, `View`,
`Catalog`, `PartFilter`, `IssueCode`, `ViewInputs`, `PartVisual`, `HumanBodyProps`, `HumanBodyHandle`,
`PartPressInfo`, `ModelUrls`.

### 3D-free entry: `@nirmitee/human-body/core`

`@nirmitee/human-body/core` exports the data API without the viewer: nothing it loads imports React, React
Native or three.js, so it needs none of them installed. Use it wherever only the data matters:

- **Next.js Server Components** and other server code (see [Next.js](#nextjs));
- **plain Node** scripts: `node -e "import('@nirmitee/human-body/core').then((m) => console.log(m.getPart('FMA24474').name))"`
  prints `Right femur`;
- **tests** of your own code, without a WebGL or React Three Fiber setup.

```ts
import { getPart, searchParts, Groups, attribution, type BodyPart } from '@nirmitee/human-body/core';
```

It exports `getPart`, `listParts`, `searchParts`, `getChildren`, `getAncestors`, `getAvailableModels`,
`AGE_GROUPS`, `ageGroupOf`, `partInAgeGroup`, `kindInAgeGroup`, `expandIds`, `createCatalog`, `Groups`, `attribution`, `validateProps`, `HumanBodyError`, `SYSTEM_IDS`,
`resolveVisuals` and `layerOpacities`, plus the data types (`BodyPart`, `BodyGroup`, `PartModel`, `ModelInfo`,
`CatalogData`, `Sex`, `SystemId`, `View`, `Catalog`, `PartFilter`, `IssueCode`, `ViewInputs`, `PartVisual`). These
are the same functions as the main entry's, over the same catalog. The viewer (`HumanBody`, `HumanBodyProps`,
`HumanBodyHandle`, `PartPressInfo`), `VERSION`, `DEFAULT_ASSET_BASE`, `modelUrl` and `ModelUrls` come only
from the main entry.

## Age groups

![3D skeletons of a baby, a kid, a young adult and an old person, male and female, drawn to the same scale](https://raw.githubusercontent.com/Nirmitee-tech/human-autonomy/main/docs/images/ages.png)

```tsx
<HumanBody sex="female" ageGroup="kid" />
```

| `ageGroup` | Ages | Models | Shown at |
|---|---|---|---|
| `'baby'` | 0–2 | all eight layers, both sexes | 1 year |
| `'kid'` | 3–12 | all eight layers, both sexes | 8 years |
| `'young'` (default) | 13–59 | all eight layers, both sexes | 30 (male), 59 (female) |
| `'old'` | 60 and over | all eight layers, both sexes | 75 years |

`ageGroupOf(age)` gives the group for an age in years. Each group is one body: it does not change with the age inside its range.

**The baby and the kid are the adult, reshaped** (`reshapedFrom: 'young'`), not a scan of a child. Every part keeps its ID, and
the ID of a bone that a child has in pieces works on its pieces, so your selections, colours and lists work on all of them.

- **What is a child's:** height (WHO median at 1 and at 8 years), and the size of the head, trunk, arms, hands, legs and feet,
  each within 4% of the averages Snyder et al. measured in 1977. For the baby, some of these are worked out from fewer
  measures. Everything inside is carried along.
- **The bones that have not joined yet are in pieces**, each one tappable, with its own name and cartilage between:

  | Body | Male skeleton parts | Male bones | Female skeleton parts | Female bones |
  |---|--:|--:|--:|--:|
  | Baby | 333 | 243 and 23 still cartilage | 338 | 247 and 22 still cartilage |
  | Kid | 279 | 209 and 2 still cartilage | 281 | 210 and 2 still cartilage |
  | Young and old | 268 | 203 | 270 | 204 |

  In the baby these are the hip bones, the sacrum, every other vertebra, the body of the sternum and the occipital bone. The soft
  spot at the top of the skull (the anterior fontanelle) is open, and the kneecaps, most wrist bones and some foot bones are
  still cartilage. In the kid they are the hip bones and the sacrum, and the pisiforms are still cartilage. The lines are drawn
  from anatomy references, not from a scan, and bones join at different ages in different children.
  ![A baby's skeleton in 3D, with its bones in pieces and the cartilage in blue, the soft spot of the skull from above, and the hips and sacrum up close](https://raw.githubusercontent.com/Nirmitee-tech/human-autonomy/main/docs/images/baby-bones.png)

- **What is still an adult's:** the ends of the long bones, the hands and the feet (no growth plates and no separate bone ends),
  the skull's other soft spots and its seams, the shapes of the pieces themselves, the kid's teeth (a full adult set, no milk teeth), and organs in an adult's proportions to the body around
  them. A baby's liver and head hair, for example, differ from these. The baby stands as the adult does. Do not use them to
  teach growth or child development.
- **What is left out:** a child's body has no sexual or reproductive anatomy at all: 25 of the male's parts and 14 of the
  female's (`adultOnly`). The chest and groin are plain, for both sexes alike, and `showGenitals` does nothing. The baby also
  has no teeth, where a real one-year-old has a few milk teeth.

**The old body is the adult, aged** (`reshapedFrom: 'young'`), not a scan of an older person. It has every part the adult has,
with the same IDs, and `showGenitals` works as it does there.

- **What has changed:** the upper back is rounder and the body 4 cm shorter, all of it in the spine. The thighs, calves and
  arms are thinner, by the difference between the age groups in US survey data. His waist is wider, his ears are longer, his
  hair is grey, and the face sags a little.
- **What has not:** the bones keep their length and thickness, so there is no bone loss or worn joints. The organs, vessels and
  nerves are the adult's, moved with the body. The skin has no wrinkles. Do not use it to teach how the body ages.
- **How far the back rounds is our choice**, within what studies report. It varies much between people.

Each age's files are about as large as the adult's (11 MB for all eight layers of either sex), and only the body you show is
downloaded.

## Model files and hosting

Each layer's 3D model is a separate file, `assets/<sex>/<ageGroup>/<system>.glb` (for example `assets/male/young/skeleton.glb`), so it does
not bloat your JavaScript bundle. The sizes are in [Layers and download size](#layers-and-download-size).
`<HumanBody>` loads only the layers `systems` asks for, from one of three places.

**Default: jsDelivr.** Without `assetBaseUrl` or `modelUrls`, the model loads from `DEFAULT_ASSET_BASE`,
which is this exact package version's files on the jsDelivr npm CDN:

```
https://cdn.jsdelivr.net/npm/@nirmitee/human-body@<installed version>/assets/male/young/skeleton.glb
```

The URL is pinned to the installed version, so the model always matches the catalog. This needs the version to
be published on the public npm registry; for a private registry or a build you have not published, host the
files yourself.

**Self-hosting.** Copy the package's `assets` folder to your static files and point `assetBaseUrl` at it:

```sh
cp -R node_modules/@nirmitee/human-body/assets public/assets
```

```tsx
<HumanBody sex="male" assetBaseUrl="/assets" />
```

The viewer loads `<assetBaseUrl>/<sex>/<ageGroup>/<system>.glb`. Copy the folder again when you upgrade the package. If
the files live on another origin, that server must send CORS headers, because the model is fetched by script.

**Exact URLs.** `modelUrls` sets the URL of single models and beats `assetBaseUrl`:

```tsx
<HumanBody sex="male" modelUrls={{ 'male/young/skeleton': 'https://cdn.example.com/skeleton-v1.glb' }} />
```

### Offline models on React Native

To ship the model inside the app instead of downloading it, require the GLB (this needs `glb` in Metro's
`assetExts`, see [Metro setup](#metro-setup-react-native)), turn it into a local file with `expo-asset`, and
pass that file through `modelUrls`. This is what the native demo does:

```tsx
import { HumanBody } from '@nirmitee/human-body';
import { Asset } from 'expo-asset';
import { useEffect, useState } from 'react';

const SKELETON = require('@nirmitee/human-body/assets/male/young/skeleton.glb');

export function OfflineBody() {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    Asset.fromModule(SKELETON)
      .downloadAsync()
      .then((asset) => setUri(asset.localUri));
  }, []);
  // Mount only once the local file exists, so the viewer never tries the CDN.
  return uri ? <HumanBody sex="male" modelUrls={{ 'male/young/skeleton': uri }} /> : null;
}
```

Do the same for each layer you show (`'male/young/skin'` for the skin, `'male/young/muscles'` for the muscles, `'male/young/organs'` for the organs, `'male/young/arteries'` for the arteries, `'male/young/veins'` for the veins, `'male/young/nervous'` for the nerves, `'male/young/lymphatic'` for the lymphatic system). Each
bundled layer adds its [file size](#layers-and-download-size) to your app: 1.6 MB for the male skeleton, 11 MB for all
eight male layers. In Expo Go
and development builds, `downloadAsync` fetches it from the dev server once; release builds take it from the
app binary without a network request.

## Anatomy coverage in detail

Both models include the skeleton, skin, muscles, organs, arteries, veins, nerves and lymphatic system. Every part says how it was made, in `models.male.method` and `models.female.method`. Much of the female model is the male's anatomy fitted to her body (`'template-fit'`); `'registered-mesh'` and `'ct-segmentation'` mark what is her own. Most nerves and nearly all of the lymphatic system are `'drawn'` in both bodies: illustrative, and not from a scan.

- **Skeleton** (`'skeleton'`): 277 parts (bones, cartilages, intervertebral discs and teeth) in 52 groups. The baby and the kid
  have some of the bones in pieces, 126 more parts in the catalog (see [Age groups](#age-groups)).
  - **Male:** 268 parts have a mesh. The coccyx and the six ear ossicles are in the catalog but have no mesh in this
    model.
  - **Female:** 270 parts have a mesh (the coccyx has only this one). The xiphoid process and the six ear ossicles have
    no female mesh. The female donor had a sixth lumbar vertebra, so the catalog holds two extra parts for it, the
    sixth lumbar vertebra and its disc. Their IDs start with `variant:` and they have `variant: true`.
  - **How the female skeleton is made.** Her own geometry is the spine, discs, sacrum, coccyx, sternum and
    manubrium, and the leg bones (femurs, tibias, fibulas, patellas): HuBMAP meshes made from her data. Both hip bones come from her CT segmentation. Every other
    bone is a BodyParts3D male bone warped onto her CT-segmented bones (skull and teeth, hyoid, ribs, costal
    cartilages, clavicles, scapulae, humeri, forearms and hands, feet), so it has her size and shape and a smooth
    surface. All of it is re-posed to the male standing pose, with her shoulders lowered to the male's. Each part's
    `models.female` names where its geometry comes from: `'HuBMAP VH_F v1.10'` (method `'registered-mesh'`) for her
    atlas meshes, `'VHF CT'` (method `'ct-segmentation'`) for the hip bones, `'BodyParts3D 4.0'` (method `'template-fit'`) for the fitted templates; [`ATTRIBUTION.md`](./ATTRIBUTION.md)
    lists them and their `sourceIds`.
- **Skin** (`'skin'`): 23 parts in 7 groups.
  - **Male:** 22 parts have a mesh. **No ears:** BodyParts3D's skin surface has no auricles, so his skin has none; the
    ears ship as the organ External ear, in the organs layer.
  - **Female:** 20 parts have a mesh: the 19 regions and Skin of female external genitalia. She has no hair: the
    hair meshes are the male's. Her skin is HuBMAP's, made from her data, moved from the pose she was scanned in to
    the standing pose of her skeleton. It has ears. Below the ankles it is the male's skin fitted to her foot bones, because
    HuBMAP's has no separate toes: `models.female` of Skin of right foot and Skin of left foot says
    `'BodyParts3D 4.0'` and `'template-fit'`, and of every other region `'HuBMAP VH_F v1.10'` and `'registered-mesh'`.
  - 19 body regions, each an FMA "Skin of …" concept: head, neck, anterior chest, abdomen, back, pelvis and
    buttock, and each side's arm, forearm, hand, thigh, leg and foot. Together they are one seamless surface.
  - Skin of male external genitalia (his only), Skin of female external genitalia (hers only), and two kinds of hair
    (his only): hair of head and pubic hair.
  - The groups are `Groups.skin` (the skin of the trunk and of each limb under it) and `Groups.hair`.
  - **Neutral by default.** The genital skin and pubic hair are marked `sensitive`, and are drawn only when
    `showGenitals` is true. Otherwise the groin is drawn as a smooth, mannequin-like surface, which belongs to
    Skin of pelvis: a tap on it reports that part.
  - Shown with another layer, the skin is see-through (opacity 0.3) unless `systemOpacity` says otherwise.
- **Muscles** (`'muscles'`): 403 parts in 271 groups, all with a mesh, under one root, `Groups.musculature`.
  - The female layer has the same parts. Six are her own, the left and right gluteus maximus, medius and minimus,
    segmented from the donor CT; the others are the male's, fitted to her body (`method: 'template-fit'`).
  - The layer includes 398 muscles (kind `'muscle'`): whole muscles, and the heads and parts BodyParts3D models separately (such as
    the long head of the biceps brachii or the clavicular part of the deltoid), each an FMA concept. Fourteen
    are sets of small muscles shown as one part, such as the lumbricals of each hand.
  - 5 tendons (kind `'tendon'`), such as the calcaneal tendons.
  - The groups follow FMA's classes of muscles: the right rectus femoris, for example, sits in Rectus femoris,
    under muscles of the anterior compartment of the thigh, of the thigh and of the lower limb.
  - Some muscles of the chest wall and spine (the three intercostal muscles, the spinalis, the thoracic rotator,
    the lumbar intertransversarii, and the interspinales and cervical intertransversarii sets) are one FMA concept
    for both sides, so a tap on either side reports the same part.
  - **Not in this model.** BodyParts3D has no mesh for some well-known muscles, so they are not in the catalog
    either, and `searchParts` finds nothing for them: the jaw muscles (masseter, temporalis and the pterygoids),
    the face muscles (occipitofrontalis, orbicularis oculi and oris, zygomaticus and buccinator), the latissimus
    dorsi, rectus abdominis, internal oblique, transversus abdominis, quadratus lumborum and pyramidalis.
- **Organs** (`'organs'`): 266 parts in 15 groups, 257 in the male body and 252 in the female, under one root, `Groups.organs`.
  Only she has the uterus and its cervix, the ovaries, the uterine tubes, the vagina and the mammary glands. Every part has
  kind `'organ'` and a default colour (`defaultColor`): by body system, with the lungs and the external ear
  (a skin tone, `#e0b49a`) having their own.
  - The groups are the body systems, each an FMA concept: `Groups.heart`, `Groups.brain`, `Groups.respiratorySystem`
    (with `Groups.rightLung` and `Groups.leftLung`), `Groups.alimentarySystem` (with `Groups.liver`, the small
    intestine and the large intestine), `Groups.urinarySystem`, `Groups.genitalSystem`, `Groups.visualSystem`,
    `Groups.endocrineSystem` and the thymus. The spleen and the external ear are parts directly under the root.
    Lymph vessels, lymph nodes and the palatine tonsils are in the lymphatic layer.
  - The heart's parts (the atrial and ventricle walls, the valve leaflets and cusps, the papillary muscles) are all
    side `'midline'`: "right ventricle" names a chamber, not a side of the body.
  - **The lungs come from HuBMAP.** BodyParts3D models only the lungs' airways, so the lung surfaces are the Human
    Reference Atlas's male lung (HuBMAP, CC BY 4.0), fitted into this body by the build: five lobes, the upper,
    middle and lower lobes of the right lung (`Groups.rightLung`) and the upper and lower lobes of the left
    (`Groups.leftLung`). Their `models.male` says so: `{ dataset: 'HuBMAP VH_M Lung v1.4', method:
    'registered-mesh', licence: 'CC BY 4.0', sourceIds: [...] }`, the `sourceIds` being HuBMAP's node names. The
    build checks that each lung holds its side's airways and does not press into the ribs, the heart wall or the
    diaphragm; [`ATTRIBUTION.md`](./ATTRIBUTION.md) describes the fit.
  - Each lung also holds its segmental bronchial trees, from BodyParts3D, inside its lobes. The main bronchi,
    trachea, larynx cartilages and nasal cartilages are in the respiratory system.
  - The brain is 89 parts: gyri, lobes, nuclei, tracts and the brain stem.
  - **Sensitive parts.** Ten parts are marked `sensitive` and drawn only when `showGenitals` is true: the glans
    penis, the corpus cavernosum and corpus spongiosum of the penis, both testes, both epididymides (they lie in the
    scrotum with the testes), both deferent ducts (they descend into the scrotum, so they would otherwise hang
    below the groin) and the urethra (its mesh runs through the prostate into the penis).
  - **Left out.** Meshes that are anatomical spaces or cavities (such as the chambers of the heart and the
    ventricles of the brain), ligaments, membranes and fasciae, and the eyebrow (facial hair:
    the skin layer ships hair of head and pubic hair only) are not parts. Nerves and ganglia are in the nervous
    layer. The external ear is shipped as an organ because the skin model has no ear.
  - **Not in this model.** BodyParts3D has no mesh for some well-known organs, so they are not in the catalog and
    `searchParts` finds nothing for them: the thyroid gland (only the thyroid cartilage), the parathyroid glands and
    the pancreatic islets.
- **Arteries** (`'arteries'`): 426 parts in 166 groups, 424 in the male body and 422 in the female, under one root, `Groups.arteries` (Arterial
  tree organ). Every part has kind `'artery'`.
  - Two subtrees: `Groups.systemicArterialTree` (the aorta and its branches, from the arch to the arteries of the
    brain, the limbs and the gut) and `Groups.pulmonaryArterialTree` (the pulmonary trunk and the arteries of the
    lung segments). Below them the groups follow FMA's classes of arteries: a branch of the abdominal aorta, the
    arteries of a limb segment, the cerebral arteries and so on, at most four levels deep.
  - Each part is one artery named as FMA names it (such as the arch of aorta, `FMA3768`), with the side its name
    gives. **For vessels named after an organ's side** (the coronary, hepatic, portal and gastric vessels), `side`
    follows the FMA name: it names the organ's side or chamber, not a side of the body, so the right coronary
    artery's branches report `'right'` although they lie left of the midline. Filter by `region` or group instead
    when you need where a vessel lies.
  - **Sensitive parts.** The dorsal arteries of the penis and the testicular arteries (four parts) are marked
    `sensitive` and drawn only when `showGenitals` is true.
- **Veins** (`'veins'`): 219 parts in 77 groups, 217 in the male body and 213 in the female, under one root, `Groups.veins` (Venous tree organ).
  Every part has kind `'vein'`.
  - Three subtrees: `Groups.systemicVenousTree` (the venae cavae and their tributaries, the azygos system and the
    veins of the limbs and head), `Groups.pulmonaryVenousTree` (the pulmonary veins and the veins of the lung
    segments) and `Groups.portalVein` (the portal vein and its branches and tributaries).
  - Sides follow the FMA name here too, including for the vessels named after an organ's side (hepatic, portal and
    gastric veins, the cardiac veins).
  - **Sensitive parts.** The deep and superficial dorsal veins of the penis and the testicular veins (six parts) are
    marked `sensitive` and drawn only when `showGenitals` is true.
  - **How the vessels were drawn.** The vessel meshes are simplified to a budget like every layer, and thin branches
    stay tubes; a branch with no description of its own (most small branches have none) simply has no `description`.
- **Nervous system** (`'nervous'`): 405 parts in 13 groups, 405 in the male body and 404 in the female, under one root,
  `Groups.nervousSystem`. Kinds are `'nerve'`, `'ganglion'` and `'spinal-cord'`.
  - **Most of it is drawn, not scanned.** 342 parts in each body were drawn for this package: tubes and nodes laid along
    that body's own bones and vessels, on the courses anatomy books describe. They show where a nerve usually runs, not
    where it ran in one person. Each one says so: `{ dataset: 'Drawn for this package', method: 'drawn',
    licence: 'CC BY 4.0', sourceIds: [...] }`.
  - **What is from a model.** The spinal cord is HuBMAP's, one part per segment (`Groups.spinalCord`): 30 from its male
    cord and 29 from its female one (hers has no S5 segment), each laid along the vertebral canal of the body it is in.
    33 nerves and ganglia round the eyes are BodyParts3D's, fitted to the female body like her other template parts.
  - The groups are `Groups.spinalCord`, `Groups.cranialNerves`, `Groups.spinalNerves` (cervical, thoracic, lumbar and
    sacral), the nerves of the neck, upper limb, trunk and lower limb, and `Groups.autonomicNervousSystem` (the
    sympathetic trunks, their neck ganglia, the splanchnic nerves and the celiac ganglion).
  - The cord ends at the first lumbar vertebra, as it does in most adults, so a lumbar or sacral segment lies above the
    bone it is named after. Its `region` is where it lies.
  - The brain is in the organs layer, not here.
  - **Not in this model.** Fine branches: the nerves inside the organs, the pelvic and other autonomic plexuses, and most
    of the small branches to muscles and skin.
- **Lymphatic system** (`'lymphatic'`): 124 parts in 14 groups, all of them in both bodies, under one root,
  `Groups.lymphaticSystem`. Kinds are `'lymph-vessel'`, `'lymph-node'` and, for the tonsils, `'organ'`.
  - **All but the two palatine tonsils are drawn**, as the nerves are, along each body's own veins, arteries and bones.
    The tonsils are HuBMAP's, a male and a female pair, made smaller to fit these throats.
  - `Groups.lymphaticVessels` holds the thoracic duct, the cisterna chyli, the right lymphatic duct, the trunks, and the
    superficial and deep vessels of the limbs and trunk. `Groups.lymphNodes` holds the node groups by region.
  - **A node part is a group of nodes** (such as the right popliteal lymph nodes), and the number drawn is not a count:
    people differ. Do not use it to locate a node.
  - The spleen and the thymus are also lymphatic organs. They are parts of the organs layer.
- `sex="female"` supports the same eight layers. Most of her muscles, organs and vessels are the male's parts fitted to her
  body, each marked `method: 'template-fit'`. She has no urethra, ovarian vessels or thyroid gland yet. A layer without a
  model for the chosen sex renders nothing and reports `model-unavailable` through `onError`; it never shows the other
  sex's model instead.
- `ageGroup` has models for all four groups: `'young'`, the adults (his body is modelled on age 30, hers on a donor of 59),
  `'baby'` (1 year), `'kid'` (8 years) and `'old'` (75): see `representsAge` and [Age groups](#age-groups).
- These eight are all the systems there are, exported as `SYSTEM_IDS`. `vascular` no longer exists: it is now
  `arteries` plus `veins`, and asking for it reports `unknown-system`.

## Questions

**How do I show a 3D human body in React?** Install the package, give `<HumanBody sex="male" />` a parent with a height,
and it renders a body you can rotate, zoom and tap. See [Quick start](#quick-start).

**Does it work with React Native and Expo?** Yes, on iOS and Android, through `expo-gl`. It needs React Native 0.79 or
later (Expo SDK 53 or later) and two lines of [Metro setup](#metro-setup-react-native).

**Is it free for commercial use?** Yes. The code is MIT, and the anatomy data allows commercial use if you credit it: show
the exported `attribution` string in your app. See [Attribution](#attribution).

**How is it different from an SVG body highlighter?** Packages such as `react-native-body-highlighter` and
`react-body-highlighter` draw a flat outline, front and back, with the main muscle groups. They are much smaller, and
enough for a simple muscle map. This package is real 3D: the user can turn the body and look through its layers, and every
bone, muscle, organ, vessel and nerve is a part of its own.

**Can I use the 3D models without React?** Yes. They are glTF files (`.glb`) in the package's `assets` folder, compressed
with the standard `EXT_meshopt_compression` extension: in plain three.js, pass a meshopt decoder to `GLTFLoader` with
`setMeshoptDecoder`. Each layer is one mesh. Its `_PART` vertex attribute is an index into the list of part IDs, which is
in the node's extras (`humanBody.parts`).

**Can I use the anatomy data on a server?** Yes: import from `@nirmitee/human-body/core`, which loads no React and no
three.js.

**Does it work offline?** Yes. Serve the models from your own site, or bundle them in your app. See
[Model files and hosting](#model-files-and-hosting).

## Illustrative, not diagnostic

The body is one generic adult reference model, built from public anatomy datasets, with short general
definitions of each part. It is for education, navigation and illustration:

- It is **not a diagnostic or medical device** and must not be used to diagnose, plan treatment or make any
  clinical decision.
- It is **not any particular person's body**. Do not present it as a patient's or user's own anatomy, even
  when your app colours or highlights parts from their data (for example with `partColors`). Say in your UI
  that the model is illustrative.
- `ageGroup` and `sex` choose among the available reference models; they do not adapt the model to a person.

## Attribution

The anatomy comes from BodyParts3D (© The Database Center for Life Science, CC BY 4.0), the lungs from the HuBMAP
Human Reference Atlas (3D Reference Organ for Lung, Male v1.4, by Kristen Browne and Heidi Schlehlein, CC BY 4.0),
the female skeleton also from the HuBMAP Human Reference Atlas (3D Reference Organ Set for United, Female v1.10, by
Kristen Browne and Heidi Schlehlein, CC BY 4.0), as are her skin, lungs, reproductive organs and mammary glands, and the Visible Human Female CT, which also supplies the gluteal muscles (Courtesy of the U.S. National Library
of Medicine), and the definitions from Uberon (CC BY 3.0) and the NCI Thesaurus OBO Edition (CC BY 4.0). These licences allow
commercial use **on the condition that you credit them**, and that duty passes to your app. Show the exported `attribution` string
where your users can find it, for example in a footer or an About screen:

```tsx
import { attribution } from '@nirmitee/human-body';

<footer>{attribution}</footer>;
```

[`ATTRIBUTION.md`](./ATTRIBUTION.md) lists every source, its licence and links, and the changes made to the
data. The `attribution` string says the models are adapted from BodyParts3D and HuBMAP, and links the
`ATTRIBUTION.md` of the installed version (on jsDelivr), so one credit line is enough for the licences' notice of
modification and licence. The package's own code is MIT-licensed.

## How the package resolves

You do not need this to use the package; it helps when something resolves unexpectedly.

| Consumer | Loads | Why |
|---|---|---|
| Web bundlers (Vite, webpack 5 and the bundlers built on them) and Node | `lib/module/index.js` (`/core`: `lib/module/core/index.js`) | Compiled ES modules. Every relative import names its file (`./HumanBody.js`), as strict ESM resolution requires, and the catalog is a JavaScript module, not JSON, so Node needs no import attribute. |
| React Native (Metro) | `src/index.ts` (`/core`: `src/core/index.ts`) | The `react-native` export condition (and `react-native` field). Metro compiles the TypeScript source and picks the `.native.tsx` files (React Native canvas, touch handling). |
| TypeScript | `lib/typescript/src/index.d.ts` (`/core`: `lib/typescript/src/core/index.d.ts`) | The `types` condition. Relative imports in the declaration files name their file (`./core/index.js`), so every `moduleResolution` mode that reads `exports` (`bundler`, `node16`, `nodenext`) resolves them. |

The package is marked `"sideEffects": false`, so a bundle that imports only the data API (`getPart`,
`searchParts`, ...) can leave out the 3D code; importing from `@nirmitee/human-body/core` guarantees it. The
catalog module is always included (about 1.58 MB, about 131 KB gzipped).

## Contributing

Issues and pull requests are welcome on [GitHub](https://github.com/Nirmitee-tech/human-autonomy). Setting up the
repository, running the demos and tests, rebuilding the models and releasing are described in
[CONTRIBUTING.md](https://github.com/Nirmitee-tech/human-autonomy/blob/main/CONTRIBUTING.md).

## Licence

The code is [MIT](./LICENSE). The anatomy data keeps its own licences (CC BY 4.0 and CC BY 3.0), which require
the credit described in [Attribution](#attribution).
