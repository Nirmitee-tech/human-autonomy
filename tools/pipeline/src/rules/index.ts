// The registry: the rules that generate each layer (spec §9.3). It lives here, not in layer-rules.ts, so that
// layer-rules.ts imports no rules module: a rules module can then take runtime helpers from layer-rules.ts without
// an import cycle, whichever of the two loads first.
import type { GeneratedLayerId, LayerRules } from '../layer-rules.js';
import { lymphaticRules } from './lymphatic.js';
import { musclesRules } from './muscles.js';
import { nervousRules } from './nervous.js';
import { organsRules } from './organs.js';
import { skinRules } from './skin.js';
import { arteriesRules, veinsRules } from './vessels.js';

/** The rules of each generated layer. */
export const LAYER_RULES: Partial<Record<GeneratedLayerId, LayerRules>> = {
  skin: skinRules,
  muscles: musclesRules,
  organs: organsRules,
  arteries: arteriesRules,
  veins: veinsRules,
  nervous: nervousRules,
  lymphatic: lymphaticRules,
};
