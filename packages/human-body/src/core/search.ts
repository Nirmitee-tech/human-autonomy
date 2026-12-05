import type { BodyPart } from './types';

export function tokenize(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export interface SearchIndex {
  search(query: string, limit?: number): BodyPart[];
}

interface Entry {
  part: BodyPart;
  nameNorm: string;
  nameTokens: string[];
  synTokens: string[][];
}

const matchesAll = (qTokens: string[], words: string[]) =>
  qTokens.every((q) => words.some((w) => w.startsWith(q)));

export function createSearchIndex(parts: BodyPart[]): SearchIndex {
  const entries: Entry[] = parts.map((part) => {
    const nameTokens = tokenize(part.name);
    return {
      part,
      nameNorm: nameTokens.join(' '),
      nameTokens,
      synTokens: (part.synonyms ?? []).map(tokenize),
    };
  });

  return {
    search(query, limit = 20) {
      const qTokens = tokenize(query);
      if (qTokens.length === 0) return [];
      const qNorm = qTokens.join(' ');
      const hits: { part: BodyPart; rank: number }[] = [];
      for (const e of entries) {
        let rank: number;
        if (e.nameNorm === qNorm) rank = 0;
        else if (e.nameNorm.startsWith(qNorm)) rank = 1;
        else if (matchesAll(qTokens, e.nameTokens)) rank = 2;
        else if (e.synTokens.some((s) => matchesAll(qTokens, s))) rank = 3;
        else continue;
        hits.push({ part: e.part, rank });
      }
      hits.sort(
        (a, b) =>
          a.rank - b.rank ||
          a.part.name.length - b.part.name.length ||
          (a.part.name < b.part.name ? -1 : a.part.name > b.part.name ? 1 : 0),
      );
      return hits.slice(0, Math.max(0, limit)).map((h) => h.part);
    },
  };
}
