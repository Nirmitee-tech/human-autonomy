/**
 * Proposes the skeleton curation CSVs from BodyParts3D mesh headers. Run once, then review and
 * edit the CSVs by hand: from then on they are the source of truth, so this refuses to overwrite
 * them unless given --force.
 *
 *   pnpm --filter pipeline exec tsx src/propose-skeleton.ts [--force]
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CURATION_DIR,
  GROUPS_FILE,
  PARTS_FILE,
  formatCuration,
  sideFromName,
  validateCuration,
  type Curation,
  type GroupRow,
  type PartKind,
  type PartRow,
  type Region,
} from './curation.js';
import { bp3dObjDir } from './fetch.js';
import { loadFmaIndex, type FmaIndex } from './fma.js';
import { readMeshHeaders, type ObjHeader } from './obj.js';

// ---------------------------------------------------------------- group tree

/** A group; `region` is given only where parts sit directly in the group. */
interface GroupDef {
  id: string;
  display?: string;
  region?: Region;
  children?: GroupDef[];
}

const node = (id: string, opts: Omit<GroupDef, 'id' | 'children'> = {}, children?: GroupDef[]): GroupDef => ({
  id,
  ...opts,
  children,
});

/** Sided groups as [right, left]. */
type Pair = readonly [right: string, left: string];
const OSSICLES: Pair = ['FMA270181', 'FMA270185'];
const RIBS: Pair = ['FMA264792', 'FMA264793'];
const COSTAL_CARTILAGES: Pair = ['FMA85214', 'FMA85215'];
const UPPER = {
  limb: ['FMA24160', 'FMA24161'],
  girdle: ['FMA24163', 'FMA24164'],
  free: ['FMA24165', 'FMA24166'],
  forearm: ['FMA71200', 'FMA71201'],
  hand: ['FMA24167', 'FMA24168'],
  carpals: ['FMA71894', 'FMA71895'],
  metacarpals: ['FMA71896', 'FMA71897'],
  phalanges: ['FMA71898', 'FMA71899'],
} as const satisfies Record<string, Pair>;
const LOWER = {
  limb: ['FMA24169', 'FMA24170'],
  free: ['FMA24174', 'FMA24175'],
  leg: ['FMA281876', 'FMA281878'],
  foot: ['FMA24224', 'FMA24225'],
  tarsals: ['FMA78508', 'FMA78509'],
  metatarsals: ['FMA78510', 'FMA78511'],
  phalanges: ['FMA231317', 'FMA231319'],
} as const satisfies Record<string, Pair>;

const AXIAL = 'FMA71221';
const NEUROCRANIUM = 'FMA53672';
const VISCEROCRANIUM = 'FMA53673';
const VERTEBRAL_COLUMN = 'FMA13478';
const CERVICAL = 'FMA24138';
const THORACIC = 'FMA9140';
const LUMBAR = 'FMA16203';
const STERNUM = 'FMA7485';
const UPPER_TEETH = 'FMA269582';
const LOWER_TEETH = 'FMA269584';

const upperLimb = (s: 0 | 1): GroupDef =>
  node(UPPER.limb[s], {}, [
    node(UPPER.girdle[s], { region: 'Pectoral girdle' }),
    node(UPPER.free[s], { region: 'Upper limb' }, [
      node(UPPER.forearm[s], { region: 'Upper limb' }),
      node(UPPER.hand[s], { region: 'Upper limb' }, [
        node(UPPER.carpals[s], { region: 'Upper limb' }),
        node(UPPER.metacarpals[s], { region: 'Upper limb' }),
        node(UPPER.phalanges[s], { region: 'Upper limb' }),
      ]),
    ]),
  ]);

const lowerLimb = (s: 0 | 1): GroupDef =>
  node(LOWER.limb[s], { region: 'Pelvic girdle' }, [
    node(LOWER.free[s], { region: 'Lower limb' }, [
      node(LOWER.leg[s], { region: 'Lower limb' }),
      node(LOWER.foot[s], { region: 'Lower limb' }, [
        node(LOWER.tarsals[s], { region: 'Lower limb' }),
        node(LOWER.metatarsals[s], { region: 'Lower limb' }),
        node(LOWER.phalanges[s], { region: 'Lower limb' }),
      ]),
    ]),
  ]);

