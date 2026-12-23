// The nervous layer's rules. BodyParts3D has the nerves of the orbit alone: those are its own meshes. The spinal cord is
// HuBMAP's, segment by segment, and every other nerve is drawn for this package (drawn/nerves.ts). The brain, with the
// optic chiasm and tracts, is in the organs layer.
import { sideFromName } from '../curation.js';
import { cordNode, HIS_SEGMENT_ALONE } from '../drawn/hubmap.js';
import { SEGMENTS } from '../drawn/cord.js';
import { drawnRows, fmaId, groupRows } from '../drawn/ids.js';
import { NERVE_GROUPS as G, NERVES } from '../drawn/nerves.js';
import { HUBMAP_MESH_PREFIX, type BodyRegion, type LayerPartRow, type LayerRules } from '../layer-rules.js';
import { BRAIN_TRACTS } from './organs.js';
import { isAChains } from './shared.js';

const GROUPS = groupRows({
  [G.system]: ['Nervous system', null],
  [G.cord]: ['Spinal cord', G.system],
  [G.cranial]: ['Cranial nerves', G.system],
  [G.spinal]: ['Spinal nerves', G.system],
  [G.cervical]: ['Cervical nerves', G.spinal],
  [G.thoracic]: ['Thoracic nerves', G.spinal],
  [G.lumbar]: ['Lumbar nerves', G.spinal],
  [G.sacral]: ['Sacral nerves', G.spinal],
  [G.neck]: ['Nerves of neck', G.system],
  [G.arm]: ['Nerves of upper limb', G.system],
  [G.trunk]: ['Nerves of trunk', G.system],
  [G.leg]: ['Nerves of lower limb', G.system],
  [G.autonomic]: ['Autonomic nervous system', G.system],
});

/** Nerve; Segment of neural tree organ (branches, trunks and ganglia). */
const NERVE_CLASSES = ['FMA65132', 'FMA11195'];

const cordMesh = (segment: string) => `${HUBMAP_MESH_PREFIX}${cordNode('male', segment)}`;
/** Where in the body a segment lies: the cord ends at the first lumbar vertebra, so the lower ones are above the bones they are named for. */
const regionOf = (segment: string): BodyRegion => (segment[0] === 'C' ? 'Neck' : segment[0] === 'S' ? 'Abdomen' : 'Thorax');

export const nervousRules: LayerRules = {
  layer: 'nervous',

  propose(meshes, fma) {
    const ancestors = isAChains(fma);
    const parts = new Map<string, LayerPartRow>();
    for (const m of meshes) {
      const label = fma[m.conceptId]?.label;
      if (label === undefined || BRAIN_TRACTS.some((re) => re.test(label))) continue;
      if (!ancestors(m.conceptId).some((a) => NERVE_CLASSES.includes(a)) && !/nerve|ganglion/i.test(label)) continue;
      const known = parts.get(m.conceptId);
      if (known) known.maleMeshIds.push(m.fileId);
      else {
        parts.set(m.conceptId, {
          id: m.conceptId, name: label, kind: /ganglion$/i.test(label) && !/branch/i.test(label) ? 'ganglion' : 'nerve', side: sideFromName(label),
          region: 'Head', groupId: G.cranial, maleMeshIds: [m.fileId], sensitive: false,
        });
      }
    }
    return { parts: [...parts.values()], groups: [...GROUPS], excluded: [] };
  },

  registered: (fma) => [
    ...SEGMENTS.map((s): LayerPartRow => ({
      id: fmaId(fma, `${s} segment`), name: `${s} segment of spinal cord`, kind: 'spinal-cord', side: 'midline', region: regionOf(s), groupId: G.cord,
      maleMeshIds: [cordMesh(s)], sensitive: false,
    })),
    ...drawnRows(NERVES, fma),
  ],

  notHers: (part) => part.maleMeshIds.includes(cordMesh(HIS_SEGMENT_ALONE)),
};
