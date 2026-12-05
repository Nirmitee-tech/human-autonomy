/** Rewrites every relative import in the `.js` and `.d.ts` files under `dir` to name its file; returns what it changed. */
export function fullySpecifyImports(dir: string): Promise<{ file: string; specifiers: string[] }[]>;
