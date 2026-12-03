// Public data types (spec §9.3). Types only: no runtime code.

export type Sex = 'male' | 'female';

export type SystemId =
  | 'skeleton'
  | 'muscles'
  | 'organs'
  | 'skin'
  | 'nervous'
  | 'vascular'
  | 'lymphatic'; // only 'skeleton' has geometry in Phase 1

export type View = 'front' | 'back' | 'left' | 'right' | 'top';

export interface BodyPart {
  /** FMA ID, e.g. 'FMA24474'. */
  id: string;
  /** Display name, e.g. 'Right femur'. */
  name: string;
  system: SystemId;
  kind: 'bone' | 'cartilage' | 'disc' | 'tooth';
  side: 'left' | 'right' | 'midline';
  /** e.g. 'Lower limb'. */
  region: string;
  /** Group FMA IDs from the system root down to the part's own group. */
  path: string[];
  /** A missing key means no mesh for that sex (e.g. the coccyx in the male model). */
  models: Partial<Record<Sex, PartModel>>;
  /** Present in this body but not in the standard 206 (e.g. the female model's sixth lumbar vertebra). */
  variant?: boolean;
  description?: string;
  synonyms?: string[];
}

export interface PartModel {
  /** 'BodyParts3D 4.0', 'HuBMAP VH_F v1.10', 'Denver VHF', 'VHF CT'. */
  dataset: string;
  method: 'source-mesh' | 'ct-segmentation' | 'template-fit';
  licence: string;
  /** Original mesh/node IDs in the source dataset. */
  sourceIds: string[];
}

/** Non-mesh nodes: skull, vertebral column, skeleton of right hand, ... */
export interface BodyGroup {
  /** FMA ID, same namespace as parts. */
  id: string;
  name: string;
  system: SystemId;
  /** Group FMA IDs from the system root down to this group's parent (empty for the root). */
  path: string[];
  /** Child groups first, then parts. */
  childIds: string[];
}

export type ModelInfo = {
  sex: Sex;
  system: SystemId;
  /** Path relative to the assets base, e.g. 'male/skeleton.glb'. */
  file: string;
  ages: [number, number];
  representsAge: number;
};

export type CatalogData = {
  version: 1;
  parts: BodyPart[];
  groups: BodyGroup[];
  models: ModelInfo[];
};