const TREE: GroupDef = node('FMA23881', { display: 'Skeleton' }, [
  node(AXIAL, { region: 'Neck' }, [
    node('FMA46565', {}, [node(NEUROCRANIUM, { region: 'Skull' }), node(VISCEROCRANIUM, { region: 'Skull' })]),
    node('FMA71330', {}, OSSICLES.map((id) => node(id, { region: 'Ear' }))),
    node(VERTEBRAL_COLUMN, { region: 'Vertebral column' }, [CERVICAL, THORACIC, LUMBAR].map((id) =>
      node(id, { region: 'Vertebral column' }),
    )),
    node('FMA7480', {}, [STERNUM, ...RIBS, ...COSTAL_CARTILAGES].map((id) => node(id, { region: 'Thoracic cage' }))),
  ]),
  node('FMA71222', {}, [upperLimb(0), upperLimb(1), lowerLimb(0), lowerLimb(1)]),
  node('FMA75152', { display: 'Teeth' }, [
    node(UPPER_TEETH, { display: 'Upper teeth', region: 'Teeth' }),
    node(LOWER_TEETH, { display: 'Lower teeth', region: 'Teeth' }),
  ]),
]);

// ---------------------------------------------------------------- name rules

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
/** "first|second|…" for ordinals from..to (1-based), optionally capitalised. */
const ord = (from: number, to: number, capital = false) =>
  ORDINALS.slice(from - 1, to)
    .map((o) => (capital ? o[0]!.toUpperCase() + o.slice(1) : o))
    .join('|');
const TOOTH = '(?:central secondary incisor|lateral secondary incisor|secondary canine|(?:first|second) secondary (?:premolar|molar))';

interface Rule {
  re: RegExp;
  group: string | Pair;
  kind?: PartKind; // default bone
  /** Default: the row's own ID for bones, empty for everything else. */
  standardBone?: string | null;
}

