// What the rules that turn BodyParts3D meshes and FMA into proposed part lists for the generated layers share
// (spec §9.3), and the mesh assignment check across every layer (spec §9.1). The rules live in rules/<layer>.ts and
// the registry in rules/index.ts: this module imports no rules module, so any of them may import from it.
import type { BodyPart } from '../../../packages/human-body/src/core/types.js';
import type { GroupRow } from './curation.js';
import type { FmaIndex } from './fma.js';
import type { Vec3 } from './glb.js';
import type { LayerId } from './layer-glb.js';
import type { ObjMesh } from './obj.js';
import type { SkinLandmarks } from './skin/landmarks.js';

/** The skeleton is curated by hand; every other layer is generated from rules plus an overrides file. */
export type GeneratedLayerId = Exclude<LayerId, 'skeleton'>;
export const GENERATED_LAYERS: readonly GeneratedLayerId[] = ['skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'];
export const ALL_LAYERS: readonly LayerId[] = ['skeleton', ...GENERATED_LAYERS];

/**
 * The prefixes of the mesh ids that are not BodyParts3D's: `hubmap:<node name>`, a node of one of HuBMAP's reference
 * organs (the lungs, spec §9.4, the spinal cord and the tonsils), and `drawn:<name>`, a nerve or lymph vessel drawn for
 * this package. Such a "registered" mesh is made to fit our body by the build; it is not a source mesh, so it is in no
 * layer's claims and not in the mesh assignment.
 */
export const HUBMAP_MESH_PREFIX = 'hubmap:';
export const DRAWN_MESH_PREFIX = 'drawn:';
export const isRegisteredMesh = (meshId: string): boolean => meshId.startsWith(HUBMAP_MESH_PREFIX) || meshId.startsWith(DRAWN_MESH_PREFIX);

export interface MeshInfo {
  fileId: string;
  conceptId: string;
  name: string;
}

export interface LayerPartRow {
  id: string;
  name: string;
  kind: BodyPart['kind'];
  side: 'left' | 'right' | 'midline';
  region: string;
  groupId: string;
  maleMeshIds: string[];
  sensitive: boolean;
  /**
   * Set only by a `description` override: the part ships without the description its text sources give it (text is
   * dropped by hand, never written). Not in the committed lists, which hold no text.
   */
  dropDescription?: true;
  /** Set only by a `synonyms` override: likewise, without the synonyms. */
  dropSynonyms?: true;
}

export interface Exclusion {
  meshId: string;
  reason: string;
}

/** An exclusion as the generator collects it: `layer` is the layer whose rules or overrides excluded the mesh. */
export type LayeredExclusion = Exclusion & { layer?: LayerId };

export interface Proposal {
  parts: LayerPartRow[];
  groups: GroupRow[];
  excluded: Exclusion[];
}

export { NEUTRAL_SUFFIX } from './neutral-suffix.js';

/** What a split may look at besides the mesh it cuts. */
export interface SplitContext {
  /**
   * A modelled skeleton part's source meshes, merged, in glTF space (metres, Y-up), before the placement offset. The
   * mesh is cached and shared by every caller: treat it as read-only.
   */
  skeletonMesh(partId: string): ObjMesh;
}

/** The body regions a generated part can lie in; `Back` stays a muscle-class region, `regionAt` never returns it. */
export type BodyRegion = 'Head' | 'Neck' | 'Thorax' | 'Abdomen' | 'Pelvis' | 'Back' | 'Upper limb' | 'Lower limb';

/**
 * What a rule may look at when it proposes parts, besides the meshes and FMA: where meshes sit and how low they reach,
 * and the skeleton's landmarks.
 */
export interface RuleContext {
  /** The mean vertex position of a source mesh in glTF space (metres, Y-up), before the placement offset. */
  centroid(meshId: string): Vec3;
  /** The lowest vertex of a source mesh (least y) in the same space; the first in file order on a tie. */
  lowest(meshId: string): Vec3;
  /** Landmarks from the skeleton, as the skin split uses them. */
  landmarks: SkinLandmarks;
}

/** Claims the meshes that belong to its layer (by FMA ancestry); meshes it does not mention are left for other layers. */
export interface LayerRules {
  layer: GeneratedLayerId;
  /**
   * `meshes` is every source mesh except dropped duplicates, the skeleton's included: a rule that claims a
   * skeleton mesh shows up as a double assignment.
   */
  propose(meshes: MeshInfo[], fma: FmaIndex, ctx: RuleContext): Proposal;
  /**
   * Cuts one source mesh into pieces keyed by part id (or `<partId>~neutral`); only for meshes several parts share.
   * The build calls it once per shared mesh (in glTF space, before the offset) and gives each sharing part its piece.
   */
  split?(meshId: string, mesh: ObjMesh, ctx: SplitContext): Map<string, ObjMesh>;
  /** Group id → default colour (`#rrggbb`) for the parts under it. */
  palette?: Readonly<Record<string, string>>;
  /**
   * Parts whose meshes are registered ones (`isRegisteredMesh`), not BodyParts3D's: the generator adds them to `propose`'s parts, before the overrides. Their groups must be among the proposal's.
   */
  registered?(fma: FmaIndex): LayerPartRow[];
  /** Whether her body has no like for a part of his: the female layer (female-layers.ts) then leaves it out. */
  notHers?(part: LayerPartRow): boolean;
  /** Well-known parts the layer cannot ship because the source has no mesh for them; listed in the report (spec §4). */
  missing?: readonly MissingPart[];
}

