import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bp3dObjDir } from './fetch.js';
import { loadFmaIndex, type FmaIndex } from './fma.js';
import { readMeshHeaders } from './obj.js';

export type Region =
  | 'Skull'
  | 'Ear'
  | 'Neck'
  | 'Vertebral column'
  | 'Thoracic cage'
  | 'Pectoral girdle'
  | 'Upper limb'
  | 'Pelvic girdle'
  | 'Lower limb'
  | 'Teeth';
export type PartKind = 'bone' | 'cartilage' | 'disc' | 'tooth';
export type Side = 'left' | 'right' | 'midline';

export const REGIONS: readonly Region[] = [
  'Skull', 'Ear', 'Neck', 'Vertebral column', 'Thoracic cage',
  'Pectoral girdle', 'Upper limb', 'Pelvic girdle', 'Lower limb', 'Teeth',
];
const KINDS: readonly PartKind[] = ['bone', 'cartilage', 'disc', 'tooth'];
const SIDES: readonly Side[] = ['left', 'right', 'midline'];

export interface PartRow {
  id: string;
  name: string;
  kind: PartKind;
  side: Side;
  region: Region;
  groupId: string;
  standardBoneId: string | null;
  maleMeshIds: string[];
  idOverrideReason: string | null;
  /**
   * Present in a body but not in the standard 206 (the female's sixth lumbar vertebra and its disc). Only a variant may
   * carry a namespaced `variant:` id instead of an FMA id, for a variant FMA has no concept for.
   */
  variant?: true;
}

export interface GroupRow {
  id: string;
  name: string;
  parentId: string | null;
}

export interface Curation {
  parts: PartRow[];
  groups: GroupRow[];
}

export interface CurationReport {
  errors: string[];
  warnings: string[];
  counts: Record<string, number>;
}

export const PART_COLUMNS = [
  'id', 'name', 'kind', 'side', 'region', 'group_id', 'standard_bone_id', 'male_mesh_ids', 'id_override_reason', 'variant',
] as const;
export const GROUP_COLUMNS = ['id', 'name', 'parent_id'] as const;

export const CURATION_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'curation');
export const PARTS_FILE = 'skeleton-parts.csv';
export const GROUPS_FILE = 'skeleton-groups.csv';
/** Uberon nodes whose own definition is known to be defective upstream (see applyTextSkip in text.ts). */
export const TEXT_SKIP_FILE = 'text-skip.csv';

