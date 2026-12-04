// Helpers the layer rules share: FMA is-a chains, naming a whole structure from one of its parts, and tidying the
// group tree a rule builds.
import type { GroupRow } from '../curation.js';
import type { FmaIndex } from '../fma.js';
import type { LayerPartRow } from '../layer-rules.js';

/** "<part> of right|left <X>": the side and X. */
const PART_OF_SIDED = /^.+? of (right|left) (.+)$/i;

/**
 * Each concept's is-a ancestors, nearest first (memoised). FMA's is-a has one parent per class (none of the
 * index's 104,720 entries has two), so the chain is a line.
 */
export function isAChains(fma: FmaIndex): (id: string) => string[] {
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

/**
 * "<part> of right|left <X>" → the id of "Right|Left <X>", when that concept is under one of `topClasses` (an is-a
 * ancestor of it is one of them).
 */
export function sidedWholeByName(
  fma: FmaIndex,
  ancestors: (id: string) => string[],
  topClasses: readonly string[],
): (name: string) => string | undefined {
  const sidedLabels = new Map<string, string>();
  for (const [id, c] of Object.entries(fma)) if (/^(Right|Left) /.test(c.label)) sidedLabels.set(c.label, id);
  return (name) => {
    const m = PART_OF_SIDED.exec(name);
    if (!m) return undefined;
    const side = m[1]!.toLowerCase() === 'right' ? 'Right' : 'Left';
    const id = sidedLabels.get(`${side} ${m[2]}`);
    return id && ancestors(id).some((a) => topClasses.includes(a)) ? id : undefined;
  };
}

/**
 * Removes every group but the root that has exactly one child (group or part), moving the child up to the
 * group's parent; groups in `keep` stay even with one child. The result does not depend on the order: a removal
 * leaves every other group's child count as it was.
 */
export function collapseSingleChildGroups(groups: Map<string, GroupRow>, parts: LayerPartRow[], keep: ReadonlySet<string> = new Set()): void {
  for (;;) {
    const children = new Map<string, number>();
    const count = (id: string | null) => {
      if (id) children.set(id, (children.get(id) ?? 0) + 1);
    };
    for (const g of groups.values()) count(g.parentId);
    for (const p of parts) count(p.groupId);
    const single = [...groups.values()].find((g) => g.parentId !== null && !keep.has(g.id) && children.get(g.id) === 1);
    if (!single) return;
    for (const g of groups.values()) if (g.parentId === single.id) g.parentId = single.parentId;
    for (const p of parts) if (p.groupId === single.id) p.groupId = single.parentId!;
    groups.delete(single.id);
  }
}
