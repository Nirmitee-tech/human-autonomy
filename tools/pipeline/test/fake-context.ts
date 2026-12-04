import type { RuleContext } from '../src/layer-rules.js';

/** A RuleContext for rules that ignore it (skin, muscles): any use fails the test that makes it. */
export const fakeRuleContext: RuleContext = {
  centroid(meshId) {
    throw new Error(`fake rule context: centroid(${meshId}) was used`);
  },
  lowest(meshId) {
    throw new Error(`fake rule context: lowest(${meshId}) was used`);
  },
  get landmarks(): never {
    throw new Error('fake rule context: landmarks were used');
  },
};
