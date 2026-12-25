// The per-part look of a merged layer mesh, as one 8-bit RGBA texel per part, sRGB colour and linear alpha
// (spec §9.7). The layer materials read it in the shader; changing a prop rewrites texels, not materials.
import { Color, SRGBColorSpace } from 'three';
import type { AgeGroup, BodyPart } from '../core/types';
import type { PartVisual } from '../core/visuals';

/**
 * The part table in a layer GLB's node extras (written by tools/pipeline/src/layer-glb.ts; GLTFLoader puts it
 * in the node object's `userData`: the Mesh of a one-chunk layer, else the Group of its chunk meshes). Redeclared
 * here: the package must not import the pipeline.
 */
export const LAYER_EXTRAS_KEY = 'humanBody';
export interface LayerExtras {
  formatVersion: 1;
  /** The layer's system id, e.g. 'skeleton'. */
  layer: string;
  /** FMA IDs, or neutral variant entries (`<FMA ID>~neutral`); a vertex's `_part` value indexes this list. */
  parts: string[];
  /** Per part, world-space bounds in metres: [minX, minY, minZ, maxX, maxY, maxZ]. */
  boxes: [number, number, number, number, number, number][];
}

/**
 * A table entry `<partId>~neutral` is a neutral variant of part `partId` (spec §9.5a): the smoothed patch drawn over
 * where the hidden sensitive parts would be. It is drawn as its part, and only while `showGenitals` is off; taps on
 * it report the part. Redeclared from tools/pipeline/src/layer-rules.ts: the package must not import the pipeline.
 */
export const NEUTRAL_SUFFIX = '~neutral';

/** The part a table entry draws: `X` for a neutral variant entry `X~neutral`, else the entry itself. */
export function baseIdOf(tableId: string): string {
  return tableId.endsWith(NEUTRAL_SUFFIX) ? tableId.slice(0, -NEUTRAL_SUFFIX.length) : tableId;
}

/** The state texture is this many texels wide; part `i` is at column `i % 256`, row `floor(i / 256)`. */
export const STATE_COLUMNS = 256;

export const BASE_COLORS: Record<BodyPart['kind'], string> = {
  bone: '#e8dcc4',
  cartilage: '#b9d3e6',
  membrane: '#dcaaa0',
  disc: '#9fc5e8',
  tooth: '#f5f1e6',
  skin: '#e0b49a',
  hair: '#3b2a20',
  muscle: '#b5473a',
  tendon: '#e6dcc8',
  organ: '#c98b7d',
  artery: '#c0392b',
  vein: '#2f5fa7',
  nerve: '#e3bd3f',
  ganglion: '#d39a2c',
  'spinal-cord': '#efdc9a',
  'lymph-vessel': '#6fae6b',
  'lymph-node': '#4b8f55',
};
/** An old body's hair. */
export const GREY_HAIR = '#b9b4ab';

/** The colour a part is drawn in by default where that is not its kind's. */
export function ownColorOf(part: Pick<BodyPart, 'kind' | 'defaultColor'>, ageGroup: AgeGroup): string | undefined {
  return part.defaultColor ?? (part.kind === 'hair' && ageGroup === 'old' ? GREY_HAIR : undefined);
}

export const SELECTED_TINT = '#3b82f6';
export const HIGHLIGHT_TINT = '#f59e0b';
const TINT_AMOUNT = 0.5;
/** Alpha below this is see-through (opacity 0.5 encodes as 128, which is solid). */
const SOLID_ALPHA = 128;
const DEFAULT_VISUAL: PartVisual = { visible: true, emphasis: 'none', color: null, opacity: 1 };

export function stateTextureSize(partCount: number): { width: number; height: number } {
  return { width: STATE_COLUMNS, height: Math.max(1, Math.ceil(partCount / STATE_COLUMNS)) };
}

