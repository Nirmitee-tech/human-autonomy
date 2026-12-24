import type { ModelInfo } from '../core/types';
import { HumanBodyError } from '../core/validate';
import { stableKey } from './content';

export const issueKey = (e: HumanBodyError) => `${e.code} ${stableKey(e.details)}`;

/** Issues whose key was not in the previous computation (each reported once), plus this computation's keys. */
export function freshIssues(previous: ReadonlySet<string>, issues: HumanBodyError[]): { fresh: HumanBodyError[]; keys: Set<string> } {
  const keys = new Set<string>();
  const fresh: HumanBodyError[] = [];
  for (const issue of issues) {
    const key = issueKey(issue);
    if (keys.has(key)) continue;
    keys.add(key);
    if (!previous.has(key)) fresh.push(issue);
  }
  return { fresh, keys };
}

export const unknownIdIssue = (id: string) =>
  new HumanBodyError('unknown-id', `Unknown part or group ID ${JSON.stringify(id)}.`, { id });

export function loadFailedIssue(m: ModelInfo, url: string, cause: unknown) {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new HumanBodyError('model-load-failed', `Could not load the ${m.system} model (sex '${m.sex}', age group '${m.ageGroup}') from ${url}: ${reason}`, {
    sex: m.sex,
    ageGroup: m.ageGroup,
    system: m.system,
    url,
  });
}
