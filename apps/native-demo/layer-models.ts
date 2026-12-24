// Loads the bundled layer models one by one: a layer is reported the moment its own file is ready, and a failed
// download is recorded against its own key only, so the other layers keep working. No React Native imports, so
// the package's tests can run it.

export interface LayerModels {
  /** Local file URI per `modelUrls` key, for the layers that are ready. */
  urls: Record<string, string>;
  /** Error text per key, for the layers whose download failed. */
  errors: Record<string, string>;
}

/** Runs `load` for every key at once; calls `onChange` with a new `LayerModels` each time one layer settles. */
export async function loadLayerModels(
  keys: readonly string[],
  load: (key: string) => Promise<string>,
  onChange: (models: LayerModels) => void,
): Promise<LayerModels> {
  let models: LayerModels = { urls: {}, errors: {} };
  await Promise.all(
    keys.map(async (key) => {
      try {
        const uri = await load(key);
        models = { urls: { ...models.urls, [key]: uri }, errors: models.errors };
      } catch (error) {
        models = { urls: models.urls, errors: { ...models.errors, [key]: String(error) } };
      }
      onChange(models);
    }),
  );
  return models;
}

/**
 * The requested systems to give `<HumanBody systems>`. A layer the demo bundles is held back until its file is ready:
 * still downloading, or failed, the viewer would otherwise fall back to the CDN for it (unpublished, fully non-local).
 * A layer the demo does not bundle goes to the viewer, which loads it, or reports `model-unavailable` when there is none.
 * The caller shows the held-back layers as loading or failed. `bundled` is the keys of the demo's bundled models.
 */
export function readySystems<S extends string>(
  systems: readonly S[],
  sex: string,
  ageGroup: string,
  urls: Record<string, string>,
  bundled: readonly string[],
): S[] {
  const key = (s: S) => `${sex}/${ageGroup}/${s}`;
  return systems.filter((s) => !bundled.includes(key(s)) || key(s) in urls);
}
