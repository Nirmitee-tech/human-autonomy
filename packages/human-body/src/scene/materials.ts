import { Color, MeshStandardMaterial, type Mesh } from 'three';
import type { BodyPart } from '../core/types';
import type { PartVisual } from '../core/visuals';

export const BASE_COLORS: Record<BodyPart['kind'], string> = {
  bone: '#e8dcc4',
  cartilage: '#b9d3e6',
  disc: '#9fc5e8',
  tooth: '#f5f1e6',
};
export const SELECTED_TINT = '#3b82f6';
export const HIGHLIGHT_TINT = '#f59e0b';
const TINT_AMOUNT = 0.5;
const TRANSLUCENT_OPACITY = 0.15;
const DEFAULT_VISUAL: PartVisual = { visible: true, emphasis: 'none', color: null, translucent: false };

/** One mesh of a loaded model with its own material and the visual last applied to it. */
export interface ModelPart {
  id: string;
  kind: BodyPart['kind'];
  mesh: Mesh;
  material: MeshStandardMaterial;
  applied: PartVisual | null;
}

export function createModelPart(id: string, kind: BodyPart['kind'], mesh: Mesh): ModelPart {
  const material = new MeshStandardMaterial({ roughness: 0.6, metalness: 0 });
  mesh.material = material;
  return { id, kind, mesh, material, applied: null };
}

const same = (a: PartVisual, b: PartVisual) =>
  a.visible === b.visible && a.emphasis === b.emphasis && a.color === b.color && a.translucent === b.translucent;

const tint = new Color();

function apply(part: ModelPart, v: PartVisual) {
  const { mesh, material } = part;
  mesh.visible = v.visible;
  material.color.set(BASE_COLORS[part.kind] ?? BASE_COLORS.bone);
  if (v.color !== null) material.color.set(v.color); // an unknown colour string keeps the base (three warns)
  if (v.emphasis !== 'none') material.color.lerp(tint.set(v.emphasis === 'selected' ? SELECTED_TINT : HIGHLIGHT_TINT), TINT_AMOUNT);
  if (material.transparent !== v.translucent) {
    material.transparent = v.translucent;
    material.needsUpdate = true; // switches shader program
  }
  material.opacity = v.translucent ? TRANSLUCENT_OPACITY : 1;
  material.depthWrite = !v.translucent;
  part.applied = v;
}

/** Applies `visuals` to the parts whose visual changed; returns their IDs. Missing parts show as default. */
export function updateVisuals(parts: Iterable<ModelPart>, visuals: Map<string, PartVisual>): string[] {
  const changed: string[] = [];
  for (const part of parts) {
    const v = visuals.get(part.id) ?? DEFAULT_VISUAL;
    if (part.applied && same(part.applied, v)) continue;
    apply(part, v);
    changed.push(part.id);
  }
  return changed;
}
