// README and ATTRIBUTION stay in step with the code: every runtime export, prop and handle method is
// documented, and ATTRIBUTION.md names every source and licence the exported `attribution` credits.
import { readFileSync, statSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import * as core from '../src/core/index';
import * as api from '../src/index';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const readme = read('../README.md');
const attributionFile = read('../ATTRIBUTION.md');

/** Member names of an interface in props.ts (two-space indented `name:`, `name?:` or `name(`). */
function members(name: string): string[] {
  const body = read('../src/props.ts').match(new RegExp(`interface ${name}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`))?.[1];
  if (body === undefined) throw new Error(`interface ${name} not found in props.ts`);
  return [...body.matchAll(/^ {2}(\w+)\??[(:]/gm)].map((m) => m[1]!);
}
const undocumented = (names: string[]) => names.filter((n) => !readme.includes(`\`${n}`));

describe('README', () => {
  test('documents every runtime export', () => {
    expect(Object.keys(api).length).toBeGreaterThan(10);
    expect(undocumented(Object.keys(api))).toEqual([]);
  });
  test('documents the 3D-free entry and each of its exports, all of which the main entry also has', () => {
    const start = readme.indexOf('### 3D-free entry: `@nirmitee/human-body/core`');
    expect(start).toBeGreaterThan(0);
    const section = readme.slice(start, readme.indexOf('\n## ', start));
    expect(Object.keys(core).length).toBeGreaterThan(10);
    expect(Object.keys(core).filter((n) => !section.includes(`\`${n}\``))).toEqual([]);
    expect(Object.keys(core).filter((n) => !(n in api))).toEqual([]);
  });
  test('says the model is illustrative, not diagnostic, and not a specific person (spec §5)', () => {
    expect(readme).toContain('## Illustrative, not diagnostic');
    expect(readme).toContain('not a diagnostic or medical device');
    expect(readme).toContain("not any particular person's body");
  });
  test('documents layerOpacities as it is exported', () => {
    // The README row is a table cell, where a literal `|` is written `\\|`.
    expect(readme.replaceAll('\\|', '|')).toContain(
      '(shownSystems: readonly SystemId[], systemOpacity: Record<string, unknown> | undefined) => { opacity: Record<SystemId, number>; warnings: string[] }',
    );
  });
  test('CONTRIBUTING lists what the phone run measures, and what waits for its numbers', () => {
    const contributing = read('../../../CONTRIBUTING.md');
    const start = contributing.indexOf('## Phone check');
    expect(start).toBeGreaterThan(0);
    const end = contributing.indexOf('\n## ', start + 1);
    const section = contributing.slice(start, end < 0 ? undefined : end);
    for (const item of ['all eight layers', 'first x-ray toggle', 'sRGB state texture', 'expo-gl', 'iOS Safari', 'flat varyings', 'per-chunk pass flags', 'depth-only pre-pass']) {
      expect(section).toContain(item);
    }
  });
  test('documents every prop and handle method', () => {
    expect(members('HumanBodyProps')).toContain('onPartPress');
    expect(members('HumanBodyHandle')).toEqual(['focus', 'setView', 'resetCamera']);
    expect(undocumented([...members('HumanBodyProps'), ...members('HumanBodyHandle')])).toEqual([]);
  });
});

describe('README', () => {
  test('the catalog size it states (gzipped) is the build report\'s, rounded', () => {
    const report = JSON.parse(read('../../../tools/pipeline/out/report.json')) as { catalog: { totalGzipBytes: number } };
    const stated = /catalog module is always included \(about [\d.]+ (?:KB|MB), about (\d+) KB gzipped\)/.exec(readme);
    expect(stated, 'README states the catalog size as "(about X, about N KB gzipped)"').not.toBeNull();
    expect(Number(stated![1])).toBe(Math.round(report.catalog.totalGzipBytes / 1000));
  });
  test('the model sizes it states, here and in the root README, are the files\'', () => {
    const mb = (sex: string, system: string) => `${(statSync(new URL(`../assets/${sex}/young/${system}.glb`, import.meta.url)).size / 1e6).toFixed(1)} MB`;
    const rows = { skeleton: 'Skeleton', skin: 'Skin', muscles: 'Muscles', organs: 'Organs', arteries: 'Arteries', veins: 'Veins', nervous: 'Nerves', lymphatic: 'Lymph' };
    expect(Object.keys(rows).sort()).toEqual([...api.SYSTEM_IDS].sort());
    for (const file of [readme, read('../../../README.md')]) {
      for (const [system, name] of Object.entries(rows)) {
        const parts = (sex: 'male' | 'female') => api.listParts({ system: system as api.SystemId, sex, ageGroup: 'young' }).length;
        const row = file.split('\n').find((line) => line.startsWith(`| ${name}`) && line.includes(' MB, '));
        expect(row, `the ${system} row`).toBeDefined();
        expect(row).toContain(`| ${parts('male')} | ${parts('female')} |`);
        expect(row).toContain(`| ${mb('male', system)}, ${mb('female', system)} |`);
      }
    }
    for (const [system, name] of Object.entries({ skeleton: 'skeleton', skin: 'skin', muscles: 'muscles', organs: 'organs', arteries: 'arteries', veins: 'veins', nervous: 'nerves', lymphatic: 'the lymphatic system' })) {
      expect(read('../../../docs/guides/react-native.md').replace(/\s+/g, ' ')).toContain(`${name} ${mb('male', system)}`);
    }
  });
  test('says how many bones and pieces each age has, and that the lines between them are not from a scan', () => {
    const skeleton = (ageGroup: api.AgeGroup, sex: 'male' | 'female') => api.listParts({ system: 'skeleton', ageGroup, sex });
    for (const [group, name] of [['baby', 'Baby'], ['kid', 'Kid'], ['young', 'Young and old']] as const) {
      const cells = (['male', 'female'] as const).map((sex) => {
        const parts = skeleton(group, sex);
        const cartilage = parts.filter((p) => p.cartilageIn?.includes(group)).length;
        return `${parts.length} | ${parts.filter((p) => api.kindInAgeGroup(p, group) === 'bone').length}${cartilage ? ` and ${cartilage} still cartilage` : ''}`;
      });
      expect(readme).toContain(`| ${name} | ${cells.join(' | ')} |`);
    }
    const root = read('../../../README.md');
    for (const { id } of api.AGE_GROUPS) {
      const bones = (['male', 'female'] as const).map((sex) => {
        const all = skeleton(id, sex).filter((p) => p.kind === 'bone');
        const cartilage = all.filter((p) => api.kindInAgeGroup(p, id) === 'cartilage').length;
        return `${all.length}${cartilage ? ` (${cartilage} still cartilage)` : ''}`;
      });
      expect(root.split('\n').find((line) => line.startsWith(`| \`'${id}'\``)), id).toContain(`| ${bones.join(' | ')} |`);
    }
    for (const text of [readme, attributionFile, root]) expect(text.replace(/\s+/g, ' ')).toContain('drawn from anatomy references, not from a scan');
  });
  test('says which age groups have models, how many parts a child\'s body leaves out, and that it is not from a scan', () => {
    const left = (sex: 'male' | 'female') => api.listParts({ sex }).filter((p) => p.adultOnly).length;
    expect(readme).toContain(`${left('male')} of the male's parts and ${left('female')} of the\n  female's (\`adultOnly\`)`);
    for (const { id } of api.AGE_GROUPS) {
      const built = api.getAvailableModels().filter((m) => m.ageGroup === id).length;
      expect(built, id).toBe(new RegExp(`\\| \`'${id}'\`[^|]*\\|[^|]*\\| all eight layers, both sexes`).test(readme) ? 16 : 0);
    }
    for (const text of [readme, read('../../../README.md')]) expect(text.replace(/\s+/g, ' ')).toContain('not a scan of a child');
    expect(attributionFile).toContain('No child was scanned');
  });
  test('the muscle map example colours the groups its comments name, and every link inside it leads to a heading', () => {
    const example = [...readme.matchAll(/^ {4}(FMA\d+): '#[0-9a-f]{6}', \/\/ ([a-z ]+)/gm)].map(([, id, name]) => [id, name!.trim()]);
    expect(example).toHaveLength(3);
    for (const [id, name] of example) expect(api.getPart(id!)?.name.toLowerCase()).toBe(name);
    const anchors = new Set([...readme.matchAll(/^#+ (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-')));
    expect([...readme.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]!).filter((a) => !anchors.has(a))).toEqual([]);
  });
  test('describes the organs\' defaultColor, the External ear\'s and the skin\'s missing ears', () => {
    expect(readme).toContain('- `defaultColor`');
    expect(readme).toContain('No ears:');
  });
});

describe('ATTRIBUTION.md', () => {
  test('the attribution string says the models are adapted and links this version\'s ATTRIBUTION.md; the file quotes it', () => {
    expect(api.attribution).toContain('adapted from BodyParts3D');
    expect(api.attribution).toContain(`https://cdn.jsdelivr.net/npm/@nirmitee/human-body@${api.VERSION}/ATTRIBUTION.md`);
    expect(attributionFile).toContain('Anatomy models adapted from BodyParts3D');
  });
  test('names every source and licence the attribution string credits', () => {
    for (const credit of [
      'BodyParts3D', 'The Database Center for Life Science', 'Uberon', 'NCI Thesaurus OBO Edition', 'CC BY 4.0', 'CC BY 3.0',
      'HuBMAP', '3D Reference Organ for Lung, Male v1.4', 'Kristen Browne', 'Heidi Schlehlein',
      '3D Reference Organ Set for United, Female v1.10', 'Visible Human Female CT', 'Courtesy of the U.S. National Library of Medicine',
      'TotalSegmentator', 'Apache-2.0',
      'Spinal Cord, Male and Female v1.1', 'Male and Female v1.2', 'drawn for this package (Nirmitee, CC BY 4.0)',
    ]) {
      expect(api.attribution).toContain(credit);
      expect(attributionFile).toContain(credit);
    }
  });
  test('cites HuBMAP\'s lung as the HRA asks, links it, and lists the fit among the changes, not as a similarity fit (spec §9.4)', () => {
    expect(attributionFile).toContain(
      'Browne, Kristen, and Heidi Schlehlein. 2024. "3D Reference Organ for Lung, Male v1.4." https://doi.org/10.48539/HBM532.KLZD.394. Accessed on June 15, 2024.',
    );
    for (const link of ['https://cdn.humanatlas.io/digital-objects/ref-organ/lung-male/v1.4/assets/3d-vh-m-lung.glb', 'https://creativecommons.org/licenses/by/4.0/']) {
      expect(attributionFile).toContain(link);
    }
    expect(attributionFile).toContain(
      'segment surfaces merged into five lobes; moved, rotated and scaled into the BodyParts3D body by a rigid pose from the segmental airway landmarks, then per-axis scale factors, then a smooth warp',
    );
  });
  test('credits HuBMAP\'s united female as fully as its lung: creators, the HRA\'s citation, the file and its sha256, the dataset page', () => {
    // The ATTRIBUTION.md comment quotes the string with its lines wrapped: the credit, as one line, must still be in it.
    const flat = attributionFile.replace(/\n\/\/ {2}/g, ' ');
    expect(flat).toContain('3D Reference Organ Set for United, Female v1.10 (Kristen Browne and Heidi Schlehlein, CC BY 4.0)');
    expect(api.attribution).toContain('3D Reference Organ Set for United, Female v1.10 (Kristen Browne and Heidi Schlehlein, CC BY 4.0)');
    const section = attributionFile.slice(attributionFile.indexOf('### HuBMAP Human Reference Atlas: 3D Reference Organ Set for United, Female v1.10'));
    for (const text of [
      '- **Creators:** Kristen Browne and Heidi Schlehlein.',
      'Browne, Kristen, and Heidi Schlehlein. 2026. *3D Reference Organ Set for Female, v1.10*. https://doi.org/10.48539/HBM637.DWBM.744. Accessed on June 15, 2026.',
      'https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/3d-vh-f-united.glb',
      '95f0c3d2f918582608692ca1139e8bdb18c147a16470e9ee9af8b276bd77c422',
      '- **Dataset page:** https://lod.humanatlas.io/ref-organ/united-female/v1.10/',
      'HuBMAP and the HRA\'s creators do not endorse this package or any use of it.',
    ]) {
      expect(section).toContain(text);
    }
  });
  test('gives each female part\'s provenance: BodyParts3D for the templates, the NLM CT credited for the segmented parts, sourceIds in each dataset\'s terms (ruling R43)', () => {
    for (const text of [
      "| `'BodyParts3D 4.0'` | `'CC BY 4.0'` | `'template-fit'` | 1,508 (207 of the skeleton, 2 of the skin, 397 muscles, 238 organs, 420 arteries, 211 veins and 33 nerves and ganglia) |",
      'Courtesy of the U.S. National Library of Medicine',
      'https://www.nlm.nih.gov/databases/download/terms_and_conditions.html',
    ]) {
      expect(attributionFile).toContain(text);
    }
  });
  test('gives the number of female parts of each dataset, method and licence, as the catalog has them', () => {
    const counts = new Map<string, number>();
    for (const { models } of api.listParts({ sex: 'female' })) {
      const { dataset, licence, method } = models.female!;
      const row = `| \`'${dataset}'\` | \`'${licence}'\` | \`'${method}'\` | `;
      counts.set(row, (counts.get(row) ?? 0) + 1);
    }
    const table = attributionFile.slice(attributionFile.indexOf('| `dataset` | `licence`')).split('\n\n')[0]!.split('\n').slice(2);
    expect(table.length).toBe(counts.size);
    for (const [row, n] of counts) expect(table.find((line) => line.startsWith(row)), row).toMatch(new RegExp(`\\| ${n.toLocaleString('en-US')} `));
  });
  test('credits HuBMAP\'s spinal cords and tonsils: creators, the HRA\'s citations, each file and its sha256', () => {
    const start = attributionFile.indexOf('## HuBMAP Human Reference Atlas: the spinal cords and palatine tonsils');
    const section = attributionFile.slice(start, attributionFile.indexOf('\n## ', start));
    expect(section).toContain('- **Creators:** Kristen Browne and Heidi Schlehlein.');
    expect(section).toContain('HuBMAP and the HRA\'s creators do not endorse this package or any use of it.');
    for (const doi of ['HBM575.VDJW.494', 'HBM242.QQQB.777', 'HBM867.FQCX.589', 'HBM366.GHGT.974', 'HBM549.HTLQ.527', 'HBM245.VCTP.795']) {
      expect(section).toContain(`https://doi.org/10.48539/${doi}. Accessed on June 15, 202`);
    }
    const sources = JSON.parse(read('../../../tools/pipeline/sources.json')) as Record<string, { url: string; sha256: string }>;
    const files = Object.entries(sources).filter(([id]) => /^hubmap-(cord|tonsil)-/.test(id));
    expect(files).toHaveLength(6);
    for (const [, { url, sha256 }] of files) expect(section).toContain(`| ${url} | \`${sha256}\` |`);
  });
  test('says how many parts are drawn, and that they are not from a scan, there and in both READMEs', () => {
    const drawn = (system: 'nervous' | 'lymphatic', sex: 'male' | 'female') => api.listParts({ system }).filter((p) => p.models[sex]?.method === 'drawn').length;
    for (const sex of ['male', 'female'] as const) expect([drawn('nervous', sex), drawn('lymphatic', sex)]).toEqual([342, 122]);
    expect(attributionFile).toContain('342 parts of the nervous layer and 122 of the lymphatic layer, in each body');
    expect(attributionFile).toContain('They do not come from a scan');
    expect(readme).toContain('342 parts in each body were drawn for this package');
    expect(read('../../../README.md').replace(/\s+/g, ' ')).toContain('342 parts of the nervous layer and 122 of the lymphatic layer were drawn for this package');
  });
  test('the attribution string is quoted whole in ATTRIBUTION.md', () => {
    const flat = attributionFile.replace(/\n\/\/ {2}/g, ' ');
    expect(flat).toContain(api.attribution.replace(api.VERSION, '<version>'));
  });
  test('records the vessel label fixes (FJ2041 and FJ2044 are renal) and never calls the lung fit a similarity fit', () => {
    expect(attributionFile).toMatch(/FJ2041 and FJ2044, which BodyParts3D labels Right anterior segmental artery/);
    expect(attributionFile).toContain('right renal artery (FMA86342 and FMA86344)');
    expect(attributionFile).not.toMatch(/similarity fit/i);
  });
  test('says every vessel mesh is kept except three byte-identical duplicates', () => {
    expect(attributionFile).toContain('Every vessel mesh is kept except three byte-identical duplicates (FJ2013, FJ2386 and FJ2394)');
    expect(attributionFile).not.toContain('none was left out');
  });
  test('links the BodyParts3D licence, dataset and publication', () => {
    for (const link of [
      'https://dbarchive.biosciencedbc.jp/en/bodyparts3d/lic.html',
      'https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html',
      'doi:10.1093/nar/gkn613',
    ]) {
      expect(attributionFile).toContain(link);
    }
  });
});
