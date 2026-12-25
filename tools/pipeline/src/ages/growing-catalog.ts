// The catalog's side of the bones a child has in pieces (growing.ts): the pieces as parts of their own, beside the bone they
// will be, and which bodies have which.
import type { AgeGroup, BodyPart, PartModel } from '../../../../packages/human-body/src/core/types.js';
import { DRAWN_MODEL } from '../drawn/prepare.js';
import type { CatalogPartRow, PartText } from '../layer-catalog.js';
import { CARTILAGE_IN, FONTANELLE, GROWING, type Piece } from './growing.js';

const ALL: readonly AgeGroup[] = ['baby', 'kid', 'young', 'old'];
const BY_WHOLE = new Map(GROWING.map((g) => [g.whole, g]));
const PIECES = new Map<string, { piece: Piece; whole?: string; groups: readonly AgeGroup[] }>([
  ...GROWING.flatMap((g) => g.pieces.map((piece) => [piece.id, { piece, whole: g.whole, groups: g.groups }] as const)),
  [FONTANELLE.id, { piece: FONTANELLE, groups: ['baby'] }],
]);
/** The bone the soft spot is listed after: the frontal. */
const FRONTAL = 'FMA52734';

/** The skeleton's rows with each bone's pieces after it, in its group. */
export function withPieces(rows: readonly CatalogPartRow[]): CatalogPartRow[] {
  const as = (piece: Piece, of: CatalogPartRow): CatalogPartRow => ({
    id: piece.id, name: piece.name, kind: piece.kind, side: piece.side, region: of.region, groupId: of.groupId, maleMeshIds: of.maleMeshIds,
    ...(of.variant ? { variant: true } : {}),
  });
  return rows.flatMap((r) => [r, ...(BY_WHOLE.get(r.id)?.pieces ?? []).map((p) => as(p, r)), ...(r.id === FRONTAL ? [as(FONTANELLE, r)] : [])]);
}

/** Her models, with each piece's: the whole bone's. */
export function modelsWithPieces(female: ReadonlyMap<string, PartModel>): Map<string, PartModel> {
  const models = new Map(female);
  for (const [id, { whole }] of PIECES) {
    const model = female.get(whole ?? FRONTAL);
    if (model) models.set(id, model);
  }
  return models;
}

/** A piece's own text; undefined for any other part. */
export function pieceText(id: string): PartText | undefined {
  const found = PIECES.get(id);
  return found && { description: found.piece.description, synonyms: [] };
}

/** The part with the marks of a growing body: which bodies have it, what it is a piece of, where it is still cartilage. */
export function markGrowing(part: BodyPart): BodyPart {
  const found = PIECES.get(part.id);
  const inPieces = BY_WHOLE.get(part.id)?.groups;
  const cartilageIn = CARTILAGE_IN.get(part.id);
  if (found) {
    const model = (m: PartModel): PartModel =>
      found.whole ? { ...m, method: 'divided' } : { ...DRAWN_MODEL, sourceIds: [`drawn:${found.piece.name.toLowerCase().replaceAll(' ', '-')}`] };
    const models = Object.fromEntries(Object.entries(part.models).map(([sex, m]) => [sex, model(m)]));
    return { ...part, models, ageGroups: [...found.groups], ...(found.whole ? { partOf: found.whole } : {}) };
  }
  if (inPieces) return { ...part, ageGroups: ALL.filter((g) => !inPieces.includes(g)) };
  return cartilageIn ? { ...part, cartilageIn: [...cartilageIn] } : part;
}
