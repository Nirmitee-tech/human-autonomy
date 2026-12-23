// The skin's genital zone, the neutral patch that fills it (spec §9.5a), and the whole skin split (spec §9.5).
import type { SplitContext } from '../layer-rules.js';
import { NEUTRAL_SUFFIX } from '../neutral-suffix.js';
import type { ObjMesh } from '../obj.js';
import { fillHole, smoothPatch, vertexNormals, type Triangle } from './fill.js';
import { skinLandmarks, type SkinLandmarks } from './landmarks.js';
import { classifySkin, FEMALE_GENITAL_SKIN_ID, GENITAL_SKIN_ID, NEUTRAL_REGION_ID, SKIN_REGIONS } from './regions.js';
import { FlowGraph, skinDistance, smoothLabels, surfaces, weld, type Surfaces } from './surface.js';
import { add, centroid, dist, dot, faceNormal, scale, sub, vertexAt, type Vec3 } from './vec.js';

// ---------------------------------------------------------------- the zone's search area (the brief's numbers)

/** The zone is sought around the skin nearest this offset from the pubic symphysis (down and forward: the glans). */
const SEED_OFFSET: Vec3 = [0, -0.06, 0.05];
/** The zone stays within this distance of the seed point ... */
const ZONE_RADIUS = 0.12;
/** ... and this far either side of the symphysis. */
const ZONE_HALF_WIDTH = 0.06;

/**
 * Hers is sought nearest this offset from the pubic symphysis (down and back), and is the skin within this distance of
 * it across the skin: from below the mons to the perineum.
 */
const FEMALE_SEED_OFFSET: Vec3 = [0, -0.03, -0.025];
const FEMALE_ZONE_RADIUS = 0.048;
/** It stays this far either side of the symphysis: off the inner thighs, whose skin turns down there. */
const FEMALE_ZONE_HALF_WIDTH = 0.02;

// ---------------------------------------------------------------- the cut around the genitals

/** Skin this close to the seed point is surely genital: the cut must go around it. */
const CORE_RADIUS = 0.035;
/**
 * A cut along an edge costs the edge's length times exp(CREASE × curvature) where the skin is concave (curvature in
 * 1/m, negative), so cuts run along the creases where the genitals meet the body.
 */
const CREASE = 0.01;
/**
 * Gaps narrower than twice this (across the skin) between parts of the cut join the zone (a morphological closing):
 * notches in the crease where the scrotum meets the thighs.
 */
const GAP_RADIUS = 0.01;
/**
 * The zone reaches this far past the cut, and PUBIC_MARGIN further above the symphysis, so its rim lies on smooth
 * skin rather than the lip of the crease or the collar round the penis's root, which the patch would otherwise show
 * as a ridge. The band is skin of the thighs and pubis next to the genitals.
 */
const MARGIN = 0.004;
const PUBIC_MARGIN = 0.004;
/** Spikes of the margin narrower than twice this are dropped (a morphological opening; the cut itself stays). */
const OPEN_RADIUS = 0.003;
/** Rounds of majority smoothing along the zone's rim. */
const RIM_ROUNDS = 4;

/**
 * The genital zone (1 per triangle in it), found on each surface of the skin: FJ2810 has an outer and an inner one.
 * - The search area: the skin connected to the triangle nearest the seed point (pubic symphysis + SEED_OFFSET),
 *   within ZONE_RADIUS of it and ZONE_HALF_WIDTH of the symphysis.
 * - The cut: a minimum cut separating the core (skin within CORE_RADIUS of the seed) from the area's edge, where a
 *   cut costs its length and much less along concave creases. It runs round the genitals' base, where they meet the
 *   pubis, the thighs and the perineum.
 * - The rim: narrow gaps closed, a margin onto smooth skin, spikes dropped, majority smoothing, and holes and pinches
 *   taken in, so that the zone is one piece with one rim loop.
 */