const FMA_ID = /^FMA\d+$/;
/** A variant's id when FMA has no concept for it: `variant:` and a lower-case, hyphenated name. */
const VARIANT_ID = /^variant:[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** "Left …", "Right …", "… of left …", "… of right …"; anything else is midline. */
export function sideFromName(name: string): Side {
  if (/^left\b|\bof left\b/i.test(name)) return 'left';
  if (/^right\b|\bof right\b/i.test(name)) return 'right';
  return 'midline';
}

// ---------------------------------------------------------------- CSV

/** RFC 4180: comma-separated, `"` quotes fields, `""` escapes a quote; blank lines are skipped. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      field += ch;
    }
  }
  if (quoted) throw new Error('unterminated quoted field');
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

/**
 * Rows of a CSV whose header must be exactly `columns`. Lines starting with `#` before the header are comments
 * and are skipped: the generated layer CSVs open with one that says how they were made (see layer-curation.ts).
 */
export function readTable<C extends string>(text: string, columns: readonly C[], file: string): Array<Record<C, string>> {
  const [header, ...rows] = parseCsv(text.replace(/^(?:#[^\n]*(?:\n|$))+/, ''));
  if (!header || header.join(',') !== columns.join(',')) {
    throw new Error(`${file}: header must be "${columns.join(',')}"`);
  }
  return rows.map((r, i) => {
    if (r.length !== columns.length) {
      throw new Error(`${file} row ${i + 1}: expected ${columns.length} fields, got ${r.length}`);
    }
    return Object.fromEntries(columns.map((c, j) => [c, r[j]!.trim()])) as Record<C, string>;
  });
}

function csvField(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** One header line and one line per row, each ending in `\n`; fields quoted only where needed. */
export function toCsv(columns: readonly string[], rows: string[][]): string {
  return `${[columns, ...rows].map((r) => r.map(csvField).join(',')).join('\n')}\n`;
}

export function parseCuration(partsCsv: string, groupsCsv: string): Curation {
  const parts = readTable(partsCsv, PART_COLUMNS, PARTS_FILE).map((r): PartRow => {
    if (r.variant !== '' && r.variant !== 'true') throw new Error(`${PARTS_FILE}: variant of ${r.id} must be "true" or empty, got "${r.variant}"`);
    return {
      id: r.id,
      name: r.name,
      kind: r.kind as PartKind,
      side: r.side as Side,
      region: r.region as Region,
      groupId: r.group_id,
      standardBoneId: r.standard_bone_id || null,
      maleMeshIds: r.male_mesh_ids.split(/\s+/).filter(Boolean),
      idOverrideReason: r.id_override_reason || null,
      ...(r.variant === 'true' ? { variant: true as const } : {}),
    };
  });
  const groups = readTable(groupsCsv, GROUP_COLUMNS, GROUPS_FILE).map(
    (r): GroupRow => ({ id: r.id, name: r.name, parentId: r.parent_id || null }),
  );
  return { parts, groups };
}

export function formatCuration(c: Curation): { parts: string; groups: string } {
  return {
    parts: toCsv(
      PART_COLUMNS,
      c.parts.map((p) => [
        p.id, p.name, p.kind, p.side, p.region, p.groupId, p.standardBoneId ?? '',
        p.maleMeshIds.join(' '), p.idOverrideReason ?? '', p.variant ? 'true' : '',
      ]),
    ),
    groups: toCsv(GROUP_COLUMNS, c.groups.map((g) => [g.id, g.name, g.parentId ?? ''])),
  };
}

export function loadCuration(dir: string): Curation {
  return parseCuration(readFileSync(join(dir, PARTS_FILE), 'utf8'), readFileSync(join(dir, GROUPS_FILE), 'utf8'));
}

// ---------------------------------------------------------------- validation

export function validateCuration(
  c: Curation,
  ctx: { meshHeaders: Map<string, { conceptId: string }>; fma: FmaIndex },
): CurationReport {
  const { parts, groups } = c;
  const errors: string[] = [];
  const warnings: string[] = [];

  // IDs are FMA IDs; a variant FMA has no concept for has a `variant:` id instead.
  const checkId = (v: string, where: string) => {
    if (!FMA_ID.test(v)) errors.push(`not an FMA id: ${v} (${where})`);
  };
  for (const p of parts) {
    if (!VARIANT_ID.test(p.id)) checkId(p.id, 'part id');
    else if (!p.variant) errors.push(`not an FMA id: ${p.id} (part id; a variant: id needs variant true)`);
    checkId(p.groupId, `group_id of ${p.id}`);
    if (p.standardBoneId !== null) checkId(p.standardBoneId, `standard_bone_id of ${p.id}`);
  }
  for (const g of groups) {
    checkId(g.id, 'group id');
    if (g.parentId !== null) checkId(g.parentId, `parent_id of ${g.id}`);
  }

  // One namespace for parts and groups.
  const allIds = new Set<string>();
  const reported = new Set<string>();
  for (const id of [...parts.map((p) => p.id), ...groups.map((g) => g.id)]) {
    if (allIds.has(id) && !reported.has(id)) {
      errors.push(`duplicate id ${id}`);
      reported.add(id);
    }
    allIds.add(id);
  }

  // Column values.
  for (const p of parts) {
    if (!p.name) errors.push(`${p.id}: empty name`);
    if (!KINDS.includes(p.kind)) errors.push(`${p.id}: invalid kind "${p.kind}"`);
    if (!REGIONS.includes(p.region)) errors.push(`${p.id}: invalid region "${p.region}"`);
    if (!SIDES.includes(p.side)) errors.push(`${p.id}: invalid side "${p.side}"`);
    else if (p.side !== sideFromName(p.name)) {
      warnings.push(`${p.id}: side is ${p.side} but name "${p.name}" says ${sideFromName(p.name)}`);
    }
  }
  for (const g of groups) if (!g.name) errors.push(`${g.id}: empty name`);

  // Group references, cycles, single root.
  const parentOf = new Map(groups.map((g) => [g.id, g.parentId]));
  for (const p of parts) if (!parentOf.has(p.groupId)) errors.push(`unknown group ${p.groupId} (group of ${p.id})`);
  for (const g of groups) {
    if (g.parentId !== null && !parentOf.has(g.parentId)) errors.push(`unknown group ${g.parentId} (parent of ${g.id})`);
  }
  const inCycle = new Set<string>();
  for (const g of groups) {
    const path: string[] = [];
    let cur: string | null | undefined = g.id;
    while (cur != null && parentOf.has(cur) && !path.includes(cur)) {
      path.push(cur);
      cur = parentOf.get(cur);
    }
    if (cur == null || !path.includes(cur)) continue;
    const cycle = path.slice(path.indexOf(cur));
    if (cycle.some((id) => inCycle.has(id))) continue;
    for (const id of cycle) inCycle.add(id);
    errors.push(`group cycle: ${[...cycle, cur].join(' > ')}`);
  }
  const roots = groups.filter((g) => g.parentId === null);
  if (groups.length > 0 && roots.length !== 1) {
    errors.push(`expected one root group, found ${roots.length}: ${roots.map((g) => g.id).join(' ')}`);
  }

  // Standard bone references; a variant is not one of the standard 206.
  for (const p of parts) {
    if (p.standardBoneId === null) continue;
    if (p.variant) errors.push(`${p.id}: a variant has no standard bone (standard_bone_id ${p.standardBoneId})`);
    if (p.kind !== 'bone') errors.push(`${p.id}: standard_bone_id set on a ${p.kind}`);
    if (!allIds.has(p.standardBoneId)) errors.push(`${p.id}: standard bone ${p.standardBoneId} is not a part or group`);
  }

  // Meshes: each used once, present in the source, tagged with the row's concept (or overridden with a reason).
  const meshOwner = new Map<string, string>();
  for (const p of parts) {
    let mismatch = false;
    for (const m of p.maleMeshIds) {
      const owner = meshOwner.get(m);
      if (owner !== undefined) errors.push(`mesh ${m} used by ${owner} and ${p.id}`);
      else meshOwner.set(m, p.id);
      const header = ctx.meshHeaders.get(m);
      if (!header) {
        errors.push(`mesh ${m} not in source`);
        continue;
      }
      if (header.conceptId !== p.id) {
        mismatch = true;
        if (p.idOverrideReason === null) errors.push(`mesh ${m} is ${header.conceptId}, row says ${p.id}`);
      }
    }
    if (p.idOverrideReason !== null && !mismatch) {
      warnings.push(`${p.id}: id_override_reason given but every mesh is tagged ${p.id}`);
    }
  }

  // Every part and group is a real FMA class; names that differ from the FMA label are only flagged.
  for (const x of [...parts, ...groups]) {
    if (!FMA_ID.test(x.id)) continue;
    const entry = ctx.fma[x.id];
    if (!entry) errors.push(`${x.id} not in FMA`);
    else if (entry.label !== x.name) warnings.push(`${x.id} name "${x.name}" differs from FMA label "${entry.label}"`);
  }

  const standard = new Set<string>();
  const standardWithMesh = new Set<string>();
  for (const p of parts) {
    if (p.standardBoneId === null) continue;
    standard.add(p.standardBoneId);
    if (p.maleMeshIds.length > 0) standardWithMesh.add(p.standardBoneId);
  }
  const ofKind = (k: PartKind) => parts.filter((p) => p.kind === k).length;
  const counts = {
    partRows: parts.length,
    groups: groups.length,
    maleMeshes: parts.reduce((n, p) => n + p.maleMeshIds.length, 0),
    standardBones: standard.size,
    standardBonesWithMaleMesh: standardWithMesh.size,
    bonesRows: ofKind('bone'),
    cartilageRows: ofKind('cartilage'),
    discRows: ofKind('disc'),
    toothRows: ofKind('tooth'),
    idOverrides: parts.filter((p) => p.idOverrideReason !== null).length,
    variantRows: parts.filter((p) => p.variant).length,
  };
  return { errors, warnings, counts };
}

/** Validates the committed curation against the cached BodyParts3D meshes and FMA. */
export async function validateReal(): Promise<CurationReport> {
  const [meshHeaders, fma] = await Promise.all([bp3dObjDir().then(readMeshHeaders), loadFmaIndex()]);
  return validateCuration(loadCuration(CURATION_DIR), { meshHeaders, fma });
}
