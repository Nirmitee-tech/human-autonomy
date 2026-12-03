/** Rewrites every relative import under `dir` to name its file; returns what it changed. */
export function fullySpecifyImports(dir: string): Promise<{ file: string; specifiers: string[] }[]>;
