// The rule-based layer generator (spec §9.3). In memory, `generate` drops duplicate meshes, runs each layer's
// rules, applies its overrides and sorts every mesh into assigned, excluded or unassigned; the build runs it to
// check the committed lists. As a CLI, `pnpm pipeline:generate <layer>` writes curation/<layer>-*.csv.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CURATION_DIR, loadCuration, type Curation } from './curation.js';
import { bp3dObjDir } from './fetch.js';
import { loadFmaIndex, type FmaIndex } from './fma.js';
import {
  applyOverrides,
  checkFresh,
  checkLeftoverFiles,
  formatLayerCsvs,
  layerCsvFile,
  loadOverrides,
  writeLayerCsvs,
  type LayerCsvs,
  type Override,
} from './layer-curation.js';
import type { LayerId, LayerPart } from './layer-glb.js';
import { readPartMeshes, splitContext } from './layer-input.js';
import {
  ALL_LAYERS,
  ASSIGNMENT_GATE,
  assignmentReport,
  compareIds,
  GENERATED_LAYERS,
  DRAWN_MESH_PREFIX,
  HUBMAP_MESH_PREFIX,
  isRegisteredMesh,
  type Assignment,
  type Exclusion,
  type LayeredExclusion,
  type GeneratedLayerId,
  type LayerRules,
  type MeshInfo,
  type Proposal,
  type RuleContext,
  type SplitContext,
  repeatedMesh,
  sortProposal,
} from './layer-rules.js';
import { scanMeshes } from './mesh-hash.js';
import { readMeshHeaders, type ObjHeader } from './obj.js';
import { LAYER_RULES } from './rules/index.js';
import { skinLandmarks, SKIN_LANDMARK_PARTS, type SkinLandmarks } from './skin/landmarks.js';

export interface GenerateInput {
  /** Every source mesh. */
  meshes: MeshInfo[];
  fma: FmaIndex;
  /** From findDuplicateMeshes: lowest FJ id → its byte-identical copies. */
  duplicates: Map<string, string[]>;
  /** The meshes of the hand-curated layers (the skeleton's male_mesh_ids). */
  curated: Partial<Record<LayerId, string[]>>;
  rules: Partial<Record<GeneratedLayerId, LayerRules>>;
  overrides: Partial<Record<GeneratedLayerId, Override[]>>;
  /** What the rules see besides the meshes and FMA. */
  ctx: RuleContext;
}

export interface GeneratedLayer {
  /** The rules' proposal after the overrides. */
  proposal: Proposal;
  /** The overrides read for this layer. */
  overrides: Override[];
  /** Overrides used (all of them, unless some are stale or redundant). */
  used: number;
  /** Stale overrides: their target is not in the proposal. The build fails on them. */
  unused: Override[];
  /** Overrides that set what the rules give already (ruling C9). The build fails on them. */
  redundant: Override[];
  csvs: LayerCsvs;
}

export interface Generation {
  layers: Partial<Record<GeneratedLayerId, GeneratedLayer>>;
  /** Copies of byte-identical meshes, dropped before the rules run, sorted by mesh id. */
  duplicates: Exclusion[];
  /** The meshes each layer claims. */
  claims: Record<LayerId, string[]>;
  meshes: number;
  assignment: Assignment;
}

/**
 * One exclusion (`duplicate of <kept>`) per dropped copy. The copy a layer already claims is kept (the skeleton's
 * hyoid is FJ3201, so FJ2772 is the duplicate); otherwise the lowest FJ id is.
 */
export function resolveDuplicates(groups: Map<string, string[]>, claimed: Set<string>): Exclusion[] {
  const out: Exclusion[] = [];
  for (const [canonical, others] of groups) {
    const members = [canonical, ...others];
    const kept = members.filter((m) => claimed.has(m));
    if (kept.length > 1) throw new Error(`${kept.join(' and ')} are byte-identical but both claimed: keep one`);
    const keep = kept[0] ?? canonical;
    for (const m of members) if (m !== keep) out.push({ meshId: m, reason: `duplicate of ${keep}` });
  }
  return out.sort((a, b) => compareIds(a.meshId, b.meshId));
}

