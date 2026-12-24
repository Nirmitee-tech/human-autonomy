import { AGE_GROUPS } from './age-groups';
import type { Catalog } from './catalog';
import type { ModelInfo, SystemId } from './types';

export type IssueCode =
  | 'unknown-sex'
  | 'unknown-age-group'
  | 'unknown-system'
  | 'model-unavailable'
  | 'unknown-id'
  | 'model-load-failed';

export class HumanBodyError extends Error {
  code: IssueCode;
  details: Record<string, unknown>;
  constructor(code: IssueCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'HumanBodyError';
    this.code = code;
    this.details = details;
  }
}

const SEXES: readonly string[] = ['male', 'female'];
/** Every valid system name, in display order. */
export const SYSTEM_IDS: readonly SystemId[] = ['skeleton', 'skin', 'muscles', 'organs', 'arteries', 'veins', 'nervous', 'lymphatic'];

export function validateProps(
  p: { sex: unknown; ageGroup?: unknown; systems?: unknown },
  catalog: Catalog,
): { issues: HumanBodyError[]; toLoad: ModelInfo[] } {
  const issues: HumanBodyError[] = [];
  const toLoad: ModelInfo[] = [];

  const sexOk = typeof p.sex === 'string' && SEXES.includes(p.sex);
  if (!sexOk) {
    issues.push(new HumanBodyError('unknown-sex', `Unknown sex ${JSON.stringify(p.sex)}; expected 'male' or 'female'.`, { sex: p.sex }));
  }

  const known = AGE_GROUPS.some((g) => g.id === p.ageGroup);
  const ageGroup = known ? p.ageGroup : 'young';
  if (!known && p.ageGroup !== undefined) {
    const expected = AGE_GROUPS.map((g) => `'${g.id}'`).join(', ');
    issues.push(
      new HumanBodyError('unknown-age-group', `Unknown age group ${JSON.stringify(p.ageGroup)}; expected one of ${expected}. Showing 'young'.`, {
        ageGroup: p.ageGroup,
      }),
    );
  }

  let systems: string[];
  if (p.systems === undefined) systems = ['skeleton'];
  else if (Array.isArray(p.systems)) systems = [...new Set(p.systems as string[])];
  else {
    issues.push(new HumanBodyError('unknown-system', 'systems must be an array of system names.', { systems: p.systems }));
    systems = ['skeleton'];
  }

  const models = catalog.getAvailableModels();
  for (const system of systems) {
    if (typeof system !== 'string' || !(SYSTEM_IDS as readonly string[]).includes(system)) {
      issues.push(new HumanBodyError('unknown-system', `Unknown system ${JSON.stringify(system)}.`, { system }));
      continue;
    }
    if (!sexOk) continue;
    const model = models.find((m) => m.sex === p.sex && m.ageGroup === ageGroup && m.system === system);
    if (model) toLoad.push(model);
    else {
      issues.push(
        new HumanBodyError('model-unavailable', `No ${system} model is available yet for sex '${p.sex as string}', age group '${ageGroup as string}'.`, {
          sex: p.sex,
          ageGroup,
          system,
        }),
      );
    }
  }
  return { issues, toLoad };
}
