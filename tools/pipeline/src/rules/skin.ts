// The skin layer's rules (spec §9.5, §9.5a): the whole-body skin, cut into the body regions and the genital skin,
// and the two hair meshes.
import { SKIN_MESH_ID } from '../coords.js';
import type { GroupRow } from '../curation.js';
import type { LayerPartRow, LayerRules, MeshInfo } from '../layer-rules.js';
import { splitSkin } from '../skin/neutral-patch.js';
import { FEMALE_GENITAL_SKIN_ID, GENITAL_SKIN_ID, SKIN_REGIONS } from '../skin/regions.js';

const SKIN = 'FMA7163';
const HAIR = 'FMA53667';

/** The meshes the skin claims, each with the concept its header must name. */
const SKIN_MESH: MeshInfo = { fileId: SKIN_MESH_ID, conceptId: SKIN, name: 'Skin' };
const HEAD_HAIR_MESH: MeshInfo = { fileId: 'FJ2813', conceptId: 'FMA54241', name: 'Hair of head' };
const PUBIC_HAIR_MESH: MeshInfo = { fileId: 'FJ2815', conceptId: 'FMA54319', name: 'Pubic hair' };

/** Skin, with the skin of the trunk and of each limb under it; Hair is a second root. Names are the FMA labels. */
const GROUPS: Omit<GroupRow, 'name'>[] = [
  { id: SKIN, parentId: null },
  { id: 'FMA12167', parentId: SKIN }, // Skin of trunk
  { id: 'FMA23103', parentId: SKIN }, // Skin of right upper limb
  { id: 'FMA23104', parentId: SKIN }, // Skin of left upper limb
  { id: 'FMA23105', parentId: SKIN }, // Skin of right lower limb
  { id: 'FMA23106', parentId: SKIN }, // Skin of left lower limb
  { id: HAIR, parentId: null },
];

export const skinRules: LayerRules = {
  layer: 'skin',

  propose(meshes, fma) {
    const given = new Map(meshes.map((m) => [m.fileId, m]));
    for (const want of [SKIN_MESH, HEAD_HAIR_MESH, PUBIC_HAIR_MESH]) {
      const m = given.get(want.fileId);
      if (!m) throw new Error(`skin rules: mesh ${want.fileId} (${want.name}, ${want.conceptId}) is not among the source meshes`);
      if (m.conceptId !== want.conceptId) {
        throw new Error(`skin rules: mesh ${want.fileId} is ${m.conceptId} (${m.name}), expected ${want.conceptId}`);
      }
    }
    const groups = GROUPS.map((g) => {
      const label = fma[g.id]?.label;
      if (!label) throw new Error(`skin rules: group ${g.id} is not in the FMA index`);
      return { ...g, name: label };
    });

    const skin = (row: Omit<LayerPartRow, 'kind' | 'maleMeshIds'>): LayerPartRow => ({ ...row, kind: 'skin', maleMeshIds: [SKIN_MESH_ID] });
    const hair = (m: MeshInfo, region: string, sensitive: boolean): LayerPartRow => ({
      id: m.conceptId, name: m.name, kind: 'hair', side: 'midline', region, groupId: HAIR, maleMeshIds: [m.fileId], sensitive,
    });
    const parts: LayerPartRow[] = [
      // Every region and the genital skin share FJ2810: `split` cuts it into their pieces.
      ...SKIN_REGIONS.map(({ id, name, side, region, groupId }) => skin({ id, name, side, region, groupId, sensitive: false })),
      // Hidden unless showGenitals; a neutral patch over the same spot is drawn instead (spec §9.5a).
      skin({ id: GENITAL_SKIN_ID, name: 'Skin of male external genitalia', side: 'midline', region: 'Pelvis', groupId: SKIN, sensitive: true }),
      // Hers alone (female-skin.ts): he has no mesh for it.
      { ...skin({ id: FEMALE_GENITAL_SKIN_ID, name: 'Skin of female external genitalia', side: 'midline', region: 'Pelvis', groupId: SKIN, sensitive: true }), maleMeshIds: [] },
      hair(HEAD_HAIR_MESH, 'Head', false),
      hair(PUBIC_HAIR_MESH, 'Pelvis', true),
    ];
    return { parts, groups, excluded: [] };
  },

  split(meshId, mesh, ctx) {
    if (meshId !== SKIN_MESH_ID) throw new Error(`the skin rules split only ${SKIN_MESH_ID}, not ${meshId}`);
    return splitSkin(mesh, ctx);
  },
};