export function generate(input: GenerateInput): Generation {
  const claims = Object.fromEntries(ALL_LAYERS.map((l) => [l, [...(input.curated[l] ?? [])]])) as Record<LayerId, string[]>;
  const duplicates = resolveDuplicates(input.duplicates, new Set(Object.values(input.curated).flat()));
  const dropped = new Set(duplicates.map((d) => d.meshId));
  const meshes = input.meshes.filter((m) => !dropped.has(m.fileId));
  const given = new Set(meshes.map((m) => m.fileId));
  const byId = new Map(meshes.map((m) => [m.fileId, m]));

  const layers: Generation['layers'] = {};
  const excluded: LayeredExclusion[] = [...duplicates];
  for (const layer of GENERATED_LAYERS) {
    const rules = input.rules[layer];
    if (!rules) continue;
    if (rules.layer !== layer) throw new Error(`the rules registered for ${layer} are for ${rules.layer}`);
    const overrides = input.overrides[layer] ?? [];
    const own = rules.propose(meshes, input.fma, input.ctx);
    // Parts on meshes from another source (spec §9.4: HuBMAP's lobes; the drawn nerves and lymph vessels) join the rules' own, before the overrides.
    const registered = rules.registered?.(input.fma) ?? [];
    for (const r of registered) {
      const other = r.maleMeshIds.find((id) => !isRegisteredMesh(id));
      if (other !== undefined) {
        throw new Error(`${layer}: registered part ${r.id} lists ${other}, which is not a registered mesh id (${HUBMAP_MESH_PREFIX}<node> or ${DRAWN_MESH_PREFIX}<name>)`);
      }
    }
    const registeredIds = new Set(registered.flatMap((r) => r.maleMeshIds));
    const proposed: Proposal = { ...own, parts: [...own.parts, ...registered] };
    checkMeshOverrides(layer, overrides, proposed, byId, claims);
    const { proposal: unsorted, unused, redundant } = applyOverrides(proposed, overrides);
    const proposal = sortProposal(unsorted);
    const repeated = repeatedMesh(proposal.parts);
    if (repeated) throw new Error(`${layer}: ${repeated}`);
    for (const id of [...proposal.parts.flatMap((p) => p.maleMeshIds), ...proposal.excluded.map((e) => e.meshId)]) {
      if (registeredIds.has(id) && !proposal.excluded.some((e) => e.meshId === id)) continue;
      if (!given.has(id)) throw new Error(`${layer} rules claim ${id}, which is not a source mesh or is a dropped duplicate`);
    }
    // A mesh several parts share is cut into pieces by the rules' split, and counts as one claim.
    const holders = new Map<string, string[]>();
    for (const p of proposal.parts) for (const id of p.maleMeshIds) holders.set(id, [...(holders.get(id) ?? []), p.id]);
    for (const [id, parts] of holders) {
      if (parts.length > 1 && !rules.split) {
        throw new Error(`${layer}: mesh ${id} is in parts ${parts.join(', ')}, but the ${layer} rules define no split`);
      }
    }
    // Registered meshes are not BodyParts3D meshes: they claim nothing (the assignment counts source meshes only).
    claims[layer] = [...holders.keys()].filter((id) => !registeredIds.has(id));
    excluded.push(...proposal.excluded.map((e) => ({ ...e, layer })));
    layers[layer] = {
      proposal, overrides, used: overrides.length - unused.length - redundant.length, unused, redundant, csvs: formatLayerCsvs(layer, proposal),
    };
  }
  const assignment = assignmentReport(input.meshes.map((m) => m.fileId), claims, excluded);
  return { layers, duplicates, claims, meshes: input.meshes.length, assignment };
}

/**
 * The mesh overrides must make sense against the rules' proposal. `add_mesh` gives a part only a source mesh without
 * a concept (which no rule can claim by FMA) that no layer claims yet; `exclude_mesh` excludes only a source mesh that no part and no layer holds; `move_mesh` moves only a mesh a part of this
 * layer holds, and not one an exclude or add_mesh row also names. Each names its mesh once, and an existing part.
 * `claims` holds the curated layers' and the layers generated so far.
 */
