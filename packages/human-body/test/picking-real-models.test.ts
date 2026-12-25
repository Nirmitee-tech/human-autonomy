// Taps on every shipped model, checked against three's own raycast over every triangle.
import { Mesh, Raycaster, Vector3, type Intersection } from 'three';
import { describe, expect, test } from 'vitest';
import { layerRaycast, partIndexOfFace, type LayerHit } from '../src/scene/layer-raycast';
import { baseIdOf, stateTextureSize } from '../src/scene/layer-state';
import { readLayer } from '../src/scene/LayerModel';
import { loadLayerFile } from './real-models';

const LAYERS = ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'];
const RAYS = 10;

describe.each(['male/young', 'female/young', 'male/baby', 'female/baby', 'male/kid', 'female/kid', 'male/old', 'female/old'])('%s', (body) => {
  test.each(LAYERS)('%s: the same part, at the same place, as testing every triangle', async (layer) => {
    const scene = await loadLayerFile(`${body}/${layer}.glb`);
    scene.updateMatrixWorld(true);
    const { meshes, partIds } = readLayer(scene, layer);
    const { width, height } = stateTextureSize(partIds.length);
    const solid = new Uint8Array(width * height * 4).fill(255);
    let seed = 17;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let hits = 0;
    for (let k = 0; k < RAYS; k++) {
      // From in front, behind or beside, at the middle of a random triangle, so that thin vessels are hit too.
      const aim = meshes[Math.floor(rnd() * meshes.length)]!;
      const { index } = aim.geometry;
      const t = 3 * Math.floor((rnd() * index!.count) / 3);
      const target = new Vector3();
      for (let c = 0; c < 3; c++) target.add(new Vector3().fromBufferAttribute(aim.geometry.getAttribute('position'), index!.getX(t + c)));
      target.divideScalar(3).applyMatrix4(aim.matrixWorld);
      const angle = rnd() * 2 * Math.PI;
      const from = new Vector3(3 * Math.sin(angle), 0.2 + rnd() * 1.4, 3 * Math.cos(angle));
      const raycaster = new Raycaster(from, target.sub(from).normalize());
      for (const mesh of meshes) {
        const every: Intersection[] = [];
        Mesh.prototype.raycast.call(mesh, raycaster, every);
        const nearest = Math.min(...every.map((h) => h.distance));
        const got: Intersection[] = [];
        layerRaycast(mesh, raycaster, got, solid, partIds);
        expect(got).toHaveLength(every.length > 0 ? 1 : 0);
        if (every.length === 0) continue;
        hits++;
        expect(got[0]!.distance).toBeCloseTo(nearest, 6);
        // Two parts may touch: any part with a triangle at the nearest distance is right.
        const parts = every.filter((h) => h.distance < nearest + 1e-6).map((h) => baseIdOf(partIds[partIndexOfFace(mesh.geometry, h.faceIndex!)]!));
        expect(parts).toContain((got[0] as LayerHit).partId);
      }
    }
    expect(hits).toBeGreaterThan(RAYS * 0.75);
  });
});