/** Whole-name matches only, so muscles, vessels and nerves named after bones never match. */
const RULES: Rule[] = [
  { re: /^(?:Frontal bone|Occipital bone|Sphenoid bone|Ethmoid|(?:Left|Right) (?:parietal|temporal) bone)$/, group: NEUROCRANIUM },
  {
    re: /^(?:Vomer|Mandible|(?:Left|Right) (?:nasal bone|maxilla|lacrimal bone|zygomatic bone|palatine bone|inferior nasal concha))$/,
    group: VISCEROCRANIUM,
  },
  { re: /^Hyoid bone$/, group: AXIAL },
  { re: new RegExp(`^(?:Atlas|Axis|(?:${ord(3, 7, true)}) cervical vertebra)$`), group: CERVICAL },
  { re: new RegExp(`^Intervertebral disk of (?:axis|(?:${ord(3, 7)}) cervical vertebra)$`), group: CERVICAL, kind: 'disc' },
  { re: new RegExp(`^(?:${ord(1, 12, true)}) thoracic vertebra$`), group: THORACIC },
  { re: new RegExp(`^Intervertebral disk of (?:${ord(1, 12)}) thoracic vertebra$`), group: THORACIC, kind: 'disc' },
  { re: new RegExp(`^(?:${ord(1, 5, true)}) lumbar vertebra$`), group: LUMBAR },
  { re: new RegExp(`^Intervertebral disk of (?:${ord(1, 5)}) lumbar vertebra$`), group: LUMBAR, kind: 'disc' },
  { re: /^Sacrum$/, group: VERTEBRAL_COLUMN },
  { re: /^(?:Manubrium|Body of sternum|Xiphoid process)$/, group: STERNUM, standardBone: STERNUM },
  { re: new RegExp(`^(?:Left|Right) (?:${ord(1, 12)}) rib$`), group: RIBS },
  { re: new RegExp(`^(?:Left|Right) (?:${ord(1, 7)}) costal cartilage$`), group: COSTAL_CARTILAGES, kind: 'cartilage' },
  { re: /^(?:Left|Right) (?:clavicle|scapula)$/, group: UPPER.girdle },
  { re: /^(?:Left|Right) humerus$/, group: UPPER.free },
  { re: /^(?:Left|Right) (?:radius|ulna)$/, group: UPPER.forearm },
  {
    re: /^(?:Left|Right) (?:scaphoid|lunate|triquetral|pisiform|trapezium|trapezoid|capitate|hamate)$/,
    group: UPPER.carpals,
  },
  { re: new RegExp(`^(?:Left|Right) (?:${ord(1, 5)}) metacarpal bone$`), group: UPPER.metacarpals },
  {
    re: /^(?:Proximal|Middle|Distal) phalanx of (?:left|right) (?:thumb|index finger|middle finger|ring finger|little finger)$/,
    group: UPPER.phalanges,
  },
  { re: /^(?:Left|Right) hip bone$/, group: LOWER.limb },
  { re: /^(?:Left|Right) (?:femur|patella)$/, group: LOWER.free },
  { re: /^(?:Left|Right) (?:tibia|fibula)$/, group: LOWER.leg },
  { re: /^Sesamoid bone of (?:left|right) foot$/, group: LOWER.foot, standardBone: null },
  {
    re: /^(?:(?:Left|Right) (?:talus|calcaneus|cuboid bone|(?:medial|intermediate|lateral) cuneiform bone)|Navicular bone of (?:left|right) foot)$/,
    group: LOWER.tarsals,
  },
  { re: new RegExp(`^(?:Left|Right) (?:${ord(1, 5)}) metatarsal bone$`), group: LOWER.metatarsals },
  {
    re: /^(?:Proximal|Middle|Distal) phalanx of (?:left|right) (?:big toe|second toe|third toe|fourth toe|little toe)$/,
    group: LOWER.phalanges,
  },
  { re: new RegExp(`^(?:Left|Right) upper ${TOOTH} tooth$`), group: UPPER_TEETH, kind: 'tooth' },
  { re: new RegExp(`^(?:Left|Right) lower ${TOOTH} tooth$`), group: LOWER_TEETH, kind: 'tooth' },
];

/** Meshes whose source concept is wrong or too generic for a part row. */
const MESH_OVERRIDES: Record<string, { id: string; name: string; reason: string }> = {
  FJ3211: {
    id: 'FMA13509',
    name: 'Intervertebral disk of twelfth thoracic vertebra',
    reason:
      'Source tags FJ3211 with the generic concept FMA10446 (Intervertebral disk); ' +
      'by position (z 1061-1079 mm, between the T11 and L1 discs) it is the T12-L1 disc',
  },
};

/**
 * Meshes left out on purpose. Do not de-duplicate by Representation ID: each sesamoid concept's
 * two meshes share one but are different pieces.
 */
const EXCLUDED_MESHES = new Set([
  'FJ2772', // hyoid bone: byte-identical duplicate of FJ3201 (only the File ID header line differs)
]);

/** Standard bones with no BodyParts3D mesh; named by their FMA label. */
const NO_MESH_BONES: Array<{ id: string; group: string }> = [
  { id: 'FMA20229', group: VERTEBRAL_COLUMN }, // coccyx
  { id: 'FMA74052', group: OSSICLES[0] }, // right malleus
  { id: 'FMA74050', group: OSSICLES[0] }, // right incus
  { id: 'FMA74048', group: OSSICLES[0] }, // right stapes
  { id: 'FMA74053', group: OSSICLES[1] }, // left malleus
  { id: 'FMA74051', group: OSSICLES[1] }, // left incus
  { id: 'FMA74049', group: OSSICLES[1] }, // left stapes
];

// ---------------------------------------------------------------- proposal

function label(fma: FmaIndex, id: string): string {
  const entry = fma[id];
  if (!entry) throw new Error(`${id} not in FMA`);
  return entry.label;
}

