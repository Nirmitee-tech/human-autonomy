// The committed lists of a generated layer (spec §9.3): curation/<layer>-parts.csv, -groups.csv and -excluded.csv,
// written by `pnpm pipeline:generate <layer>` from the rules plus the hand-edited curation/<layer>-overrides.csv.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BodyPart } from '../../../packages/human-body/src/core/types.js';
import { GROUP_COLUMNS, readTable, toCsv } from './curation.js';
import { compareIds, GENERATED_LAYERS, type GeneratedLayerId, type LayerPartRow, type Proposal } from './layer-rules.js';

export const LAYER_PART_COLUMNS = ['id', 'name', 'kind', 'side', 'region', 'group_id', 'male_mesh_ids', 'sensitive'] as const;
export const EXCLUDED_COLUMNS = ['mesh_id', 'reason'] as const;
export const OVERRIDE_COLUMNS = ['target', 'field', 'value', 'reason'] as const;

/**
 * One row of curation/<layer>-overrides.csv. `target` is a part id for every field, or a group id for `name`,
 * or a mesh id for `exclude`, whose `value` is the exclusion reason shown in the lists and the report, or a mesh id
 * for `add_mesh` and `move_mesh`, whose `value` is the part that gets the mesh. `add_mesh` is only for a source mesh
 * without a concept, which no rule can claim; `move_mesh` takes a mesh from the part that holds it (the generator
 * checks both). `exclude_mesh` is `exclude` for a mesh no part holds (a near-copy of a mesh another part ships, or a
 * mesh without a concept no part wants): its `value` is the reason, and the generator refuses it for a held mesh.
 * `description`, with an empty value, drops the description a part's text sources give it, when that
 * text describes another structure; text is never written by hand. `synonyms`, likewise empty, drops the synonyms.
 */
export interface Override {
  target: string;
  field: 'name' | 'kind' | 'side' | 'region' | 'group_id' | 'sensitive' | 'exclude' | 'add_mesh' | 'move_mesh' | 'exclude_mesh' | 'description' | 'synonyms';
  value: string;
  reason: string;
}

const FIELDS: readonly Override['field'][] = [
  'name', 'kind', 'side', 'region', 'group_id', 'sensitive', 'exclude', 'add_mesh', 'move_mesh', 'exclude_mesh', 'description', 'synonyms',
];
/** Every BodyPart kind (a Record, so the compiler flags a kind added to the package type and missing here). */
const KINDS: Record<BodyPart['kind'], true> = {
  bone: true, cartilage: true, membrane: true, disc: true, tooth: true, skin: true, hair: true, muscle: true, tendon: true, organ: true,
  artery: true, vein: true, nerve: true, ganglion: true, 'spinal-cord': true, 'lymph-vessel': true, 'lymph-node': true,
};
const SIDES: readonly LayerPartRow['side'][] = ['left', 'right', 'midline'];

export type LayerCsvs = { parts: string; groups: string; excluded: string };
export const layerCsvFile = (layer: GeneratedLayerId, kind: keyof LayerCsvs | 'overrides') => `${layer}-${kind}.csv`;

// ---------------------------------------------------------------- overrides

/** Lines starting with `#` above the header are comments. Every row needs a reason; an exclude row gives it in `value`. */
export function parseOverrides(text: string, file: string): Override[] {
  const seen = new Set<string>();
  return readTable(text, OVERRIDE_COLUMNS, file).map((r, i) => {
    const where = `${file} row ${i + 1}`;
    if (r.target === '') throw new Error(`${where}: empty target`);
    if (!(FIELDS as string[]).includes(r.field)) throw new Error(`${where}: unknown field "${r.field}" (expected ${FIELDS.join(', ')})`);
    const key = `${r.target} ${r.field}`;
    if (seen.has(key)) throw new Error(`${where}: a second ${r.field} override on ${r.target}`);
    seen.add(key);
    const reasonInValue = r.field === 'exclude' || r.field === 'exclude_mesh';
    if (reasonInValue && r.value === '') throw new Error(`${where}: ${r.field === 'exclude' ? 'an exclude' : 'an exclude_mesh'} row needs the reason in value`);
    if (!reasonInValue && r.reason === '') throw new Error(`${where}: needs a reason`);
    return { target: r.target, field: r.field as Override['field'], value: r.value, reason: r.reason };
  });
}

