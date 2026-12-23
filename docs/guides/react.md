# Interactive 3D human body in React: step-by-step guide

This guide adds a tappable 3D human anatomy viewer to a React web app, using
[`@nirmitee/human-body`](https://www.npmjs.com/package/@nirmitee/human-body). It covers Vite, Create React App or any
webpack 5 setup, and Next.js. You will end up with a skeleton, muscles, organs, arteries, veins and skin that the user
can rotate, zoom and tap, and your app will get a structured record of every part that is tapped.

For iOS and Android, see the [React Native guide](react-native.md).

**Contents**

1. [Requirements](#1-requirements)
2. [Install the package](#2-install-the-package)
3. [Show the body](#3-show-the-body)
4. [Toggle anatomy layers and handle taps](#4-toggle-anatomy-layers-and-handle-taps)
5. [Highlight, colour, hide and isolate parts](#5-highlight-colour-hide-and-isolate-parts)
6. [Move the camera](#6-move-the-camera)
7. [Search the anatomy without 3D](#7-search-the-anatomy-without-3d)
8. [Where the 3D models load from](#8-where-the-3d-models-load-from)
9. [Next.js](#9-nextjs)
10. [Credit the data sources](#10-credit-the-data-sources)
11. [Troubleshooting](#11-troubleshooting)

## 1. Requirements

| | Version |
|---|---|
| `react`, `react-dom` | 19.0 to 19.3 |
| `three` | 0.187 or later |
| `@react-three/fiber` | 9.8 or later (9.x) |
| Bundler | Vite, webpack 5, Next.js, or anything else that reads the `exports` field of `package.json` |

To start from nothing, create a Vite app with TypeScript:

```sh
npm create vite@latest my-body-app -- --template react-ts
cd my-body-app
npm install
```

## 2. Install the package

```sh
npm install @nirmitee/human-body three @react-three/fiber
```

With pnpm: `pnpm add @nirmitee/human-body three @react-three/fiber`. With yarn:
`yarn add @nirmitee/human-body three @react-three/fiber`.

`three` and `@react-three/fiber` are peer dependencies, so your app installs them and keeps a single copy of each.
`three-mesh-bvh`, which makes taps fast, comes with the package.

## 3. Show the body

`<HumanBody>` fills its parent element, so give the parent a height:

```tsx
// src/App.tsx
import { HumanBody, attribution } from '@nirmitee/human-body';

export default function App() {
  return (
    <div style={{ height: '100vh' }}>
      <HumanBody sex="male" />
      <small>{attribution}</small>
    </div>
  );
}
```

Run `npm run dev` and open the URL it prints. The skeleton loads, and you can rotate it with the mouse or a
finger, zoom with the wheel or a pinch, and pan with the right mouse button or two fingers.

## 4. Toggle anatomy layers and handle taps

The `systems` prop chooses which layers are drawn: `'skeleton'`, `'muscles'`, `'organs'`, `'arteries'`,
`'veins'`, `'nervous'`, `'lymphatic'` and `'skin'`. Each layer downloads only when it is first switched on.

`onPartPress` receives the tapped part as a `BodyPart` record. Its fields include `id` (an
[FMA](https://bioportal.bioontology.org/ontologies/FMA) ID for almost every part), `name`, `kind`, `side`, `region`
and, for most parts, `description`. Tapping does not select anything by itself: you decide what a tap means. This example selects
the tapped part and shows its name and description:

```tsx
// src/App.tsx
import { useState } from 'react';
import { HumanBody, attribution, type BodyPart, type SystemId } from '@nirmitee/human-body';

const LAYERS: SystemId[] = ['skeleton', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic', 'skin'];

export default function App() {
  const [systems, setSystems] = useState<SystemId[]>(['skeleton']);
  const [selected, setSelected] = useState<BodyPart | null>(null);

  const toggle = (layer: SystemId) =>
    setSystems((on) => (on.includes(layer) ? on.filter((s) => s !== layer) : [...on, layer]));

  return (
    <main style={{ display: 'flex', height: '100vh' }}>
      <div style={{ flex: 1 }}>
        <HumanBody
          sex="male"
          systems={systems}
          selectedIds={selected ? [selected.id] : []}
          onPartPress={(part) => setSelected(part)}
        />
      </div>
      <aside style={{ width: 300, padding: 16 }}>
        {LAYERS.map((layer) => (
          <label key={layer} style={{ display: 'block' }}>
            <input type="checkbox" checked={systems.includes(layer)} onChange={() => toggle(layer)} /> {layer}
          </label>
        ))}
        <h2>{selected ? selected.name : 'Tap a part'}</h2>
        {selected && <p>{selected.description}</p>}
        <small>{attribution}</small>
      </aside>
    </main>
  );
}
```

![A Vite app built from this guide: the skeleton, with the fourth lumbar vertebra tapped and its name and description in the side panel](../images/guide-react.png)

When the skin is shown with another layer, it is see-through by default so the inner layers stay visible.
Change that with `systemOpacity`, for example `systemOpacity={{ skin: 0.6 }}`.

## 5. Highlight, colour, hide and isolate parts

All of these props take part IDs or group IDs. A group ID applies to every part inside it, and `Groups` holds
the IDs of the common groups.

```tsx
import { HumanBody, Groups } from '@nirmitee/human-body';

<HumanBody
  sex="male"
  systems={['skeleton', 'organs']}
  highlightedIds={[Groups.heart]}                 // amber tint
  partColors={{ [Groups.liver]: '#e4572e' }}      // any CSS colour
  hiddenIds={[Groups.ribCage]}                    // hidden parts cannot be tapped
  xray                                            // everything not selected or highlighted turns see-through
/>;
```

`isolateIds={[Groups.rightHand]}` shows only those parts. The full list of props is in the
[props reference](../../packages/human-body/README.md#humanbody-props).

## 6. Move the camera

Pass a ref to get the camera controls: `focus(id)`, `setView(view)` and `resetCamera()`.

```tsx
import { useRef } from 'react';
import { HumanBody, Groups, type HumanBodyHandle } from '@nirmitee/human-body';

export function HeartView() {
  const body = useRef<HumanBodyHandle>(null);
  return (
    <div style={{ height: 600 }}>
      <HumanBody ref={body} sex="male" systems={['organs']} onReady={() => body.current?.focus(Groups.heart)} />
      <button onClick={() => body.current?.setView('back')}>Back view</button>
      <button onClick={() => body.current?.resetCamera()}>Reset</button>
    </div>
  );
}
```

## 7. Search the anatomy without 3D

The part catalog ships inside the package, so you can search parts, walk the anatomy tree or build your own
part picker without rendering anything:

```ts
import { searchParts, getPart, getAncestors, listParts } from '@nirmitee/human-body';

searchParts('biceps');                    // muscles whose name or synonyms match, best first
getPart('FMA24474')?.name;                // 'Right femur'
getAncestors('FMA24474').map((g) => g.name);
listParts({ system: 'muscles', side: 'left', region: 'Upper limb' });
```

In server code, tests or Node scripts, import from `@nirmitee/human-body/core` instead. It has the same data
functions and does not load React or three.js.

## 8. Where the 3D models load from

Each layer's model is a separate `.glb` file (up to 7.8 MB, about 40% smaller gzipped). The models are not
part of your JavaScript bundle. You can serve them in one of three ways:

- **Default: jsDelivr.** With no extra props, the viewer loads the models of the installed package version from
  the jsDelivr npm CDN. There is nothing to set up.
- **Self-hosted.** Copy the models into your static folder and point `assetBaseUrl` at them:

  ```sh
  cp -R node_modules/@nirmitee/human-body/assets public/assets
  ```

  ```tsx
  <HumanBody sex="male" assetBaseUrl="/assets" />
  ```

  Copy them again whenever you upgrade the package. If the files are on another domain, that server must send
  CORS headers.
- **Exact URLs.** `modelUrls={{ 'male/skeleton': 'https://cdn.example.com/skeleton.glb' }}` sets the URL of
  a single model.

## 9. Next.js

The viewer uses WebGL and React state, so render it from a Client Component:

```tsx
// app/body/viewer.tsx
'use client';
import { HumanBody } from '@nirmitee/human-body';

export default function Viewer() {
  return (
    <div style={{ height: '80vh' }}>
      <HumanBody sex="male" systems={['skeleton', 'muscles']} />
    </div>
  );
}
```

To skip server rendering of the viewer completely, load it with `next/dynamic` and `{ ssr: false }` from a
Client Component. In Server Components, use `@nirmitee/human-body/core` for part data. More detail is in the
[Next.js section](../../packages/human-body/README.md#nextjs) of the package README.

## 10. Credit the data sources

The anatomy comes from open datasets (BodyParts3D, the HuBMAP Human Reference Atlas, Uberon and the NCI
Thesaurus). Their licences allow commercial use **if you credit them**, so show the exported `attribution`
string somewhere your users can find it, such as a footer or an About screen. The package code itself is MIT.

> The models are illustrative reference anatomy. They are not medical images and must not be used for
> diagnosis or treatment.

## 11. Troubleshooting

| Symptom | Fix |
|---|---|
| Nothing shows and the page is blank | The parent element has no height. Give it one, for example `height: 600` or `100vh`. |
| `onError` reports `model-load-failed` | The `.glb` file could not be downloaded. Check the network tab, your `assetBaseUrl`, and the CORS headers if the files are on another domain. |
| `onError` reports `model-unavailable` | The installed version has no model for that sex and layer. From this version on, both bodies have all eight layers: `skeleton`, `skin`, `muscles`, `organs`, `arteries`, `veins`, `nervous` and `lymphatic`. |
| npm reports a peer dependency conflict | Check the versions in [Requirements](#1-requirements). React 19.4 is not supported yet. |
| TypeScript cannot find a type | Import types from the package root, for example `import type { BodyPart, SystemId, HumanBodyHandle } from '@nirmitee/human-body'`. |

More: the [full API reference](../../packages/human-body/README.md), the
[web demo source](../../apps/web-demo), and [GitHub issues](https://github.com/Nirmitee-tech/human-autonomy/issues).