function checkMeshOverrides(
  layer: GeneratedLayerId,
  overrides: Override[],
  proposed: Proposal,
  meshes: Map<string, MeshInfo>,
  claims: Record<LayerId, string[]>,
): void {
  const seen = new Set<string>();
  for (const o of overrides) {
    if (o.field !== 'add_mesh' && o.field !== 'move_mesh' && o.field !== 'exclude_mesh') continue;
    const fail = (why: string) => {
      throw new Error(`${layer}: ${o.field} ${o.target}${why}`);
    };
    const holder = proposed.parts.find((p) => p.maleMeshIds.includes(o.target));
    if (o.field === 'exclude_mesh') {
      if (!meshes.has(o.target)) fail(': not a source mesh, or a dropped duplicate');
      if (holder) fail(`: part ${holder.id} holds the mesh; use an exclude row`);
      const claimedBy = ALL_LAYERS.find((l) => claims[l].includes(o.target));
      if (claimedBy) fail(`: the mesh is already claimed by ${claimedBy}`);
      if (seen.has(`exclude_mesh ${o.target}`)) fail(' is listed twice');
      seen.add(`exclude_mesh ${o.target}`);
      continue;
    }
    if (o.field === 'add_mesh') {
      const mesh = meshes.get(o.target);
      if (!mesh) fail(': not a source mesh, or a dropped duplicate');
      if (mesh!.conceptId !== '') fail(`: the mesh has concept ${mesh!.conceptId} (${mesh!.name}); add_mesh is for meshes without one`);
    } else {
      const other = overrides.find((x) => x.target === o.target && (x.field === 'exclude' || x.field === 'add_mesh'));
      if (other) fail(`: the mesh also has an ${other.field} row`);
    }
    const key = `${o.field} ${o.target}`;
    if (seen.has(key)) fail(' is listed twice');
    seen.add(key);
    if (o.field === 'add_mesh') {
      if (holder) fail(`: the mesh is already claimed by ${layer} part ${holder.id}`);
      const claimedBy = ALL_LAYERS.find((l) => claims[l].includes(o.target));
      if (claimedBy) fail(`: the mesh is already claimed by ${claimedBy}`);
    } else if (!holder) {
      fail(`: no ${layer} part holds the mesh`);
    }
    if (!proposed.parts.some((p) => p.id === o.value)) fail(`: part ${o.value} is not in the ${layer} proposal`);
  }
}

const unusedMessage = (layer: GeneratedLayerId, o: Override) =>
  `curation/${layerCsvFile(layer, 'overrides')}: the ${o.field} override on ${o.target} matches nothing in the ${layer} proposal: remove or fix it`;
const redundantMessage = (layer: GeneratedLayerId, o: Override) =>
  `curation/${layerCsvFile(layer, 'overrides')}: the ${o.field} override on ${o.target} sets what the ${layer} rules give ` +
  `already (${o.value}): remove it`;
/** Every stale or redundant override of a layer, as messages. */
const overrideMessages = (layer: GeneratedLayerId, g: GeneratedLayer) => [
  ...g.unused.map((o) => unusedMessage(layer, o)),
  ...g.redundant.map((o) => redundantMessage(layer, o)),
];

/** One message per part the rules and overrides left without a region, or outside the layer's groups. */
export function unplacedParts(layer: GeneratedLayerId, p: Proposal): string[] {
  const groups = new Set(p.groups.map((g) => g.id));
  const fix = `set one in curation/${layerCsvFile(layer, 'overrides')}`;
  return p.parts.flatMap((x) => {
    const part = `${layer}: part ${x.id} (${x.name})`;
    const problems: string[] = [];
    if (x.region === '') problems.push(`${part} has no region: ${fix}`);
    if (x.groupId === '') problems.push(`${part} has no group: ${fix}`);
    else if (!groups.has(x.groupId)) problems.push(`${part} is in ${x.groupId}, which is not a ${layer} group`);
    return problems;
  });
}

/**
 * What fails the build: a stale or redundant override, a committed list that differs from the generated one, a part
 * with no region or group, a mesh claimed twice or both claimed and excluded, a curation file of a layer with no
 * rules, and (only under the 'fail' gate) a mesh that is neither assigned nor excluded.
 */
