// Development-only warnings. Bundlers (webpack, Vite, Metro) replace `process.env.NODE_ENV`; where nothing
// defines `process` (an unbundled browser page) the lookup throws, and warnings stay off.
declare const process: { env: { NODE_ENV?: string } };

const PREFIX = '[@nirmitee/human-body]';

/** Logs `message` with console.warn, except in production builds. */
export function devWarn(message: string): void {
  let dev = false;
  try {
    dev = process.env.NODE_ENV !== 'production';
  } catch {
    // no `process`: not a development build
  }
  if (dev) console.warn(`${PREFIX} ${message}`);
}

/** A value as it would appear in source code, for messages: strings quoted, anything else as String() gives it. */
export const shownValue = (value: unknown): string => (typeof value === 'string' ? JSON.stringify(value) : String(value));
