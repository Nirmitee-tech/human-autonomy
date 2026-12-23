/** FMA IDs of commonly used groups: the skeleton's, the skin layer's two roots, the muscles layer's root and the organs layer's root and groups, the arteries and veins layers' roots and subtrees, and the nervous and lymphatic layers' roots and groups. */
export const Groups = {
  skeleton: 'FMA23881',
  axialSkeleton: 'FMA71221',
  appendicularSkeleton: 'FMA71222',
  skull: 'FMA46565',
  vertebralColumn: 'FMA13478',
  ribCage: 'FMA7480',
  sternum: 'FMA7485',
  teeth: 'FMA75152',
  rightUpperLimb: 'FMA24160',
  leftUpperLimb: 'FMA24161',
  rightLowerLimb: 'FMA24169',
  leftLowerLimb: 'FMA24170',
  rightHand: 'FMA24167',
  leftHand: 'FMA24168',
  rightFoot: 'FMA24224',
  leftFoot: 'FMA24225',
  /** Skin: the skin of the head, neck, trunk and limbs, and the genital skin. */
  skin: 'FMA7163',
  /** Hair: hair of head and pubic hair. */
  hair: 'FMA53667',
  /** Musculature: every part of the muscles layer (muscles, their heads and parts, and tendons). */
  musculature: 'FMA32558',
  /** Organ: every part of the organs layer. */
  organs: 'FMA67498',
  heart: 'FMA7088',
  brain: 'FMA50801',
  respiratorySystem: 'FMA7158',
  rightLung: 'FMA7309',
  leftLung: 'FMA7310',
  alimentarySystem: 'FMA7152',
  liver: 'FMA7197',
  urinarySystem: 'FMA7159',
  genitalSystem: 'FMA7160',
  visualSystem: 'FMA7191',
  endocrineSystem: 'FMA9668',
  /** Arterial tree organ: every part of the arteries layer. */
  arteries: 'FMA45840',
  systemicArterialTree: 'FMA49894',
  pulmonaryArterialTree: 'FMA45842',
  /** Venous tree organ: every part of the veins layer. */
  veins: 'FMA14284',
  systemicVenousTree: 'FMA49895',
  pulmonaryVenousTree: 'FMA49907',
  portalVein: 'FMA66645',
  /** Nervous system: every part of the nervous layer (the brain is in the organs layer). */
  nervousSystem: 'FMA7157',
  spinalCord: 'FMA7647',
  cranialNerves: 'FMA63820',
  spinalNerves: 'FMA55653',
  autonomicNervousSystem: 'FMA9905',
  /** Lymphatic system: every part of the lymphatic layer (the spleen and thymus are in the organs layer). */
  lymphaticSystem: 'FMA7162',
  lymphaticVessels: 'FMA63815',
  lymphNodes: 'FMA228653',
} as const;
