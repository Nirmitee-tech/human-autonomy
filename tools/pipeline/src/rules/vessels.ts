// The artery and vein layers' rules (spec §9.1, §9.2, §9.5a): one part per FMA concept, claimed by FMA's vessel
// classes or, for meshes no class claims, by name; grouped by FMA's branch classes under the systemic, pulmonary (and
// for veins, portal) trees, at most four levels below the layer root; placed in a body region by where they sit (the
// pulmonary trees in the thorax). What they cannot place is fixed in curation/<layer>-overrides.csv.
import { partCentroid, PELVIS_BELOW_SYMPHYSIS_M, regionAt } from '../body-region.js';
import { sideFromName, type GroupRow } from '../curation.js';
import type { FmaIndex } from '../fma.js';
import type { Vec3 } from '../glb.js';
import type { BodyRegion, LayerPartRow, LayerRules, MeshInfo, RuleContext } from '../layer-rules.js';
import { collapseSingleChildGroups, isAChains, sidedWholeByName } from './shared.js';

/** A mesh whose concept is any of these, or below one (is-a), is an artery. */
const ARTERY_CLASSES = [
  'FMA50720', // Artery
  'FMA86187', // Arborial segment of arterial tree organ
  'FMA30313', // Arterial trunk
  'FMA86256', // Segment of arterial trunk
  'FMA63812', // Set of arteries
  'FMA3728', // Arterial anastomosis
];
/** A mesh whose concept is any of these, or below one, is a vein (unless an artery class claims it). */
const VEIN_CLASSES = [
  'FMA50723', // Venous tree
  'FMA86188', // Arborial segment of venous tree organ
  'FMA30314', // Venous trunk
  'FMA279937', // Set of veins
  'FMA3729', // Venous anastomosis
  'FMA14284', // Venous tree organ
];

/** For meshes no class claims: an artery or a vein by its label. */
const ARTERY_NAME = /arter(?:y|ies)$/i;
const VEIN_NAME = /(?:veins?|vena cava)$|venous (?:arch|network)/i;

/**
 * Classes a group chain stops at besides the claim classes and their ancestors: the systemic classes most branches
 * hang from, and filler classes in the "Segment of … tree" style that name no branch.
 */
export const GENERIC_CLASSES: Readonly<Record<string, string>> = {
  FMA66464: 'Systemic artery',
  FMA66644: 'Systemic vein',
  FMA49918: 'Systemic arterial trunk',
  FMA62512: 'Trunk of systemic vein',
  FMA63814: 'Set of systemic veins',
  FMA86254: 'Segment of systemic arterial tree',
  FMA3711: 'Regional segment of arterial tree',
  FMA78049: 'Subdivision of inferior systemic venous tree',
  FMA78048: 'Subdivision of superior systemic venous tree',
};

/** Branch classes kept below a subtree root (spec §9.2: at most four levels below the layer root). */
const KEPT_CLASSES = 3;

/**
 * Hidden unless showGenitals (spec §9.5a, ruling C13): a vessel whose label names the penis, a testis, the scrotum,
 * the spermatic cord or the pampiniform plexus.
 */
const GENITAL_LABEL = /penis|penile|testis|testicular|scrotum|scrotal|spermatic|pampiniform/i;
/**
 * Also hidden: a vessel that dangles in front of the groin (ruling C13), whose lowest point lies more than this far
 * below the pubic symphysis, ...
 */
const GROIN_DROP_M = 0.02;
/** ... within this distance of the midline, ... */
const GROIN_HALF_WIDTH_M = 0.06;
// ... no lower than the pelvis reaches (PELVIS_BELOW_SYMPHYSIS_M, as regionAt's pelvis rule; the knees lie 0.4 m below
// and as near the midline) and in front of the symphysis (the inferior gluteal veins lie 0.02 m below it, behind).

/**
 * Meshes BodyParts3D files under the wrong concept, re-filed under their own (as ruling C11 did for the stria
 * terminalis; not an overrides row, because move_mesh only moves a mesh to a part the rules already propose). FJ2041
 * and FJ2044 carry the pulmonary Right anterior segmental artery (FMA8620), but they lie in the right renal hilum
 * (x -97 to -58 mm, z 1015 to 1050 mm), between the right kidney's superior segmental branch FJ2042 (z 1030 to 1073)
 * and its inferior one FJ2043 (z 1000 to 1034); the right lung, where that concept belongs, holds no mesh of it. The
 * higher one (FJ2041, z 1029 to 1050) is the anterior superior segmental branch, the lower (FJ2044, z 1015 to 1034) the
 * anterior inferior one.
 */
