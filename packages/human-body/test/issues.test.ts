import { describe, expect, test } from 'vitest';
import { HumanBodyError } from '../src/core/validate';
import { stableKey } from '../src/scene/content';
import { freshIssues, issueKey } from '../src/scene/issues';

const err = (code: HumanBodyError['code'], details: Record<string, unknown>) => new HumanBodyError(code, 'm', details);

describe('stableKey', () => {
  test('ignores object key order, keeps array order', () => {
    expect(stableKey({ a: 1, b: { c: 2, d: 3 } })).toBe(stableKey({ b: { d: 3, c: 2 }, a: 1 }));
    expect(stableKey(['a', 'b'])).not.toBe(stableKey(['b', 'a']));
  });
  test('handles undefined, bigint and cycles without throwing', () => {
    expect(stableKey(undefined)).toBe(stableKey(undefined));
    expect(stableKey(undefined)).not.toBe(stableKey(null));
    expect(stableKey({ n: 1n })).toBe(stableKey({ n: 1n }));
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => stableKey(cyclic)).not.toThrow();
  });
});

describe('freshIssues', () => {
  test('reports only issues not in the previous computation', () => {
    const first = freshIssues(new Set(), [err('unknown-id', { id: 'x' })]);
    expect(first.fresh.map((e) => e.details)).toEqual([{ id: 'x' }]);
    const second = freshIssues(first.keys, [err('unknown-id', { id: 'x' }), err('unknown-id', { id: 'y' })]);
    expect(second.fresh.map((e) => e.details)).toEqual([{ id: 'y' }]);
    const third = freshIssues(second.keys, [err('unknown-id', { id: 'y' })]);
    expect(third.fresh).toEqual([]);
    // x went away and came back: reported again
    expect(freshIssues(third.keys, [err('unknown-id', { id: 'x' })]).fresh).toHaveLength(1);
  });
  test('duplicates within one computation are reported once', () =>
    expect(freshIssues(new Set(), [err('unknown-id', { id: 'x' }), err('unknown-id', { id: 'x' })]).fresh).toHaveLength(1));
  test('the same missing layer in two age groups is two issues', () =>
    expect(freshIssues(new Set(), ['baby', 'kid'].map((ageGroup) => err('model-unavailable', { sex: 'male', ageGroup, system: 'skin' }))).fresh).toHaveLength(2));
  test('key = code + details', () => {
    expect(issueKey(err('unknown-id', { id: 'x' }))).not.toBe(issueKey(err('unknown-sex', { id: 'x' })));
    expect(issueKey(err('model-unavailable', { sex: 'female', system: 'skeleton' }))).toBe(
      issueKey(err('model-unavailable', { system: 'skeleton', sex: 'female' })),
    );
  });
});