export function generationErrors(g: Generation, curationDir: string, gate: 'report' | 'fail' = ASSIGNMENT_GATE): string[] {
  const errors: string[] = [];
  for (const layer of GENERATED_LAYERS) {
    const generated = g.layers[layer];
    if (!generated) continue;
    errors.push(
      ...overrideMessages(layer, generated),
      ...checkFresh(layer, generated.csvs, curationDir),
      ...unplacedParts(layer, generated.proposal),
    );
  }
  errors.push(...checkLeftoverFiles(curationDir, Object.keys(g.layers) as GeneratedLayerId[]));
  for (const c of g.assignment.conflicts) errors.push(`mesh ${c.meshId} is claimed by ${c.claimedBy} and excluded by ${c.excludedBy}`);
  for (const d of g.assignment.doubleAssigned) errors.push(`mesh ${d.meshId} is claimed by ${d.layers.join(' and ')}`);
  const n = g.assignment.unassigned.length;
  if (gate === 'fail' && n > 0) {
    const first = g.assignment.unassigned.slice(0, 50).join(' ');
    errors.push(`${n} ${n === 1 ? 'mesh is' : 'meshes are'} neither assigned to a layer nor excluded: ${first}${n > 50 ? ' ...' : ''}`);
  }
  return errors;
}

export interface Sources {
  objDir: string;
  meshHeaders: Map<string, ObjHeader>;
  fma: FmaIndex;
  /** The hand-curated skeleton: its male_mesh_ids are its claims. */
  skeleton: Curation;
  /** Where curation/<layer>-overrides.csv are read from. */
  curationDir: string;
  /**
   * The skeleton's meshes, for the landmarks the rules' context gives. Default: the skeleton parts `skinLandmarks`
   * reads, read here.
   */
  splitContext?: SplitContext;
  /** Test hook: replaces LAYER_RULES. */
  rulesOverride?: Partial<Record<GeneratedLayerId, LayerRules>>;
}

/** The skeleton parts `skinLandmarks` reads, as a `SplitContext`. */
async function landmarkContext(s: Sources): Promise<SplitContext> {
  const wanted = s.skeleton.parts.filter((p) => SKIN_LANDMARK_PARTS.includes(p.id) && p.maleMeshIds.length > 0);
  const parts: LayerPart[] = [];
  for (const p of wanted) parts.push({ id: p.id, meshes: await readPartMeshes(s.objDir, p.maleMeshIds) });
  return splitContext(s.skeleton, parts);
}

/**
 * `generate` over the real sources, with LAYER_RULES and the committed overrides. Hashes every OBJ and finds its
 * centroid and lowest vertex (cached). The rules' `landmarks` are worked out on first use, so a rule that never reads them costs nothing.
 */
export async function generateFromSources(s: Sources): Promise<Generation> {
  const meshes = [...s.meshHeaders.values()]
    .map(({ fileId, conceptId, name }) => ({ fileId, conceptId, name }))
    .sort((a, b) => compareIds(a.fileId, b.fileId));
  const { duplicates, centroids, lowest } = await scanMeshes(s.objDir, meshes.map((m) => m.fileId));
  const rules = s.rulesOverride ?? LAYER_RULES;
  const overrides: GenerateInput['overrides'] = {};
  for (const layer of GENERATED_LAYERS) if (rules[layer]) overrides[layer] = loadOverrides(layer, s.curationDir);
  const split = s.splitContext ?? (await landmarkContext(s));
  let landmarks: SkinLandmarks | undefined;
  const ctx: RuleContext = {
    centroid(meshId) {
      const c = centroids.get(meshId);
      if (!c) throw new Error(`centroid: ${meshId} is not a source mesh`);
      return c;
    },
    lowest(meshId) {
      const l = lowest.get(meshId);
      if (!l) throw new Error(`lowest: ${meshId} is not a source mesh`);
      return l;
    },
    get landmarks() {
      landmarks ??= skinLandmarks(split);
      return landmarks;
    },
  };
  return generate({ meshes, fma: s.fma, duplicates, curated: { skeleton: s.skeleton.parts.flatMap((p) => p.maleMeshIds) }, rules, overrides, ctx });
}