export function genitalZone(mesh: ObjMesh, lm: SkinLandmarks): Uint8Array {
  const seed = add(lm.pubicSymphysis, SEED_OFFSET);
  const { of, outward, neighbours } = surfaces(mesh);
  const welded = weld(mesh.positions);
  const nt = mesh.indices.length / 3;
  const centres = Array.from({ length: nt }, (_, t) => centroid(mesh.positions, mesh.indices, t));
  const inside = (t: number) => dist(centres[t]!, seed) <= ZONE_RADIUS && Math.abs(centres[t]![0] - lm.pubicSymphysis[0]) <= ZONE_HALF_WIDTH;
  const nearest = new Map<number, number>(); // surface → its triangle nearest the seed, within the limits
  for (let t = 0; t < nt; t++) {
    if (!inside(t)) continue;
    const at = nearest.get(of[t]!);
    if (at === undefined || dist(centres[t]!, seed) < dist(centres[at]!, seed)) nearest.set(of[t]!, t);
  }
  const zone = new Uint8Array(nt);
  for (const start of nearest.values()) {
    const area = [start];
    const local = new Map([[start, 0]]);
    for (let i = 0; i < area.length; i++) {
      for (let k = 0; k < 3; k++) {
        const n = neighbours[area[i]! * 3 + k]!;
        if (n < 0 || local.has(n) || !inside(n)) continue;
        local.set(n, area.length);
        area.push(n);
      }
    }
    const near = new Int32Array(area.length * 3).fill(-1); // neighbours within the area, by local index
    area.forEach((t, i) => [0, 1, 2].forEach((k) => (near[i * 3 + k] = local.get(neighbours[t * 3 + k]!) ?? -1)));
    const areaCentres = area.map((t) => centres[t]!);
    const core = (i: number) => dist(areaCentres[i]!, seed) <= CORE_RADIUS;

    const cut = minimumCut(mesh, area, near, areaCentres, outward[of[start]!]!, core);
    closeGaps(cut, near, areaCentres);
    widen(cut, near, areaCentres, (i) => MARGIN + (areaCentres[i]![1] > lm.pubicSymphysis[1] ? PUBIC_MARGIN : 0));
    smoothLabels(cut, near, RIM_ROUNDS, core);
    closeRim(cut, near, area.map((t) => [0, 1, 2].map((k) => welded[mesh.indices[t * 3 + k]!]!)));
    cut.forEach((c, i) => c && (zone[area[i]!] = 1));
  }
  return zone;
}

/**
 * Her genital zone (1 per triangle in it): the skin within FEMALE_ZONE_RADIUS, across the skin, of the triangle nearest
 * the seed point, as one piece with one rim loop. Her skin is one surface.
 */
export function femaleGenitalZone(mesh: ObjMesh, lm: SkinLandmarks): Uint8Array {
  const seed = add(lm.pubicSymphysis, FEMALE_SEED_OFFSET);
  const { neighbours } = surfaces(mesh);
  const welded = weld(mesh.positions);
  const centres = Array.from({ length: mesh.indices.length / 3 }, (_, t) => centroid(mesh.positions, mesh.indices, t));
  const nearest = centres.reduce((best, c, t) => (dist(c, seed) < dist(centres[best]!, seed) ? t : best), 0);
  const d = skinDistance((t) => t === nearest, neighbours, centres, FEMALE_ZONE_RADIUS * 1.5);
  const beside = (t: number) => Math.abs(centres[t]![0] - lm.pubicSymphysis[0]);
  const zone = Uint8Array.from(d, (v, t) => (v <= FEMALE_ZONE_RADIUS && beside(t) <= FEMALE_ZONE_HALF_WIDTH ? 1 : 0));
  smoothLabels(zone, neighbours, RIM_ROUNDS);
  // The rim is closed within the skin around the zone, whose edge stands for the rest of the body.
  const area = [...d.keys()].filter((t) => Number.isFinite(d[t]!));
  const local = new Map(area.map((t, i) => [t, i]));
  const near = Int32Array.from({ length: area.length * 3 }, (_, k) => local.get(neighbours[area[Math.floor(k / 3)]! * 3 + (k % 3)]!) ?? -1);
  const part = Uint8Array.from(area, (t) => zone[t]!);
  closeRim(part, near, area.map((t) => [0, 1, 2].map((k) => welded[mesh.indices[t * 3 + k]!]!)));
  part.forEach((z, i) => (zone[area[i]!] = z));
  return zone;
}

/** The core's side of the cheapest cut between the core and the area's edge (1 per area triangle on it). */
function minimumCut(mesh: ObjMesh, area: number[], near: Int32Array, centres: Vec3[], outward: number, core: (i: number) => boolean): Uint8Array {
  const normals = area.map((t) => scale(faceNormal(mesh.positions, mesh.indices, t), outward));
  const graph = new FlowGraph(area.length + 2);
  const [source, sink] = [area.length, area.length + 1];
  area.forEach((t, i) => {
    if (core(i)) graph.add(source, i, Infinity);
    for (let k = 0; k < 3; k++) {
      const j = near[i * 3 + k]!;
      if (j < 0) {
        graph.add(i, sink, Infinity); // the area's edge (or an open edge of the skin)
        continue;
      }
      if (j < i) continue; // each edge once, both ways
      const len = dist(vertexAt(mesh.positions, mesh.indices[t * 3 + k]!), vertexAt(mesh.positions, mesh.indices[t * 3 + ((k + 1) % 3)]!));
      // How fast the normals turn towards each other across the edge, per metre: negative where the skin is concave.
      const d = sub(centres[j]!, centres[i]!);
      const curvature = dot(sub(normals[j]!, normals[i]!), d) / (dot(d, d) || 1);
      const cost = len * Math.exp(Math.min(0, curvature) * CREASE);
      graph.add(i, j, cost, cost);
    }
  });
  graph.maxFlow(source, sink);
  const side = new Uint8Array(area.length);
  for (const i of graph.sourceSide(source)) if (i < area.length) side[i] = 1;
  return side;
}