const MESH_CONCEPT: Readonly<Record<string, string>> = {
  FJ2041: 'FMA86342', // Anterior superior segmental branch of right renal artery
  FJ2044: 'FMA86344', // Anterior inferior segmental branch of right renal artery
};

interface Subtree {
  root: string;
  /** A part whose concept or is-a ancestry holds any of these goes under `root`. */
  classes: readonly string[];
  /** The body region of every part under `root`; without it a part takes the region where it sits. */
  region?: BodyRegion;
}

interface VesselLayer {
  layer: 'arteries' | 'veins';
  kind: 'artery' | 'vein';
  root: string;
  /** Checked in order; a part matching none goes under `otherwise`. */
  subtrees: readonly Subtree[];
  otherwise: string;
  /** Hers alone (tools/female's own.py), in the pelvis; he has no mesh for them. */
  hers: readonly string[];
}

const ARTERIES: VesselLayer = {
  layer: 'arteries',
  kind: 'artery',
  root: 'FMA45840', // Arterial tree organ
  // Pulmonary arterial tree: Pulmonary artery, Pulmonary arterial trunk. The lungs reach out beside the arms and down
  // behind the liver, so a lung vessel's centroid may lie nearer an arm segment or below the chest/abdomen level.
  subtrees: [{ root: 'FMA45842', classes: ['FMA66326', 'FMA8615'], region: 'Thorax' }],
  otherwise: 'FMA49894', // Systemic arterial tree
  hers: ['FMA18830', 'FMA18831'], // Right and left uterine artery
};

const VEINS: VesselLayer = {
  layer: 'veins',
  kind: 'vein',
  root: 'FMA14284', // Venous tree organ
  subtrees: [
    // Pulmonary venous tree organ: Pulmonary vein, itself, Trunk of pulmonary vein (in the thorax, as the arteries).
    { root: 'FMA49907', classes: ['FMA66643', 'FMA49907', 'FMA8648'], region: 'Thorax' },
    // Portal vein: itself, Trunk of portal vein, Tributary of pre-hepatic portal vein.
    { root: 'FMA66645', classes: ['FMA66645', 'FMA14329', 'FMA50736'] },
  ],
  otherwise: 'FMA49895', // Systemic venous tree organ
  hers: ['FMA18897', 'FMA18898'], // Right and left uterine vein
};

/** What the vessel rules see of FMA: whose layer a mesh is, and where a concept's group chain stops. */
function vesselIndex(fma: FmaIndex) {
  const ancestors = isAChains(fma);
  const lineage = (id: string) => [id, ...ancestors(id)];
  const sidedArtery = sidedWholeByName(fma, ancestors, ARTERY_CLASSES);
  const generic = new Set([...ARTERY_CLASSES, ...VEIN_CLASSES, ...Object.keys(GENERIC_CLASSES)]);
  for (const c of [...ARTERY_CLASSES, ...VEIN_CLASSES]) for (const a of ancestors(c)) generic.add(a);
  return {
    ancestors,
    lineage,
    generic,
    /**
     * The layer that claims a concept (artery classes first, then vein classes, then the names), and for a part of a
     * sided artery its whole.
     */
    claim(conceptId: string, label: string): { layer: 'arteries' | 'veins'; whole?: string } | undefined {
      const line = lineage(conceptId);
      if (line.some((c) => ARTERY_CLASSES.includes(c))) return { layer: 'arteries' };
      if (line.some((c) => VEIN_CLASSES.includes(c))) return { layer: 'veins' };
      const whole = sidedArtery(label);
      if (whole) return { layer: 'arteries', whole };
      if (ARTERY_NAME.test(label)) return { layer: 'arteries' };
      if (VEIN_NAME.test(label)) return { layer: 'veins' };
      return undefined;
    },
  };
}

/** The lowest vertex of the meshes. */
function lowestOf(meshIds: string[], ctx: RuleContext): Vec3 {
  return meshIds.map((id) => ctx.lowest(id)).reduce((low, p) => (p[1] < low[1] ? p : low));
}

/** Ruling C13: the label names a genital structure, or the vessel dangles in front of the groin. */
function isSensitive(name: string, meshIds: string[], ctx: RuleContext): boolean {
  if (GENITAL_LABEL.test(name)) return true;
  const s = ctx.landmarks.pubicSymphysis;
  const low = lowestOf(meshIds, ctx);
  const below = s[1] - low[1];
  return below > GROIN_DROP_M && below <= PELVIS_BELOW_SYMPHYSIS_M && Math.abs(low[0]) < GROIN_HALF_WIDTH_M && low[2] > s[2];
}