/** curation/<layer>-overrides.csv; a layer without the file has no overrides. */
export function loadOverrides(layer: GeneratedLayerId, dir: string): Override[] {
  const file = layerCsvFile(layer, 'overrides');
  let text: string;
  try {
    text = readFileSync(join(dir, file), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  return parseOverrides(text, file);
}

/**
 * Applies the overrides to a copy of `p`: field changes and added or moved meshes first, then exclusions (so row
 * order does not matter). An exclusion or a move takes the mesh out of its part, and a part left with no mesh
 * disappears. Overrides whose target is not in the proposal come back in `unused`, and field overrides (name, kind,
 * side, region, group_id, sensitive) that set what the proposal holds already come back in `redundant` (ruling C9);
 * the build fails on both. An invalid value throws.
 */
export function applyOverrides(p: Proposal, overrides: Override[]): { proposal: Proposal; unused: Override[]; redundant: Override[] } {
  const proposal = structuredClone(p);
  const parts = new Map(proposal.parts.map((x) => [x.id, x]));
  const groups = new Map(proposal.groups.map((g) => [g.id, g]));
  const unused = new Set<Override>();
  const redundant = new Set<Override>();
  const check = (o: Override, ok: boolean, expected: string) => {
    if (!ok) throw new Error(`override ${o.field} on ${o.target}: invalid value "${o.value}" (expected ${expected})`);
  };
  /** Sets a field, unless it holds the value already: the override is then redundant. */
  const set = <T, K extends keyof T>(o: Override, target: T, key: K, value: T[K]) => {
    if (target[key] === value) redundant.add(o);
    else target[key] = value;
  };

  /** Parts that lost a mesh; those left with none are dropped at the end (a swap empties a part only for a moment). */
  const emptied = new Set<LayerPartRow>();
  for (const o of overrides) {
    if (o.field === 'exclude' || o.field === 'exclude_mesh') continue;
    if (o.field === 'add_mesh' || o.field === 'move_mesh') {
      const to = parts.get(o.value);
      check(o, to !== undefined, 'a part of this layer');
      if (o.field === 'move_mesh') {
        for (const from of proposal.parts.filter((x) => x.maleMeshIds.includes(o.target))) {
          from.maleMeshIds = from.maleMeshIds.filter((m) => m !== o.target);
          emptied.add(from);
        }
      }
      to!.maleMeshIds.push(o.target);
      continue;
    }
    const part = parts.get(o.target);
    if (o.field === 'name') {
      const named = part ?? groups.get(o.target);
      if (!named) unused.add(o);
      else {
        check(o, o.value !== '', 'a name');
        set(o, named, 'name', o.value);
      }
      continue;
    }
    if (!part) {
      unused.add(o);
      continue;
    }
    switch (o.field) {
      case 'kind':
        check(o, Object.hasOwn(KINDS, o.value), Object.keys(KINDS).join(', '));
        set(o, part, 'kind', o.value as BodyPart['kind']);
        break;
      case 'side':
        check(o, (SIDES as string[]).includes(o.value), SIDES.join(', '));
        set(o, part, 'side', o.value as LayerPartRow['side']);
        break;
      case 'region':
        check(o, o.value !== '', 'a region');
        set(o, part, 'region', o.value);
        break;
      case 'group_id':
        check(o, groups.has(o.value), 'a group of this layer');
        set(o, part, 'groupId', o.value);
        break;
      case 'sensitive':
        check(o, o.value === 'true' || o.value === 'false', 'true or false');
        set(o, part, 'sensitive', o.value === 'true');
        break;
      case 'description':
        check(o, o.value === '', 'an empty value: an override drops a description, it never writes one');
        part.dropDescription = true;
        break;
      case 'synonyms':
        check(o, o.value === '', 'an empty value: an override drops synonyms, it never writes them');
        part.dropSynonyms = true;
        break;
    }
  }

  for (const o of overrides) {
    if (o.field === 'exclude_mesh') {
      // The generator has checked that no part holds the mesh; a row for one the proposal excludes already changes nothing.
      check(o, o.value !== '', 'the exclusion reason');
      if (proposal.excluded.some((e) => e.meshId === o.target)) unused.add(o);
      else proposal.excluded.push({ meshId: o.target, reason: o.value });
      continue;
    }
    if (o.field !== 'exclude') continue;
    check(o, o.value !== '', 'the exclusion reason');
    const already = proposal.excluded.find((e) => e.meshId === o.target);
    // Every part that holds the mesh loses it, and a part left with no mesh disappears.
    const holders = proposal.parts.filter((x) => x.maleMeshIds.includes(o.target));
    for (const part of holders) {
      part.maleMeshIds = part.maleMeshIds.filter((m) => m !== o.target);
      emptied.add(part);
    }
    if (already) already.reason = o.value;
    else if (holders.length === 0) unused.add(o);
    else proposal.excluded.push({ meshId: o.target, reason: o.value });
  }
  proposal.parts = proposal.parts.filter((x) => !(emptied.has(x) && x.maleMeshIds.length === 0));
  return { proposal, unused: overrides.filter((o) => unused.has(o)), redundant: overrides.filter((o) => redundant.has(o)) };
}

// ---------------------------------------------------------------- the committed lists

/** The rules file of each layer; the arteries and the veins share one (`rules/vessels.ts`). */
const rulesFile = (layer: GeneratedLayerId) => (layer === 'arteries' || layer === 'veins' ? 'vessels' : layer);

/** The first line of every generated CSV; readTable skips it. */
const generatedMarker = (layer: GeneratedLayerId) =>
  `# Generated by pnpm pipeline:generate ${layer} from BodyParts3D and FMA (rules: tools/pipeline/src/rules/${rulesFile(layer)}.ts; ` +
  `fixes: curation/${layer}-overrides.csv). Do not edit by hand.\n`;

/** The three lists, byte-stable: fixed columns, rows (and each part's meshes) sorted by id, `\n` line endings. */
export function formatLayerCsvs(layer: GeneratedLayerId, p: Proposal): LayerCsvs {
  const marker = generatedMarker(layer);
  const sorted = <T>(xs: T[], id: (x: T) => string) => [...xs].sort((a, b) => compareIds(id(a), id(b)));
  return {
    parts:
      marker +
      toCsv(
        LAYER_PART_COLUMNS,
        sorted(p.parts, (x) => x.id).map((x) => [
          x.id, x.name, x.kind, x.side, x.region, x.groupId, [...x.maleMeshIds].sort(compareIds).join(' '), String(x.sensitive),
        ]),
      ),
    groups: marker + toCsv(GROUP_COLUMNS, sorted(p.groups, (g) => g.id).map((g) => [g.id, g.name, g.parentId ?? ''])),
    excluded: marker + toCsv(EXCLUDED_COLUMNS, sorted(p.excluded, (e) => e.meshId).map((e) => [e.meshId, e.reason])),
  };
}

const LIST_KINDS = ['parts', 'groups', 'excluded'] as const;

/** One message per committed list in `dir` that is missing or differs from `generated`. */
export function checkFresh(layer: GeneratedLayerId, generated: LayerCsvs, dir: string): string[] {
  const messages: string[] = [];
  for (const kind of LIST_KINDS) {
    const file = layerCsvFile(layer, kind);
    let committed: string | undefined;
    try {
      committed = readFileSync(join(dir, file), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (committed === undefined) messages.push(`curation/${file} is missing: run pnpm pipeline:generate ${layer}`);
    else if (committed !== generated[kind]) messages.push(`curation/${file} is out of date: run pnpm pipeline:generate ${layer}`);
  }
  return messages;
}

export function writeLayerCsvs(layer: GeneratedLayerId, csvs: LayerCsvs, dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const kind of LIST_KINDS) {
    const path = join(dir, layerCsvFile(layer, kind));
    writeFileSync(`${path}.tmp`, csvs[kind]);
    renameSync(`${path}.tmp`, path);
  }
}

const LIST_FILE = /^(skin|muscles|organs|arteries|veins|nervous|lymphatic)-(?:parts|groups|excluded|overrides)\.csv$/;

/** One message per curation list or overrides file in `dir` that belongs to a generated layer with no rules. */
export function checkLeftoverFiles(dir: string, layersWithRules: GeneratedLayerId[]): string[] {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const messages: string[] = [];
  for (const file of files.sort()) {
    const layer = LIST_FILE.exec(file)?.[1] as GeneratedLayerId | undefined;
    if (layer && (GENERATED_LAYERS as string[]).includes(layer) && !layersWithRules.includes(layer)) {
      messages.push(`curation/${file} belongs to ${layer}, which has no rules`);
    }
  }
  return messages;
}