/** A part the source has no mesh for. */
export interface MissingPart {
  id: string;
  name: string;
  reason: string;
}

/** What happens to meshes that no layer claims or excludes: the build fails (every layer exists, Plan C Task 9). */
export const ASSIGNMENT_GATE: 'report' | 'fail' = 'fail';

/** Orders IDs like FJ999 < FJ1300 and FMA3734 < FMA14735 (prefix, then number); anything else as plain text. */
export function compareIds(a: string, b: string): number {
  const ma = /^([A-Za-z]*)(\d+)$/.exec(a);
  const mb = /^([A-Za-z]*)(\d+)$/.exec(b);
  if (ma && mb && ma[1] === mb[1]) return Number(ma[2]) - Number(mb[2]) || (a < b ? -1 : a > b ? 1 : 0);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `part <id> lists mesh <mesh> twice` for the first part that repeats a mesh id, else undefined. */
export function repeatedMesh(parts: { id: string; maleMeshIds: string[] }[]): string | undefined {
  for (const p of parts) {
    const seen = new Set<string>();
    for (const id of p.maleMeshIds) {
      if (seen.has(id)) return `part ${p.id} lists mesh ${id} twice`;
      seen.add(id);
    }
  }
  return undefined;
}

/**
 * Ruling R5: the committed lists, the GLB part table and the catalog share one order, so a rules change that only
 * reorders its proposal changes no output. Parts, each part's meshes, groups and exclusions are sorted by id.
 */
export function sortProposal(p: Proposal): Proposal {
  return {
    parts: p.parts.map((x) => ({ ...x, maleMeshIds: [...x.maleMeshIds].sort(compareIds) })).sort((a, b) => compareIds(a.id, b.id)),
    groups: [...p.groups].sort((a, b) => compareIds(a.id, b.id)),
    excluded: [...p.excluded].sort((a, b) => compareIds(a.meshId, b.meshId)),
  };
}

export interface Assignment {
  /** Meshes claimed by at least one layer. */
  assigned: number;
  /** Meshes excluded with a reason and claimed by no layer. */
  excluded: number;
  /** Neither claimed nor excluded, sorted by id. */
  unassigned: string[];
  /** Meshes claimed more than once (by two layers, or twice by one); the build always fails on these. */
  doubleAssigned: { meshId: string; layers: LayerId[] }[];
  /** Meshes claimed by one layer and excluded by another (or the same); the build always fails on these. */
  conflicts: { meshId: string; claimedBy: LayerId; excludedBy: LayerId }[];
}

/** Sorts every mesh in `allMeshIds` into assigned, excluded or unassigned; a claim wins over an exclusion (and the pair is a conflict). */
export function assignmentReport(allMeshIds: string[], claims: Record<LayerId, string[]>, excluded: LayeredExclusion[]): Assignment {
  const claimedBy = new Map<string, LayerId[]>();
  for (const layer of ALL_LAYERS) {
    for (const id of claims[layer]) claimedBy.set(id, [...(claimedBy.get(id) ?? []), layer]);
  }
  const excludedIds = new Set(excluded.map((e) => e.meshId));
  let assigned = 0;
  let excludedCount = 0;
  const unassigned: string[] = [];
  for (const id of allMeshIds) {
    if (claimedBy.has(id)) assigned++;
    else if (excludedIds.has(id)) excludedCount++;
    else unassigned.push(id);
  }
  const doubleAssigned = [...claimedBy]
    .filter(([, layers]) => layers.length > 1)
    .map(([meshId, layers]) => ({ meshId, layers }))
    .sort((a, b) => compareIds(a.meshId, b.meshId));
  const conflicts = excluded
    .flatMap((e) => (e.layer ? (claimedBy.get(e.meshId) ?? []).map((claimedByLayer) => ({ meshId: e.meshId, claimedBy: claimedByLayer, excludedBy: e.layer! })) : []))
    .sort((a, b) => compareIds(a.meshId, b.meshId));
  return { assigned, excluded: excludedCount, unassigned: unassigned.sort(compareIds), doubleAssigned, conflicts };
}
