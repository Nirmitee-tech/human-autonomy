# Interactive 3D human body in React Native and Expo: step-by-step guide

This guide adds a tappable 3D human anatomy viewer to an iOS and Android app built with React Native or Expo,
using [`@nirmitee/human-body`](https://www.npmjs.com/package/@nirmitee/human-body). The user can rotate, pinch
and tap the skeleton, muscles, organs, arteries, veins and skin, and your app gets a structured record of each
part that is tapped. It runs on `expo-gl` and [React Three Fiber](https://r3f.docs.pmnd.rs/).

For web apps, see the [React guide](react.md).

**Contents**

1. [Requirements](#1-requirements)
2. [Create an Expo app](#2-create-an-expo-app)
3. [Install the package](#3-install-the-package)
4. [Configure Metro](#4-configure-metro)
5. [Configure TypeScript](#5-configure-typescript)
6. [Show the body and handle taps](#6-show-the-body-and-handle-taps)
7. [Run it on a phone](#7-run-it-on-a-phone)
8. [Ship the models inside the app (offline)](#8-ship-the-models-inside-the-app-offline)
9. [Bare React Native (without Expo)](#9-bare-react-native-without-expo)
10. [Credit the data sources](#10-credit-the-data-sources)
11. [Troubleshooting](#11-troubleshooting)

## 1. Requirements

| | Version |
|---|---|
| React Native | 0.79 or later (Expo SDK 53 or later) |
| `react` | 19.0 to 19.3 |
| `three` | 0.187 or later |
| `@react-three/fiber` | 9.8 or later (9.x) |
| Expo modules | `expo-gl`, `expo-asset`, `expo-file-system` |

React Native 0.79 is the minimum because the package imports `three/addons/...`, which Metro resolves through
the `exports` field of `package.json`. Metro does that by default from 0.79 on.

## 2. Create an Expo app

Skip this step if you already have an app.

```sh
npx create-expo-app@latest my-body-app --template blank-typescript
cd my-body-app
```

## 3. Install the package

Use `npx expo install` so Expo picks versions that match your SDK:

```sh
npx expo install @nirmitee/human-body three @react-three/fiber expo-gl expo-asset expo-file-system
```

## 4. Configure Metro

Create `metro.config.js` in the project root (or merge these two changes into the one you have):

```js
// metro.config.js
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// 1. The 3D models ship as .glb files inside the package.
config.resolver.assetExts.push('glb');

// 2. Keep one copy of three.js: send every bare 'three' import to its ES module build.
const threeModule = path.join(path.dirname(require.resolve('three')), 'three.module.js');
const upstreamResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'three') return { type: 'sourceFile', filePath: threeModule };
  return (upstreamResolve ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
```

Why the second change: React Three Fiber's native build is CommonJS, so without it Metro bundles two copies of
three.js (one CommonJS, one ES module). Two copies waste memory and break three's `instanceof` checks.

## 5. Configure TypeScript

Add `moduleSuffixes` to `tsconfig.json`. Without it, TypeScript reads the web types, and the `style` prop is
typed as CSS instead of a React Native style:

```json
{
  "extends": "expo/tsconfig.base",
  "compilerOptions": {
    "strict": true,
    "moduleSuffixes": [".native", ""]
  }
}
```

## 6. Show the body and handle taps

`<HumanBody>` is a normal React Native view: give it `flex: 1` or a fixed height. `systems` chooses the
layers. `onPartPress` receives the tapped part, a `BodyPart` with an
`id` (an [FMA](https://bioportal.bioontology.org/ontologies/FMA) ID for almost every part), a `name`, `kind`, `side`
and `region` and, for most parts, a `description`.

```tsx
// App.tsx
import { useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { HumanBody, attribution, type BodyPart, type SystemId } from '@nirmitee/human-body';

const LAYERS: SystemId[] = ['skeleton', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic', 'skin'];

export default function App() {
  const [systems, setSystems] = useState<SystemId[]>(['skeleton']);
  const [selected, setSelected] = useState<BodyPart | null>(null);

  const toggle = (layer: SystemId) =>
    setSystems((on) => (on.includes(layer) ? on.filter((s) => s !== layer) : [...on, layer]));

  return (
    <SafeAreaView style={styles.screen}>
      <HumanBody
        sex="male"
        systems={systems}
        selectedIds={selected ? [selected.id] : []}
        onPartPress={(part) => setSelected(part)}
        style={styles.body}
      />
      <ScrollView horizontal style={styles.layers}>
        {LAYERS.map((layer) => (
          <Pressable key={layer} onPress={() => toggle(layer)} style={[styles.chip, systems.includes(layer) && styles.on]}>
            <Text>{layer}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={styles.info}>
        <Text style={styles.name}>{selected ? selected.name : 'Tap a part'}</Text>
        {selected && <Text>{selected.description}</Text>}
        <Text style={styles.credit}>{attribution}</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff' },
  body: { flex: 1 },
  layers: { flexGrow: 0, paddingHorizontal: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, margin: 4, borderRadius: 16, backgroundColor: '#eee' },
  on: { backgroundColor: '#cde3ff' },
  info: { padding: 12 },
  name: { fontSize: 18, fontWeight: '600' },
  credit: { fontSize: 9, color: '#777', marginTop: 8 },
});
```

Rotate with one finger, zoom with a pinch, and pan with two fingers. A drag is never counted as a tap.

The other props work as they do on the web: `highlightedIds`, `partColors`, `hiddenIds`, `isolateIds`, `xray`
and `systemOpacity`. A `ref` gives you `focus(id)`, `setView(view)` and `resetCamera()`. Examples are in the
[React guide](react.md#5-highlight-colour-hide-and-isolate-parts), and the full list is in the
[API reference](../../packages/human-body/README.md#humanbody-props). `onPartHover` and `className` exist only
on the web.

## 7. Run it on a phone

```sh
npx expo start
```

Scan the QR code with Expo Go (Android) or the Camera app (iOS). `expo-gl` works in Expo Go and in development
builds. By default, each layer's model downloads from the jsDelivr CDN the first time it is switched on.

## 8. Ship the models inside the app (offline)

To work without a network, bundle the `.glb` files into the app with `expo-asset` and pass the local files
through `modelUrls`:

```tsx
import { useEffect, useState } from 'react';
import { Asset } from 'expo-asset';
import { HumanBody } from '@nirmitee/human-body';

const SKELETON = require('@nirmitee/human-body/assets/male/young/skeleton.glb');

export function OfflineBody() {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    Asset.fromModule(SKELETON).downloadAsync().then((asset) => setUri(asset.localUri));
  }, []);
  // Mount only after the local file exists, so the viewer never falls back to the CDN.
  return uri ? <HumanBody sex="male" modelUrls={{ 'male/young/skeleton': uri }} /> : null;
}
```

Do the same for each layer you show (`'male/young/muscles'`, `'male/young/organs'`, `'male/young/arteries'`, `'male/young/veins'`,
`'male/young/nervous'`, `'male/young/lymphatic'`, `'male/young/skin'`). Each bundled layer adds its file size to the app: skeleton 1.6 MB, skin 0.5 MB, muscles 2.7 MB,
organs 2.5 MB, arteries 1.5 MB, veins 1.1 MB, nerves 0.8 MB and the lymphatic system 0.4 MB (the male models).

## 9. Bare React Native (without Expo)

React Three Fiber's native renderer needs the Expo modules `expo-gl`, `expo-asset` and `expo-file-system`. A
bare React Native app (0.79 or later) can use them once Expo modules support is added:

```sh
npx install-expo-modules@latest
npx expo install @nirmitee/human-body three @react-three/fiber expo-gl expo-asset expo-file-system
cd ios && pod install && cd ..
```

Then make the two Metro changes from [step 4](#4-configure-metro) to the config that
`@react-native/metro-config` builds (`getDefaultConfig(__dirname)` returns an object with
`resolver.assetExts` and an optional `resolver.resolveRequest`), and add `moduleSuffixes` as in
[step 5](#5-configure-typescript).

## 10. Credit the data sources

The anatomy comes from open datasets whose licences allow commercial use **if you credit them**. Show the
exported `attribution` string in your app, for example on an About screen. The package code is MIT.

> The models are illustrative reference anatomy, not a patient's body. They are not for diagnosis or treatment.

## 11. Troubleshooting

| Symptom | Fix |
|---|---|
| `Unable to resolve module .../skeleton.glb` | Add `glb` to `resolver.assetExts` in `metro.config.js` ([step 4](#4-configure-metro)), then restart Metro with `npx expo start --clear`. |
| Blank view, or errors that mention `instanceof` or several instances of three | Add the single-three resolver from [step 4](#4-configure-metro) and restart with `--clear`. |
| `Unable to resolve "three/addons/..."` | React Native is older than 0.79. Upgrade to Expo SDK 53 or later. |
| A TypeScript error on `style` | Add `"moduleSuffixes": [".native", ""]` to `tsconfig.json` ([step 5](#5-configure-typescript)). |
| `onError` reports `model-load-failed` | The phone could not download the model. Check its network connection, or [bundle the models](#8-ship-the-models-inside-the-app-offline). |

More: the [full API reference](../../packages/human-body/README.md), the
[Expo demo source](../../apps/native-demo), and [GitHub issues](https://github.com/Nirmitee-tech/human-autonomy/issues).