/** A morphological closing across the skin: dilate by GAP_RADIUS, then erode by it (the zone itself stays). */
function closeGaps(zone: Uint8Array, near: Int32Array, centres: Vec3[]): void {
  const fromZone = skinDistance((i) => zone[i] === 1, near, centres, GAP_RADIUS * 2);
  const dilated = Uint8Array.from(fromZone, (d) => (d <= GAP_RADIUS ? 1 : 0));
  const onEdge = (i: number) => [0, 1, 2].some((k) => near[i * 3 + k]! < 0);
  const fromOutside = skinDistance((i) => !dilated[i] || onEdge(i), near, centres, GAP_RADIUS * 2);
  for (let i = 0; i < zone.length; i++) if (dilated[i] && fromOutside[i]! > GAP_RADIUS) zone[i] = 1;
}

/** Adds the skin within `margin(i)` of the zone, then drops the added spikes narrower than twice OPEN_RADIUS. */
function widen(zone: Uint8Array, near: Int32Array, centres: Vec3[], margin: (i: number) => number): void {
  const cut = zone.slice();
  const fromZone = skinDistance((i) => zone[i] === 1, near, centres, (MARGIN + PUBIC_MARGIN) * 2);
  fromZone.forEach((d, i) => d <= margin(i) && (zone[i] = 1));
  const onEdge = (i: number) => [0, 1, 2].some((k) => near[i * 3 + k]! < 0);
  const fromOutside = skinDistance((i) => !zone[i] || onEdge(i), near, centres, OPEN_RADIUS * 2);
  const fromEroded = skinDistance((i) => fromOutside[i]! > OPEN_RADIUS, near, centres, OPEN_RADIUS * 2);
  zone.forEach((_, i) => (zone[i] = cut[i] || fromEroded[i]! <= OPEN_RADIUS ? 1 : 0));
}

/**
 * Makes the zone's rim one simple loop: takes in holes (non-zone triangles cut off from the area's edge) and, where
 * the rim passes a vertex twice, the vertex's whole fan. `corners` are each area triangle's welded vertex ids.
 */
function closeRim(zone: Uint8Array, near: Int32Array, corners: number[][]): void {
  const fans = new Map<number, number[]>();
  corners.forEach((cs, i) => cs.forEach((v) => fans.set(v, [...(fans.get(v) ?? []), i])));
  for (let round = 0; round < 100; round++) {
    let changed = false;
    const free = new Uint8Array(zone.length);
    const queue = [...zone.keys()].filter((i) => !zone[i] && [0, 1, 2].some((k) => near[i * 3 + k]! < 0));
    for (const i of queue) free[i] = 1;
    for (let q = 0; q < queue.length; q++) {
      for (let k = 0; k < 3; k++) {
        const n = near[queue[q]! * 3 + k]!;
        if (n < 0 || zone[n] || free[n]) continue;
        free[n] = 1;
        queue.push(n);
      }
    }
    zone.forEach((z, i) => {
      if (z || free[i]) return;
      zone[i] = 1;
      changed = true;
    });
    const leaves = new Map<number, number>(); // rim vertex → rim edges leaving it
    zone.forEach((z, i) => {
      if (!z) return;
      for (let k = 0; k < 3; k++) {
        const n = near[i * 3 + k]!;
        if (n < 0 || !zone[n]) leaves.set(corners[i]![k]!, (leaves.get(corners[i]![k]!) ?? 0) + 1);
      }
    });
    for (const [v, count] of leaves) {
      if (count < 2) continue;
      for (const i of fans.get(v)!) {
        if (zone[i]) continue;
        zone[i] = 1;
        changed = true;
      }
    }
    if (!changed) return;
  }
  throw new Error('the genital zone\'s rim could not be made one loop');
}

// ---------------------------------------------------------------- the patch

