// The lymphatic layer's rules. BodyParts3D has no lymph vessels or nodes: they are drawn for this package
// (drawn/lymph.ts). The palatine tonsils are HuBMAP's. The spleen and the thymus are in the organs layer.
import { tonsilNode } from '../drawn/hubmap.js';
import { drawnRows, fmaId, groupRows } from '../drawn/ids.js';
import { LYMPH, LYMPH_GROUPS as G } from '../drawn/lymph.js';
import { HUBMAP_MESH_PREFIX, type LayerPartRow, type LayerRules } from '../layer-rules.js';

const GROUPS = groupRows({
  [G.system]: ['Lymphatic system', null],
  [G.vessels]: ['Lymphatic vessels', G.system],
  [G.trunks]: ['Lymphatic ducts and trunks', G.vessels],
  [G.arm]: ['Lymphatic vessels of upper limb', G.vessels],
  [G.leg]: ['Lymphatic vessels of lower limb', G.vessels],
  [G.nodes]: ['Lymph nodes', G.system],
  [G.headNodes]: ['Lymph nodes of head', G.nodes],
  [G.neckNodes]: ['Lymph nodes of neck', G.nodes],
  [G.armNodes]: ['Lymph nodes of upper limb', G.nodes],
  [G.chestNodes]: ['Lymph nodes of thorax', G.nodes],
  [G.bellyNodes]: ['Lymph nodes of abdomen', G.nodes],
  [G.pelvisNodes]: ['Lymph nodes of pelvis', G.nodes],
  [G.legNodes]: ['Lymph nodes of lower limb', G.nodes],
  [G.tonsils]: ['Tonsils', G.system],
});

export const lymphaticRules: LayerRules = {
  layer: 'lymphatic',
  propose: () => ({ parts: [], groups: [...GROUPS], excluded: [] }),
  registered: (fma) => [
    ...(['right', 'left'] as const).map((side): LayerPartRow => {
      const name = `${side === 'right' ? 'Right' : 'Left'} palatine tonsil`;
      return {
        id: fmaId(fma, name), name, kind: 'organ', side, region: 'Neck', groupId: G.tonsils,
        maleMeshIds: [`${HUBMAP_MESH_PREFIX}${tonsilNode('male', side)}`], sensitive: false,
      };
    }),
    ...drawnRows(LYMPH, fma),
  ],
  missing: [
    { id: 'FMA54970', name: 'Pharyngeal tonsil', reason: 'neither BodyParts3D nor HuBMAP has a mesh for it' },
    { id: 'FMA54836', name: 'Lingual tonsil', reason: 'neither BodyParts3D nor HuBMAP has a mesh for it' },
  ],
};