function vesselRules(spec: VesselLayer): LayerRules {
  return {
    layer: spec.layer,

    propose(meshes: MeshInfo[], fma: FmaIndex, ctx: RuleContext) {
      const index = vesselIndex(fma);

      // Claims: one part per FMA concept, holding every claimed mesh of it. A mesh without a concept is left alone; one
      // whose concept FMA lacks is named by its header.
      const parts = new Map<string, LayerPartRow>();
      const wholes = new Map<string, string>();
      for (const m of meshes) {
        // A mesh may be filed under a concept of its own (MESH_CONCEPT): the part is then that concept's.
        const conceptId = MESH_CONCEPT[m.fileId] ?? m.conceptId;
        if (conceptId === '') continue;
        const label = fma[conceptId]?.label ?? m.name;
        const claim = index.claim(conceptId, label);
        if (claim?.layer !== spec.layer) continue;
        const known = parts.get(conceptId);
        if (known) {
          known.maleMeshIds.push(m.fileId);
          continue;
        }
        parts.set(conceptId, {
          id: conceptId, name: label, kind: spec.kind, side: sideFromName(label), sensitive: false, maleMeshIds: [m.fileId], region: '', groupId: '',
        });
        if (claim.whole) wholes.set(conceptId, claim.whole);
      }

      // A small FMA index (a test's) may lack them; the build fails on a part of hers that is not in the catalog.
      for (const id of spec.hers) {
        const name = fma[id]?.label;
        if (name) parts.set(id, { id, name, kind: spec.kind, side: sideFromName(name), sensitive: false, maleMeshIds: [], region: '', groupId: '' });
      }

      const roots = [spec.root, ...spec.subtrees.map((t) => t.root), spec.otherwise];
      const groups = new Map<string, GroupRow>();
      const group = (id: string, parentId: string | null) => {
        const name = fma[id]?.label;
        if (!name) throw new Error(`${spec.layer} rules: group ${id} is not in the FMA index`);
        if (!groups.has(id)) groups.set(id, { id, name, parentId });
      };
      /**
       * The concept's is-a classes, nearest first, up to the first generic class or root. A class that is a part itself
       * (BodyParts3D files FJ1867 under Tributary of middle hepatic vein, whose subclasses are parts too) is left out:
       * the part sits beside its subclasses.
       */
      const chain = (id: string): string[] => {
        const above = index.ancestors(id);
        const stop = above.findIndex((a) => index.generic.has(a) || roots.includes(a));
        return (stop < 0 ? above : above.slice(0, stop)).filter((c) => !parts.has(c));
      };
      /** Adds the first `keep` classes of the chain, root first, under `top`; returns the last one added (or `top`). */
      const chainGroups = (id: string, top: string, keep: number): string => {
        let parent = top;
        for (const c of chain(id).reverse().slice(0, keep)) {
          group(c, parent);
          parent = c;
        }
        return parent;
      };

      group(spec.root, null);
      for (const part of parts.values()) {
        const whole = wholes.get(part.id);
        // A part of a sided artery goes by its whole vessel: subtree, chain and group.
        const placedBy = whole ?? part.id;
        const tree = spec.subtrees.find((t) => index.lineage(placedBy).some((c) => t.classes.includes(c)));
        const subtree = tree?.root ?? spec.otherwise;
        group(subtree, spec.root);
        if (whole) {
          // The whole vessel's group takes the last of the kept levels, so the tree stays four deep.
          group(whole, chainGroups(whole, subtree, KEPT_CLASSES - 1));
          part.groupId = whole;
        } else {
          part.groupId = chainGroups(part.id, subtree, KEPT_CLASSES);
        }
        if (part.maleMeshIds.length === 0) {
          part.region = 'Pelvis';
          continue;
        }
        part.region = tree?.region ?? regionAt(partCentroid(part.maleMeshIds, ctx), ctx.landmarks);
        part.sensitive = isSensitive(part.name, part.maleMeshIds, ctx);
      }

      const rows = [...parts.values()];
      collapseSingleChildGroups(groups, rows, new Set(roots));
      // The catalog needs each id once, part or group.
      for (const g of groups.values()) {
        if (parts.has(g.id)) throw new Error(`${spec.layer} rules: ${g.id} (${g.name}) is both a part and a group`);
      }
      return { parts: rows, groups: [...groups.values()], excluded: [] };
    },

    // His genital vessels, which run into the scrotum and the penis.
    notHers: (part) => part.sensitive,
  };
}

export const arteriesRules: LayerRules = vesselRules(ARTERIES);
export const veinsRules: LayerRules = vesselRules(VEINS);