export function texelOf(index: number): { x: number; y: number } {
  return { x: index % STATE_COLUMNS, y: Math.floor(index / STATE_COLUMNS) };
}

const NO_DEFAULT_COLORS: ReadonlyMap<string, string> = new Map();
const color = new Color();
const tint = new Color();
const encoded = new Color();

/**
 * Writes each table entry's texel into `out` (RGBA8, `stateTextureSize` texels, row-major, so entry `i` starts at
 * byte `4i`). RGB is the final colour, sRGB-encoded × 255 (the texture is sRGB, so the GPU decodes it back to three's
 * linear working space): the part's default colour (from `defaultColors`, by part id) else its kind's base colour, or
 * the part colour if set, then tinted halfway towards the selection or highlight tint (mixed in the linear working
 * space). A is linear: 0 when hidden, else the opacity × 255 (at least 1, so a drawn part is never mistaken for a
 * hidden one). A part missing from `visuals` shows as default. A neutral variant entry `X~neutral` takes the visual of
 * `X`, and is hidden whenever `opts.showGenitals` is exactly true (as `resolveVisuals` shows sensitive parts only
 * then). Returns true if any byte changed.
 */
export function writeLayerState(
  out: Uint8Array,
  tableIds: readonly string[],
  kinds: readonly BodyPart['kind'][],
  visuals: Map<string, PartVisual>,
  opts: { showGenitals: boolean },
  defaultColors: ReadonlyMap<string, string> = NO_DEFAULT_COLORS,
): boolean {
  let changed = false;
  const put = (at: number, value: number) => {
    if (out[at] === value) return;
    out[at] = value;
    changed = true;
  };
  for (let i = 0; i < tableIds.length; i++) {
    const id = tableIds[i]!;
    const base = baseIdOf(id);
    const v = visuals.get(base) ?? DEFAULT_VISUAL;
    const visible = v.visible && !(base !== id && opts.showGenitals === true);
    color.set(defaultColors.get(base) ?? BASE_COLORS[kinds[i] ?? 'bone'] ?? BASE_COLORS.bone);
    if (v.color !== null) color.set(v.color); // an unknown colour string keeps the base (three warns)
    if (v.emphasis !== 'none') color.lerp(tint.set(v.emphasis === 'selected' ? SELECTED_TINT : HIGHLIGHT_TINT), TINT_AMOUNT);
    color.getRGB(encoded, SRGBColorSpace);
    const o = i * 4;
    put(o, byte(encoded.r));
    put(o + 1, byte(encoded.g));
    put(o + 2, byte(encoded.b));
    put(o + 3, visible ? Math.max(1, byte(v.opacity)) : 0);
  }
  return changed;
}

/**
 * The passes the first `count` texels of `data` need drawn: `opaque` when some part is fully opaque (alpha 255),
 * `seeThrough` when some part is see-through (alpha 1–254). Each pass's vertex shader culls every other part, so a
 * pass with no parts would draw nothing, at the cost of a draw call per chunk.
 */
export function passesOf(data: Uint8Array, count: number): { opaque: boolean; seeThrough: boolean } {
  let opaque = false;
  let seeThrough = false;
  for (let i = 0; i < count && !(opaque && seeThrough); i++) {
    const a = data[i * 4 + 3] ?? 0;
    if (a === 255) opaque = true;
    else if (a > 0) seeThrough = true;
  }
  return { opaque, seeThrough };
}

/** A 0–1 value as a byte, rounded; out-of-range values are clamped and NaN reads as 0. */
function byte(x: number): number {
  return x > 0 ? Math.min(255, Math.round(x * 255)) : 0;
}

/** How taps treat part `index`: hidden parts are never hit; see-through ones lose to any solid part. */
export function stateAt(data: Uint8Array, index: number): { hidden: boolean; seeThrough: boolean } {
  const a = data[index * 4 + 3] ?? 0;
  return { hidden: a === 0, seeThrough: a < SOLID_ALPHA };
}
