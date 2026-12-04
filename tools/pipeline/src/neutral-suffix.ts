/**
 * A split piece keyed `<partId>~neutral` is a neutral variant of that part (spec §9.5a): its own entry in the GLB
 * part table, after every real part, and never a catalog part. The renderer draws it, as the part, only while
 * `showGenitals` is off, covering where the hidden sensitive parts would be.
 *
 * In a module of its own, with no imports: the skin split takes it from here, so the skin's geometry code does not
 * depend on layer-rules.ts (which re-exports it).
 */
export const NEUTRAL_SUFFIX = '~neutral';