/**
 * The surface that fills the zone (spec §9.5a): one patch per connected piece of the zone, spanning that piece's rim
 * loop (`fillHole`). The patch's rim vertices are exactly the rim's, positions and normals, so it closes the hole
 * left in the surrounding skin without cracks; its triangles face the same way as the skin around them. With
 * `inPlace`, the zone's own skin is smoothed instead (`smoothPatch`).
 */
export function neutralPatch(mesh: ObjMesh, zone: Uint8Array, inPlace = false): ObjMesh {
  const surface = surfaces(mesh);
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const piece of zonePieces(zone, surface.neighbours)) {
    const loop = rimLoop(mesh, piece, zone, surface.neighbours);
    const outside = outerFans(mesh, loop, surface.of[piece[0]!]!, zone, surface);
    const patch = inPlace ? smoothed(mesh, piece, loop, outside) : fillHole(loop.map((v) => vertexAt(mesh.positions, v)), outside);
    const base = positions.length / 3;
    const faceNormals = vertexNormals(patch.positions, patch.triangles);
    patch.positions.forEach((p, i) => {
      positions.push(...p);
      normals.push(...(i < loop.length ? vertexAt(mesh.normals, loop[i]!) : faceNormals[i]!));
    });
    for (const tri of patch.triangles) indices.push(...tri.map((v) => v + base));
  }
  return {
    fileId: mesh.fileId,
    conceptId: mesh.conceptId,
    name: mesh.name,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
  };
}

/** The zone piece's own triangles, smoothed: vertex i < loop.length is the rim's. */
function smoothed(mesh: ObjMesh, piece: number[], loop: number[], outside: Vec3[][]): { positions: Vec3[]; triangles: Triangle[] } {
  const key = (v: number) => vertexAt(mesh.positions, v).join();
  const slot = new Map(loop.map((v, i) => [key(v), i]));
  const positions = loop.map((v) => vertexAt(mesh.positions, v));
  const triangles = piece.map((t) => [0, 1, 2].map((k) => {
    const v = mesh.indices[t * 3 + k]!;
    let at = slot.get(key(v));
    if (at === undefined) {
      slot.set(key(v), (at = positions.length));
      positions.push(vertexAt(mesh.positions, v));
    }
    return at;
  }) as Triangle);
  smoothPatch(positions, triangles, loop.length, outside);
  return { positions, triangles };
}

/** Edge-connected pieces of the zone. */
function zonePieces(zone: Uint8Array, neighbours: Int32Array): number[][] {
  const seen = new Uint8Array(zone.length);
  const pieces: number[][] = [];
  for (let t = 0; t < zone.length; t++) {
    if (!zone[t] || seen[t]) continue;
    const piece = [t];
    seen[t] = 1;
    for (let i = 0; i < piece.length; i++) {
      for (let k = 0; k < 3; k++) {
        const n = neighbours[piece[i]! * 3 + k]!;
        if (n < 0 || !zone[n] || seen[n]) continue;
        seen[n] = 1;
        piece.push(n);
      }
    }
    pieces.push(piece);
  }
  return pieces;
}

/** A zone piece's rim as one closed loop of vertex indices, in the piece's triangles' winding order. */
function rimLoop(mesh: ObjMesh, piece: number[], zone: Uint8Array, neighbours: Int32Array): number[] {
  const key = (v: number) => vertexAt(mesh.positions, v).join();
  const next = new Map<string, { from: number; to: number }>();
  for (const t of piece) {
    for (let k = 0; k < 3; k++) {
      const n = neighbours[t * 3 + k]!;
      if (n >= 0 && zone[n]) continue;
      if (n < 0) throw new Error(`the zone touches an opening in the skin at triangle ${t}`);
      const from = mesh.indices[t * 3 + k]!;
      if (next.has(key(from))) throw new Error(`the zone's rim passes vertex ${from} twice`);
      next.set(key(from), { from, to: mesh.indices[t * 3 + ((k + 1) % 3)]! });
    }
  }
  const first = next.values().next().value;
  if (!first) throw new Error('the zone has no rim');
  const loop: number[] = [];
  for (let at = first; ; ) {
    loop.push(at.from);
    const after = next.get(key(at.to));
    if (!after) throw new Error('the zone\'s rim is not closed');
    if (after === first) break;
    at = after;
  }
  if (loop.length !== next.size) throw new Error(`the zone's rim is ${next.size} edges, not one loop`);
  return loop;
}

