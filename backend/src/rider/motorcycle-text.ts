/** Brands written as acronyms. Ordinary words such as Ace and Black stay in title case. */
const MOTORCYCLE_ACRONYMS = new Set(['BMW', 'KYMCO', 'KTM', 'SYM', 'TVS']);
/** Letter-only model codes. A digit in the token is recognised separately. */
const MODEL_TOKENS = new Set(['BM', 'CB', 'CBR', 'CG', 'XL', 'XR', 'YBR']);
const MODEL_CODE = /^(?=.*\d)(?=.*\p{L})[\p{L}\d-]+$/u;

export type MotorcycleTextRow = {
  id: string;
  registrationNumber: string;
  make: string;
  model: string;
  colour: string;
};

export type MotorcycleTextChange = MotorcycleTextRow & {
  nextMake: string;
  nextModel: string;
  nextColour: string;
};

/** Title case for a motorcycle make, model, or colour. Registration numbers are not passed here. */
export function formatMotorcycleText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean).map(formatMotorcycleWord).join(' ');
}

/** Rows whose make, model, or colour would change. Registration numbers are copied and never rewritten. */
export function motorcycleTextChanges(rows: readonly MotorcycleTextRow[]): MotorcycleTextChange[] {
  return rows.flatMap((row) => {
    const nextMake = formatMotorcycleText(row.make);
    const nextModel = formatMotorcycleText(row.model);
    const nextColour = formatMotorcycleText(row.colour);
    if (nextMake === row.make && nextModel === row.model && nextColour === row.colour) return [];
    if (nextMake.length > 80 || nextModel.length > 80 || nextColour.length > 40) {
      throw new Error(`Formatted motorcycle text is too long for ${row.id}`);
    }
    return [{ ...row, nextMake, nextModel, nextColour }];
  });
}

/** Keeps the first stored original so a second run cannot replace it with the formatted text. */
export const MOTORCYCLE_TEXT_SNAPSHOT_SQL = `
INSERT INTO "motorcycle_text_snapshots" ("motorcycle_id", "previous_make", "previous_model", "previous_colour", "captured_at")
VALUES ($1, $2, $3, $4, NOW())
ON CONFLICT ("motorcycle_id") DO NOTHING
`;

/** Updates only the three text columns, and only when they still match the previewed values. */
export const MOTORCYCLE_TEXT_UPDATE_SQL = `
UPDATE "motorcycles"
SET "make" = $2, "model" = $3, "colour" = $4
WHERE "id" = $1 AND "make" = $5 AND "model" = $6 AND "colour" = $7
`;

export const MOTORCYCLE_TEXT_RESTORE_SQL = `
UPDATE "motorcycles" AS motorcycle
SET "make" = snapshot."previous_make",
    "model" = snapshot."previous_model",
    "colour" = snapshot."previous_colour"
FROM "motorcycle_text_snapshots" AS snapshot
WHERE motorcycle."id" = snapshot."motorcycle_id"
  AND (
    motorcycle."make" IS DISTINCT FROM snapshot."previous_make"
    OR motorcycle."model" IS DISTINCT FROM snapshot."previous_model"
    OR motorcycle."colour" IS DISTINCT FROM snapshot."previous_colour"
  )
`;

function formatMotorcycleWord(word: string): string {
  const acronym = word.toLocaleUpperCase();
  if (MOTORCYCLE_ACRONYMS.has(acronym) || MODEL_TOKENS.has(acronym)) return acronym;
  if (MODEL_CODE.test(word)) return acronym;
  return titleWord(word);
}

function titleWord(word: string): string {
  if (/^mc[\p{L}]/iu.test(word) && word.length > 3) {
    const rest = word.slice(2);
    return `Mc${rest.charAt(0).toLocaleUpperCase()}${rest.slice(1).toLocaleLowerCase()}`;
  }
  return word.split(/([-’'])/).map((part) => {
    if (part === '-' || part === "'" || part === '’' || part.length === 0) return part;
    return part.charAt(0).toLocaleUpperCase() + part.slice(1).toLocaleLowerCase();
  }).join('');
}