/** The `assignment` section of the build report. */
export interface AssignmentSummary {
  gate: 'report' | 'fail';
  /** Every BodyParts3D mesh. */
  meshes: number;
  assigned: number;
  excluded: number;
  unassigned: number;
  /** The first 50 unassigned mesh ids, sorted. */
  firstUnassigned: string[];
  /** Always empty in a written report: the build fails otherwise. */
  doubleAssigned: Assignment['doubleAssigned'];
  /** Meshes claimed per layer. */
  claimed: Record<LayerId, number>;
  /** Dropped copies of byte-identical meshes. Other exclusions are in curation/<layer>-excluded.csv. */
  duplicates: Exclusion[];
}

export function assignmentSummary(g: Generation, gate: 'report' | 'fail' = ASSIGNMENT_GATE): AssignmentSummary {
  const a = g.assignment;
  return {
    gate,
    meshes: g.meshes,
    assigned: a.assigned,
    excluded: a.excluded,
    unassigned: a.unassigned.length,
    firstUnassigned: a.unassigned.slice(0, 50),
    doubleAssigned: a.doubleAssigned,
    claimed: Object.fromEntries(ALL_LAYERS.map((l) => [l, g.claims[l].length])) as Record<LayerId, number>,
    duplicates: g.duplicates,
  };
}

// ---------------------------------------------------------------- CLI

const USAGE = `usage: pnpm pipeline:generate <${GENERATED_LAYERS.join('|')}>`;

/**
 * `pnpm pipeline:generate <layer>`: writes curation/<layer>-parts.csv, -groups.csv and -excluded.csv. `rules` is a test
 * hook (default LAYER_RULES).
 */
export async function runGenerate(argv: string[], rules: Partial<Record<GeneratedLayerId, LayerRules>> = LAYER_RULES): Promise<void> {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  if (args.length !== 1) throw new Error(USAGE);
  const arg = args[0]!;
  if (arg === 'skeleton') throw new Error('the skeleton is curated by hand (curation/skeleton-*.csv): there is nothing to generate');
  if (!(GENERATED_LAYERS as string[]).includes(arg)) throw new Error(USAGE);
  const layer = arg as GeneratedLayerId;
  if (!rules[layer]) throw new Error(`no rules for ${layer} yet`);

  const objDir = await bp3dObjDir();
  const [meshHeaders, fma] = await Promise.all([readMeshHeaders(objDir), loadFmaIndex()]);
  const skeleton = loadCuration(CURATION_DIR);
  const g = await generateFromSources({ objDir, meshHeaders, fma, skeleton, curationDir: CURATION_DIR, rulesOverride: rules });
  const generated = g.layers[layer]!;
  const stale = overrideMessages(layer, generated);
  if (stale.length > 0) throw new Error(stale.join('\n'));
  writeLayerCsvs(layer, generated.csvs, CURATION_DIR);

  const { proposal } = generated;
  const ids = new Set(proposal.parts.flatMap((p) => p.maleMeshIds));
  const registered = [...ids].filter(isRegisteredMesh).length;
  console.log(
    `${layer}: ${proposal.parts.length} parts, ${proposal.groups.length} groups, ${ids.size - registered} meshes` +
      `${registered > 0 ? ` and ${registered} registered meshes (HuBMAP's or drawn)` : ''}, ${proposal.excluded.length} excluded, ${generated.used} overrides used`,
  );
  for (const kind of ['parts', 'groups', 'excluded'] as const) console.log(`wrote curation/${layerCsvFile(layer, kind)}`);
  const a = g.assignment;
  console.log(`assignment: ${a.assigned} assigned, ${a.excluded} excluded, ${a.unassigned.length} unassigned (of ${g.meshes})`);
  for (const d of a.doubleAssigned) console.warn(`warning: mesh ${d.meshId} is claimed by ${d.layers.join(' and ')} (the build fails on this)`);
  for (const m of unplacedParts(layer, proposal)) console.warn(`warning: ${m} (the build fails on this)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runGenerate(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
