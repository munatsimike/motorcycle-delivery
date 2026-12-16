/** Brands written as acronyms. Ordinary words such as Ace and Black stay in title case. */
const MOTORCYCLE_ACRONYMS = new Set(['BMW', 'KYMCO', 'KTM', 'SYM', 'TVS']);
const MODEL_CODE = /^(?=.*\d)(?=.*\p{L})[\p{L}\d-]+$/u;

function collapseSpaces(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/** Title case for a motorcycle make, model, or colour. Registration numbers are not passed here. */
export function formatMotorcycleText(value: string): string {
  return collapseSpaces(value).split(' ').filter(Boolean).map(formatMotorcycleWord).join(' ');
}

function formatMotorcycleWord(word: string): string {
  const acronym = word.toLocaleUpperCase();
  if (MOTORCYCLE_ACRONYMS.has(acronym)) return acronym;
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
