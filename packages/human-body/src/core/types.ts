// Public data types (spec §9.3). Types only: no runtime code.

export type Sex = 'male' | 'female';

/** A body per group of ages; `AGE_GROUPS` has each group's ages. */
export type AgeGroup = 'baby' | 'kid' | 'young' | 'old';

export type SystemId =
  | 'skeleton'
  | 'skin'
  | 'muscles'
  | 'organs'
  | 'arteries'
  | 'veins'
  | 'nervous'
  | 'lymphatic'; // 'vascular' was split into 'arteries' and 'veins'

export type View = 'front' | 'back' | 'left' | 'right' | 'top';

export interface BodyPart {
  /** FMA ID, e.g. 'FMA24474'; for a structure FMA has no concept for, `variant:` or `own:` and its name. */
  id: string;
  /** Display name, e.g. 'Right femur'. */
  name: string;
  system: SystemId;
  kind:
    | 'bone' | 'cartilage' | 'disc' | 'tooth' | 'skin' | 'hair' | 'muscle' | 'tendon' | 'organ' | 'artery' | 'vein'
    | 'nerve' | 'ganglion' | 'spinal-cord' | 'lymph-vessel' | 'lymph-node';
  /** The part's own default colour, when it differs from its kind's (organs). */
  defaultColor?: string;
  /** Hidden unless `showGenitals` is set, and never tappable while hidden. */
  sensitive?: true;
  /** Not in the baby and kid bodies, which have no sexual or reproductive anatomy. */
  adultOnly?: true;
  side: 'left' | 'right' | 'midline';
  /** e.g. 'Lower limb'. */
  region: string;
  /** Group IDs from the system root down to the part's own group. */
  path: string[];
  /** A missing key means no mesh for that sex (e.g. the coccyx in the male model). */
  models: Partial<Record<Sex, PartModel>>;
  /** Present in this body but not in the standard 206 (e.g. the female model's sixth lumbar vertebra). */
  variant?: boolean;
  description?: string;
  synonyms?: string[];
}

export interface PartModel {
  /** Where the geometry comes from, e.g. 'BodyParts3D 4.0', 'HuBMAP VH_F v1.10', 'VHF CT', 'Drawn for this package'. */
  dataset: string;
  /** `'drawn'`: drawn for this package along the body's own bones and vessels, to show the usual course; not from a scan. */
  method: 'source-mesh' | 'ct-segmentation' | 'template-fit' | 'registered-mesh' | 'drawn';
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
  /** Group IDs from the system root down to this group's parent (empty for the root). */
  path: string[];
  /** Child groups first, then parts. */
  childIds: string[];
}

export type ModelInfo = {
  sex: Sex;
  ageGroup: AgeGroup;
  system: SystemId;
  /** Path relative to the assets base, e.g. 'male/young/skeleton.glb'. */
  file: string;
  /** The age in years the body is modelled on. */
  representsAge: number;
  /**
   * The age group whose body this one was reshaped from, to the proportions of children of `representsAge`; a missing key
   * means it was made from its own sources. What size and proportion do not show is still that body's: its teeth, for one.
   */
  reshapedFrom?: AgeGroup;
};

export type CatalogData = {
  version: 1;
  parts: BodyPart[];
  groups: BodyGroup[];
  models: ModelInfo[];
};
