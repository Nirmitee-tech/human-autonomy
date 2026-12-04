// The muscle layer's rules (spec §9.1, §9.2): skeletal muscles, their heads and parts, tendons and aponeuroses,
// the muscle sets FMA files under Musculature itself (ruling R17) and the muscle segments it files apart from Muscle
// organ (the adductor minimus, ruling R19); one part per FMA concept, grouped by FMA's is-a classes under
// Musculature. What the rules cannot place (a part with no region, or no group) is fixed in
// curation/muscles-overrides.csv; the build fails until it is.
import { sideFromName, type GroupRow } from '../curation.js';
import type { FmaIndex } from '../fma.js';
import type { LayerPartRow, LayerRules } from '../layer-rules.js';

const MUSCLE_ORGAN = 'FMA5022';
const TENDON = 'FMA9721';
const APONEUROSIS = 'FMA9722';
const ZONE_OF_MUSCLE_ORGAN = 'FMA10474';
/** Segment of skeletal muscle: the adductor minimus is a segment of the adductor magnus, not a Muscle organ. */
const SEGMENT_OF_SKELETAL_MUSCLE = 'FMA312068';
/** The layer's root group; muscle sets ("Set of lumbricals of right hand") are filed below it. */
const MUSCULATURE = 'FMA32558';

/** A mesh whose concept is any of these (or below one) is claimed. */
const CLAIMING_CLASSES = [MUSCLE_ORGAN, TENDON, APONEUROSIS, ZONE_OF_MUSCLE_ORGAN, MUSCULATURE, SEGMENT_OF_SKELETAL_MUSCLE];

/** The body region a muscle class stands for; a muscle's region is the first of these in its is-a chain. */
const REGION_OF_CLASS: Record<string, string> = {
  FMA9616: 'Head', // Muscle of head
  FMA9617: 'Neck', // Muscle of neck
  FMA9619: 'Thorax', // Muscle of thorax
  FMA9620: 'Abdomen', // Muscle of abdomen
  FMA85216: 'Back', // Muscle of back
  FMA19086: 'Pelvis', // Muscle of pelvis
  FMA9621: 'Upper limb', // Muscle of upper limb
  FMA9622: 'Lower limb', // Muscle of lower limb
};

/** "<part> of right|left <muscle>": the side and the muscle. */
const PART_OF_SIDED = /^.+? of (right|left) (.+)$/i;

