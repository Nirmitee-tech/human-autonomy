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
tools/female          makes the female body's sources (Python)
tools/ages            makes the maps that reshape the adults into the other age groups (Python)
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
pnpm pipeline:fetch               # downloads BodyParts3D, FMA, Uberon, NCI Thesaurus and HuBMAP organs
pnpm pipeline:generate <layer>    # reruns a layer's rules and rewrites its lists in tools/pipeline/curation
pnpm pipeline:build               # checks the lists, runs the gates, writes the models and catalogs
```

The build fails if any source mesh is neither assigned to a layer nor excluded with a reason.

The female skeleton is built from a zip that `tools/female` makes from the Visible Human Female
(`tools/female/out/vhf-skeleton-v3.zip`, pinned by sha256 in `tools/pipeline/sources.json`):

- **It is a git-ignored build artefact**, not committed. `tools/female/README.md` describes how to make it, from the
  downloads to its last step, `python -m female export`.
- **It is not expected to be byte-reproducible on another machine.** TotalSegmentator's device (`mps`, `gpu` or `cpu`)
  and the library versions change the segmented bones a little, and so every fit after them and the zip's sha256. A
  zip made elsewhere must be checked (its gates and pictures) before its sha256 is pinned.
- **Hosting is still to be decided.** Once the zip is hosted, `sources.json` gets its `url` in place of the
  `localPath`, and every machine's skeleton build uses that one file, downloaded and checked like the other sources.
- **Until then only a machine that has the zip can rebuild the female body** (her other layers are placed by her bones).
  Without it, `pnpm pipeline:fetch` skips it with a notice (the other downloads still finish), `pnpm pipeline:build`
  stops and says how to make it, and the
  pipeline tests that run a full build (the freshness check, the end-to-end build and the budget gates) are skipped.
  The tests of the committed models and catalogs still run.

The female gluteal muscles are built from `tools/female/sources/vhf-gluteals-v1.zip`, a 1.4 MB archive that is
committed. It records the sha256 of the skeleton zip it was posed with, and the build stops if the two do not match: after
a new skeleton export, run `python -m female muscles` again and pin both zips. Her skin works the same way:
`python -m female skin` writes `tools/female/sources/vhf-skin-v1.zip` (2.5 MB, committed). So do her other layers:
after the skin, `python -m female body` writes `out/vhf-body-map-v1.zip` (the map that carries his parts onto her, 2.4 MB)
and `out/vhf-parts-v1.zip` (the parts only she has, 1.3 MB); copy both to `tools/female/sources/` (committed) and pin them.

The baby, kid and old bodies are the adult ones reshaped: the build reads the packaged adult models and
`tools/ages/sources/<group>-<sex>-map-v1.zip` (committed, pinned in `sources.json`). After a change to an adult model, make the
maps again, as `tools/ages/README.md` describes, and pin them.

## Phone check

When the renderer changes, measure it on a real phone with the native demo (`pnpm native-demo` in Expo Go, then
orbit and pinch). The demo shows frames per second, the worst frame time and the frames over 33 ms. Check:

- **Frame time with all eight layers on** (the "All layers" button), at the default opacities, with the skin
  see-through beside the other layers.
- **The first x-ray toggle.** It should not hitch, because the see-through shader programs are compiled at load.
- **Loading and the first tap.** The models are unpacked in plain JavaScript on Hermes. Note how long the first layer and
  all eight take to appear, and that the first tap after loading answers at once.
- **Colours.** The sRGB state texture (the per-part colour lookup) must decode correctly: check on `expo-gl` that
  the layer colours, and a `partColors` colour such as the demo's red, match the web demo.
- **iOS Safari.** The shaders use flat varyings, which can cost more on Apple's Metal-backed WebGL. Run the web
  demo with all eight layers in Safari on an iPhone and compare it with Chrome.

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

2. **Bump the version** in `packages/human-body/package.json` and in `packages/human-body/src/version.ts`. Use [semver](https://semver.org/): while the version is 0.x, a
   minor bump (0.2 → 0.3) may break the API.

3. **Run the checks** from [Checks](#checks).

4. **Look at what will be published:**

   ```sh
   cd packages/human-body
   npm pack --dry-run
   ```

   Expect `lib/`, `src/`, `assets/` (64 `.glb` models: eight layers of each sex at each of the four ages), `README.md`,
   `ATTRIBUTION.md`, `LICENSE` and `package.json`: about 72 MB packed and 92 MB unpacked. A test keeps it under 97 MB
   unpacked. An app downloads only the models it shows.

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
   - <https://cdn.jsdelivr.net/npm/@nirmitee/human-body@0.2.0/assets/male/young/skeleton.glb> downloads;
   - a fresh app made with the [React guide](docs/guides/react.md) shows the body without `assetBaseUrl`.

## Licence

By contributing, you agree that your contributions are licensed under the [MIT licence](LICENSE). The anatomy
data keeps the licences listed in [`packages/human-body/ATTRIBUTION.md`](packages/human-body/ATTRIBUTION.md).