export function proposeSkeleton(headers: Map<string, ObjHeader>, fma: FmaIndex): Curation {
  const groups: GroupRow[] = [];
  const regionOf = new Map<string, Region | undefined>();
  const walk = (g: GroupDef, parentId: string | null) => {
    groups.push({ id: g.id, name: g.display ?? label(fma, g.id), parentId });
    regionOf.set(g.id, g.region);
    for (const child of g.children ?? []) walk(child, g.id);
  };
  walk(TREE, null);

  const rows = new Map<string, PartRow>();
  const regionFor = (groupId: string, name: string): Region => {
    const region = regionOf.get(groupId);
    if (!region) throw new Error(`"${name}" placed in ${groupId}, which holds no parts`);
    return region;
  };

  for (const h of [...headers.values()].sort((a, b) => (a.fileId < b.fileId ? -1 : 1))) {
    if (EXCLUDED_MESHES.has(h.fileId)) continue;
    const override = MESH_OVERRIDES[h.fileId];
    const id = override?.id ?? h.conceptId;
    const name = override?.name ?? h.name;
    const matches = RULES.filter((r) => r.re.test(name));
    if (matches.length === 0) continue;
    if (matches.length > 1) throw new Error(`${h.fileId} "${name}" matches ${matches.length} rules`);
    const rule = matches[0]!;
    const side = sideFromName(name);
    let groupId: string;
    if (typeof rule.group === 'string') groupId = rule.group;
    else if (side === 'midline') throw new Error(`${h.fileId} "${name}" needs a side`);
    else groupId = rule.group[side === 'right' ? 0 : 1];

    const existing = rows.get(id);
    if (existing) {
      if (existing.name !== name || existing.groupId !== groupId) {
        throw new Error(`${h.fileId} "${name}" shares ${id} with "${existing.name}"`);
      }
      existing.maleMeshIds.push(h.fileId);
      continue;
    }
    const kind = rule.kind ?? 'bone';
    rows.set(id, {
      id,
      name,
      kind,
      side,
      region: regionFor(groupId, name),
      groupId,
      standardBoneId: rule.standardBone === undefined ? (kind === 'bone' ? id : null) : rule.standardBone,
      maleMeshIds: [h.fileId],
      idOverrideReason: override?.reason ?? null,
    });
  }

  for (const b of NO_MESH_BONES) {
    const name = label(fma, b.id);
    rows.set(b.id, {
      id: b.id,
      name,
      kind: 'bone',
      side: sideFromName(name),
      region: regionFor(b.group, name),
      groupId: b.group,
      standardBoneId: b.id,
      maleMeshIds: [],
      idOverrideReason: null,
    });
  }

  const groupOrder = new Map(groups.map((g, i) => [g.id, i]));
  const parts = [...rows.values()]
    .map((p) => ({ ...p, maleMeshIds: [...p.maleMeshIds].sort() }))
    .sort((a, b) => groupOrder.get(a.groupId)! - groupOrder.get(b.groupId)! || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { parts, groups };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const partsPath = join(CURATION_DIR, PARTS_FILE);
  const groupsPath = join(CURATION_DIR, GROUPS_FILE);
  if (!process.argv.includes('--force') && (existsSync(partsPath) || existsSync(groupsPath))) {
    console.error(`${CURATION_DIR} already has curation files (hand edits would be lost). Re-run with --force to overwrite.`);
    process.exit(1);
  }
  const [headers, fma] = await Promise.all([bp3dObjDir().then(readMeshHeaders), loadFmaIndex()]);
  const curation = proposeSkeleton(headers, fma);
  const csv = formatCuration(curation);
  mkdirSync(CURATION_DIR, { recursive: true });
  writeFileSync(partsPath, csv.parts);
  writeFileSync(groupsPath, csv.groups);
  const report = validateCuration(curation, { meshHeaders: headers, fma });
  console.log(`wrote ${partsPath}\nwrote ${groupsPath}`);
  console.log(report.counts);
  for (const w of report.warnings) console.warn(`warning: ${w}`);
  for (const e of report.errors) console.error(`error: ${e}`);
  if (report.errors.length > 0) process.exit(1);
}