export const musclesRules: LayerRules = {
  layer: 'muscles',

  propose(meshes, fma) {
    const ancestors = isAChains(fma);
    const wholeMuscle = wholeMuscleByName(fma, ancestors);
    const isUnder = (id: string, classes: string[]) => ancestors(id).some((a) => classes.includes(a));

    // Claims: one part per FMA concept, holding every claimed mesh of it.
    const parts = new Map<string, LayerPartRow>();
    for (const m of meshes) {
      const claimed = isUnder(m.conceptId, CLAIMING_CLASSES) || wholeMuscle(m.name) !== undefined || /tendon/i.test(m.name);
      if (!claimed) continue;
      const part = parts.get(m.conceptId);
      if (part) {
        part.maleMeshIds.push(m.fileId);
        continue;
      }
      const name = fma[m.conceptId]?.label ?? m.name;
      parts.set(m.conceptId, {
        id: m.conceptId, name, side: sideFromName(name), sensitive: false, maleMeshIds: [m.fileId],
        kind: isUnder(m.conceptId, [TENDON, APONEUROSIS]) || /tendon|aponeurosis/i.test(name) ? 'tendon' : 'muscle',
        region: '', groupId: '',
      });
    }

    // Groups: a whole muscle's is-a classes strictly between Muscle organ and it, root first, under Musculature; a
    // muscle set's classes strictly between Musculature and it.
    const groups = new Map<string, GroupRow>();
    const group = (id: string, parentId: string | null) => {
      const label = fma[id]?.label;
      if (!label) throw new Error(`muscle rules: group ${id} is not in the FMA index`);
      if (!groups.has(id)) groups.set(id, { id, name: label, parentId });
    };
    group(MUSCULATURE, null);
    /** Builds the group chain between `top` and a whole muscle or set; returns the group it sits in. */
    const classGroups = (muscleId: string, top = MUSCLE_ORGAN): string => {
      const above = ancestors(muscleId);
      let parent = MUSCULATURE;
      for (const id of above.slice(0, above.indexOf(top)).reverse()) {
        group(id, parent);
        parent = id;
      }
      return parent;
    };
    const regionOf = (id: string): string => REGION_OF_CLASS[ancestors(id).find((a) => a in REGION_OF_CLASS) ?? ''] ?? '';

    // A whole muscle or a muscle set sits in the nearest of its classes. A zone, head or tendon named after its muscle
    // sits in a group of that muscle, under the muscle's classes. Anything else keeps no group (and no region) until
    // an override.
    for (const part of parts.values()) {
      const whole = wholeMuscle(part.name);
      if (ancestors(part.id).includes(MUSCLE_ORGAN)) {
        part.groupId = classGroups(part.id);
      } else if (ancestors(part.id).includes(MUSCULATURE)) {
        part.groupId = classGroups(part.id, MUSCULATURE);
      } else if (whole) {
        group(whole, classGroups(whole));
        part.groupId = whole;
      }
      part.region = regionOf(part.id) || (whole ? regionOf(whole) : '');
    }

    collapseSingleChildGroups(groups, [...parts.values()]);
    // The catalog needs each id once, part or group. A muscle that is a part and also names one other part (the
    // right levator palpebrae superioris and its tendon) is a one-child group, gone in the collapse.
    for (const g of groups.values()) {
      if (parts.has(g.id)) throw new Error(`muscle rules: ${g.id} (${g.name}) is both a part and a group`);
    }
    return { parts: [...parts.values()], groups: [...groups.values()], excluded: [] };
  },
};

/**
 * Each concept's is-a ancestors, nearest first (memoised). FMA's is-a has one parent per class (none of the
 * index's 104,720 entries has two), so the chain is a line.
 */
function isAChains(fma: FmaIndex): (id: string) => string[] {
  const memo = new Map<string, string[]>();
  const chain = (id: string): string[] => {
    let hit = memo.get(id);
    if (!hit) {
      const parent = fma[id]?.isA[0];
      hit = parent ? [parent, ...chain(parent)] : [];
      memo.set(id, hit);
    }
    return hit;
  };
  return chain;
}

/** The whole muscle a "<part> of right|left <muscle>" name names, when "Right|Left <muscle>" is a Muscle organ label. */
function wholeMuscleByName(fma: FmaIndex, ancestors: (id: string) => string[]): (name: string) => string | undefined {
  const sidedLabels = new Map<string, string>();
  for (const [id, c] of Object.entries(fma)) if (/^(Right|Left) /.test(c.label)) sidedLabels.set(c.label, id);
  return (name) => {
    const m = PART_OF_SIDED.exec(name);
    if (!m) return undefined;
    const side = m[1]!.toLowerCase() === 'right' ? 'Right' : 'Left';
    const id = sidedLabels.get(`${side} ${m[2]}`);
    return id && ancestors(id).includes(MUSCLE_ORGAN) ? id : undefined;
  };
}

/**
 * Removes every group but the root that has exactly one child (group or part), moving the child up to the
 * group's parent. The result does not depend on the order: a removal leaves every other group's child count as it was.
 */
function collapseSingleChildGroups(groups: Map<string, GroupRow>, parts: LayerPartRow[]): void {
  for (;;) {
    const children = new Map<string, number>();
    const count = (id: string | null) => {
      if (id) children.set(id, (children.get(id) ?? 0) + 1);
    };
    for (const g of groups.values()) count(g.parentId);
    for (const p of parts) count(p.groupId);
    const single = [...groups.values()].find((g) => g.parentId !== null && children.get(g.id) === 1);
    if (!single) return;
    for (const g of groups.values()) if (g.parentId === single.id) g.parentId = single.parentId;
    for (const p of parts) if (p.groupId === single.id) p.groupId = single.parentId!;
    groups.delete(single.id);
  }
}
