# Contributing

Issues and pull requests are welcome. This file covers working on the repository and releasing the package. If
you only want to use the package, start with the [React guide](docs/guides/react.md) or the
[React Native guide](docs/guides/react-native.md).

## Set up

You need Node.js 22 or later and pnpm 11 (`corepack enable` installs the pnpm version named in `package.json`).

```sh
git clone https://github.com/Nirmitee-tech/human-autonomy.git
cd human-autonomy
pnpm install
```

## Repository layout

```
packages/human-body   the library: <HumanBody>, the data API, the 3D models (assets/) and part catalogs
tools/pipeline        builds the models and catalogs from the source anatomy data
apps/web-demo         React web demo (Vite), with Playwright end-to-end tests
apps/native-demo      Expo demo for iOS and Android, with an on-screen frame-time readout
docs/guides           step-by-step guides for React and React Native
```

## Run the demos

```sh
pnpm web-demo        # builds the package, then serves the web demo on http://localhost:5199
pnpm native-demo     # builds the package, then starts Expo: scan the QR code with Expo Go
```

## Checks

Run these before opening a pull request:

```sh
pnpm test                                             # unit tests: pipeline and package
pnpm -r typecheck
pnpm --filter web-demo exec playwright install chromium   # once
pnpm test:e2e                                         # browser tests against the web demo
```

## Rebuilding the models

The models and catalogs in `packages/human-body` are generated. To rebuild them from the source data:

```sh
pnpm pipeline:fetch               # downloads BodyParts3D, FMA, Uberon, NCI Thesaurus and HuBMAP lung data
pnpm pipeline:generate <layer>    # reruns a layer's rules and rewrites its lists in tools/pipeline/curation
pnpm pipeline:build               # checks the lists, runs the gates, writes the models and catalogs
```

The build fails if any source mesh is neither assigned to a layer nor excluded with a reason.

The female skeleton is built from a zip that `tools/female` makes from the Visible Human Female and does not commit
(`tools/female/out/vhf-skeleton-v1.zip`, pinned by sha256 in `tools/pipeline/sources.json`). Build it first, as
`tools/female/README.md` describes (`python -m female export`). Without it, `pnpm pipeline:fetch` and
`pnpm pipeline:build` stop and say how to make it, and the pipeline tests that build the skeleton are skipped.

## Phone check

When the renderer changes, measure it on a real phone with the native demo (`pnpm native-demo` in Expo Go, then
orbit and pinch). The demo shows frames per second, the worst frame time and the frames over 33 ms. Check:

- **Frame time with all six layers on** (the "All layers" button), at the default opacities, with the skin
  see-through beside the other layers.
- **The first x-ray toggle.** It should not hitch, because the see-through shader programs are compiled at load.
- **Colours.** The sRGB state texture (the per-part colour lookup) must decode correctly: check on `expo-gl` that
  the layer colours, and a `partColors` colour such as the demo's red, match the web demo.
- **iOS Safari.** The shaders use flat varyings, which can cost more on Apple's Metal-backed WebGL. Run the web
  demo with all six layers in Safari on an iPhone and compare it with Chrome.

Two optimisations wait for those numbers: per-chunk pass flags and a depth-only pre-pass program.

## Releasing to npm

The package is published as [`@nirmitee/human-body`](https://www.npmjs.com/package/@nirmitee/human-body) on the
public npm registry. The viewer loads its models from jsDelivr at the exact published version, so every release
must be published to the public registry.

1. **Log in** with an npm account that is a member of the `nirmitee` organisation:

   ```sh
   npm login
   npm whoami
   ```

   The first release creates the `@nirmitee` scope. If the scope is not yours yet, create the `nirmitee`
   organisation at <https://www.npmjs.com/org/create> first.

2. **Bump the version** in `packages/human-body/package.json`, in `packages/human-body/src/version.ts`, and in the
   "What ships today" heading of the root README. Use [semver](https://semver.org/): while the version is 0.x, a
   minor bump (0.2 → 0.3) may break the API.

3. **Run the checks** from [Checks](#checks).

4. **Look at what will be published:**

   ```sh
   cd packages/human-body
   npm pack --dry-run
   ```

   Expect `lib/`, `src/`, `assets/` (six `.glb` models), `README.md`, `ATTRIBUTION.md`, `LICENSE` and
   `package.json`: about 19 MB packed.

5. **Publish:**

   ```sh
   npm publish --access public
   ```

   `prepack` builds `lib/` first. Add `--otp <code>` if your account uses two-factor authentication.

6. **Tag the release on GitHub:**

   ```sh
   git tag v0.2.0
   git push origin v0.2.0
   gh release create v0.2.0 --title "v0.2.0" --generate-notes
   ```

7. **Check it** a few minutes later:
   - `npm view @nirmitee/human-body version` prints the new version;
   - <https://cdn.jsdelivr.net/npm/@nirmitee/human-body@0.2.0/assets/male/skeleton.glb> downloads;
   - a fresh app made with the [React guide](docs/guides/react.md) shows the body without `assetBaseUrl`.

## Licence

By contributing, you agree that your contributions are licensed under the [MIT licence](LICENSE). The anatomy
data keeps the licences listed in [`packages/human-body/ATTRIBUTION.md`](packages/human-body/ATTRIBUTION.md).
