import type { AgeGroup, BodyPart } from './types';

const group = (id: AgeGroup, from: number, to: number) => Object.freeze({ id, ages: Object.freeze([from, to] as const) });

/** The age groups, youngest first, each with its first and last age in whole years (`old` has no last age). */
export const AGE_GROUPS: readonly { readonly id: AgeGroup; readonly ages: readonly [number, number] }[] = Object.freeze([
  group('baby', 0, 2),
  group('kid', 3, 12),
  group('young', 13, 59),
  group('old', 60, Infinity),
]);

/** The group a person of `age` years (12.5 counts as 12) belongs to; undefined when `age` is not a number from 0 up. */
export function ageGroupOf(age: number): AgeGroup | undefined {
  if (typeof age !== 'number' || !Number.isFinite(age) || age < 0) return undefined;
  const years = Math.floor(age);
  return AGE_GROUPS.find(({ ages: [from, to] }) => years >= from && years <= to)?.id;
}

/** Whether an age group's body has a part: the baby and the kid have no `adultOnly` part, and the baby no teeth. */
export function partInAgeGroup(part: BodyPart, ageGroup: AgeGroup): boolean {
  if (ageGroup !== 'baby' && ageGroup !== 'kid') return true;
  return !part.adultOnly && !(ageGroup === 'baby' && part.kind === 'tooth');
}