/** Per loop vertex: the other corners of the skin's triangles round it (on the loop's surface, outside the zone). */
function outerFans(mesh: ObjMesh, loop: number[], surfaceId: number, zone: Uint8Array, { of }: Surfaces): Vec3[][] {
  const key = (v: number) => vertexAt(mesh.positions, v).join();
  const slot = new Map(loop.map((v, i) => [key(v), i]));
  const fans = loop.map(() => new Map<string, Vec3>());
  for (let t = 0; t < zone.length; t++) {
    if (zone[t] || of[t] !== surfaceId) continue;
    const corners = [0, 1, 2].map((k) => mesh.indices[t * 3 + k]!);
    for (const c of corners) {
      const i = slot.get(key(c));
      if (i === undefined) continue;
      for (const d of corners) if (!slot.has(key(d))) fans[i]!.set(key(d), vertexAt(mesh.positions, d));
    }
  }
  return fans.map((f) => [...f.values()]);
}

// ---------------------------------------------------------------- the split

/** The triangles of `mesh` where `keep(t)`, with only the vertices they use. */
export function subMesh(mesh: ObjMesh, keep: (t: number) => boolean, id: string, name: string): ObjMesh {
  const remap = new Int32Array(mesh.positions.length / 3).fill(-1);
  const idx: number[] = [];
  let used = 0;
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    if (!keep(t)) continue;
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[t * 3 + k]!;
      if (remap[v] === -1) remap[v] = used++;
      idx.push(remap[v]!);
    }
  }
  const positions = new Float32Array(used * 3);
  const normals = new Float32Array(used * 3);
  remap.forEach((to, v) => {
    if (to < 0) return;
    positions.set(mesh.positions.subarray(v * 3, v * 3 + 3), to * 3);
    normals.set(mesh.normals.subarray(v * 3, v * 3 + 3), to * 3);
  });
  return { fileId: mesh.fileId, conceptId: id, name, positions, normals, indices: new Uint32Array(idx) };
}

/** The fold under her breasts, below her breastbone's tip: her chest's skin ends there, so that it holds the breasts. */
const BREAST_FOLD = 0.062;
/** Her legs' skin ends this far above the ankle joint, where tools/female joins his feet to it (ANKLE_CUT). */
const FOOT_TOP = 0.022;

/** Her landmarks: as his, with the chest down to the fold under the breasts and the whole heel in the foot. */
export function femaleLandmarks(lm: SkinLandmarks): SkinLandmarks {
  const cuts = { ...lm.cuts };
  for (const leg of ['rightLeg', 'leftLeg']) cuts[leg] = [{ point: add(lm.segments[leg]!.b, [0, FOOT_TOP, 0]), normal: [0, 1, 0] }];
  return { ...lm, cuts, chestAbdomenY: lm.chestAbdomenY - BREAST_FOLD };
}

/** What differs between his skin's split and hers: the landmarks, and the genital skin's part and how it is found. */
const SPLITS = {
  male: { id: GENITAL_SKIN_ID, name: 'Skin of male external genitalia', zone: genitalZone, landmarks: (lm: SkinLandmarks) => lm, inPlace: false },
  female: { id: FEMALE_GENITAL_SKIN_ID, name: 'Skin of female external genitalia', zone: femaleGenitalZone, landmarks: femaleLandmarks, inPlace: true },
} as const;

/**
 * The skin's split (spec §9.5, §9.5a), keyed by part id: the 19 regions, the genital skin (`GENITAL_SKIN_ID`, hers
 * `FEMALE_GENITAL_SKIN_ID`), and the neutral patch (`FMA22984~neutral`). Every source triangle is in exactly one
 * region or the genital skin.
 */
export function splitSkin(mesh: ObjMesh, ctx: SplitContext, sex: keyof typeof SPLITS = 'male'): Map<string, ObjMesh> {
  const genitals = SPLITS[sex];
  const lm = genitals.landmarks(skinLandmarks(ctx));
  const labels = classifySkin(mesh, lm);
  const zone = genitals.zone(mesh, lm);
  const pieces = new Map<string, ObjMesh>();
  SKIN_REGIONS.forEach((r, i) => pieces.set(r.id, subMesh(mesh, (t) => !zone[t] && labels[t] === i, r.id, r.name)));
  pieces.set(genitals.id, subMesh(mesh, (t) => zone[t] === 1, genitals.id, genitals.name));
  // Only the outer surface's hole is filled: the inner one lies 2 mm behind the patch, where it is never seen, and a
  // second patch that close behind the first could show through it.
  const { of, outward } = surfaces(mesh);
  const patch = neutralPatch(mesh, Uint8Array.from(zone, (z, t) => (z && outward[of[t]!] === 1 ? 1 : 0)), genitals.inPlace);
  pieces.set(`${NEUTRAL_REGION_ID}${NEUTRAL_SUFFIX}`, { ...patch, conceptId: NEUTRAL_REGION_ID, name: 'Skin of pelvis' });
  return pieces;
}
