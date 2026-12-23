// The ids of the drawn parts, and the rows their layers' rules give them.
import type { FmaIndex } from '../fma.js';
import type { GroupRow } from '../curation.js';
import { DRAWN_MESH_PREFIX, type LayerPartRow } from '../layer-rules.js';
import { rowsOf, type DrawnSpec } from './draw.js';

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** A drawn part's mesh id, from its label. */
export const drawnMeshId = (label: string): string => `${DRAWN_MESH_PREFIX}${slug(label)}`;
/** The id of a part or group FMA has no concept for. */
export const ownId = (name: string): string => `own:${slug(name)}`;

const labels = new WeakMap<FmaIndex, Map<string, string>>();
/** The id of the FMA concept with exactly this label. */
export function fmaId(fma: FmaIndex, label: string): string {
  let ids = labels.get(fma);
  if (!ids) labels.set(fma, (ids = new Map(Object.entries(fma).map(([id, c]) => [c.label, id]))));
  const id = ids.get(label);
  if (!id) throw new Error(`FMA has no concept "${label}"`);
  return id;
}

/** The rows of the drawn parts, for a layer's `registered`. */
export const drawnRows = (specs: readonly DrawnSpec[], fma: FmaIndex): LayerPartRow[] =>
  rowsOf(specs).map(({ spec, label, name, side }) => ({
    id: spec.own ? ownId(label) : fmaId(fma, label),
    name,
    kind: spec.kind,
    side,
    region: spec.region,
    groupId: spec.group,
    maleMeshIds: [drawnMeshId(label)],
    sensitive: false,
  }));

/** Group rows from `id: [name, parent id]`. */
export const groupRows = (groups: Readonly<Record<string, readonly [string, string | null]>>): GroupRow[] =>
  Object.entries(groups).map(([id, [name, parentId]]) => ({ id, name, parentId }));
