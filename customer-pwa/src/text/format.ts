const NAME_WORD = /^[\p{L}]+(?:['’-][\p{L}]+)*$/u;
const PLACE_ABBREVIATION = /^(?=.*\p{L})[\p{Lu}\d]{2,4}$/u;
const ADDRESS_ABBREVIATIONS = new Set(['CBD', 'PO', 'NW', 'NE', 'SW', 'SE']);
/** Brands written as acronyms. Ordinary words such as Ace and Black stay in title case. */
const MOTORCYCLE_ACRONYMS = new Set(['BMW', 'KYMCO', 'KTM', 'SYM', 'TVS']);
/** Letter-only model codes. A digit in the token is recognised separately. */
const MODEL_TOKENS = new Set(['BM', 'CB', 'CBR', 'CG', 'XL', 'XR', 'YBR']);
const HINT_ACRONYMS = new Set([...ADDRESS_ABBREVIATIONS, ...MOTORCYCLE_ACRONYMS, 'OK']);
const MODEL_CODE = /^(?=.*\d)(?=.*\p{L})[\p{L}\d-]+$/u;

export function collapseSpaces(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function hasGivenNameAndSurname(value: string): boolean {
  const words = collapseSpaces(value).split(' ').filter(Boolean);
  return words.length >= 2 && words.every((word) => NAME_WORD.test(word));
}

export function formatPersonName(value: string): string {
  return collapseSpaces(value).split(' ').filter(Boolean).map(formatNameWord).join(' ');
}

/** Title case for a motorcycle make, model, or colour. Registration numbers stay untouched by callers. */
export function formatMotorcycleText(value: string): string {
  return collapseSpaces(value).split(' ').filter(Boolean).map(formatMotorcycleWord).join(' ');
}

/** Sentence case for a pickup or drop-off hint. Blank text stays blank. */
export function formatStopHint(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  let capitalised = false;
  return trimmed.replace(/[^\s]+/g, (word) => {
    const formatted = formatHintWord(word);
    if (capitalised) return formatted;
    const core = hintCore(word);
    if (HINT_ACRONYMS.has(core.toLocaleUpperCase()) || MODEL_CODE.test(core) || /^\d+$/.test(core)) {
      if (/\p{L}/u.test(formatted)) capitalised = true;
      return formatted;
    }
    if (!/\p{L}/u.test(formatted)) return formatted;
    capitalised = true;
    return capitaliseFirstLetter(formatted);
  });
}

export function formatManualAddress(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .split(',')
    .map((part) => part.trim().split(' ').filter(Boolean).map(formatPlaceWord).join(' '))
    .filter(Boolean)
    .join(', ');
}

export function addressTextForSave(
  address: string,
  coordinateSource: 'GOOGLE_PLACES' | 'DEVICE_GEOCODER' | null,
): string {
  const collapsed = collapseSpaces(address);
  if (coordinateSource) return collapsed;
  return formatManualAddress(collapsed);
}

function formatPlaceWord(word: string): string {
  const abbreviation = word.toLocaleUpperCase();
  if (ADDRESS_ABBREVIATIONS.has(abbreviation)) return abbreviation;
  if (PLACE_ABBREVIATION.test(word)) return word;
  const leadingNumber = /^(\d+)([\p{L}'’-].*)$/u.exec(word);
  if (leadingNumber) {
    const suffix = leadingNumber[2] ?? '';
    if (PLACE_ABBREVIATION.test(suffix)) return `${leadingNumber[1]}${suffix}`;
    return `${leadingNumber[1]}${formatNameWord(suffix)}`;
  }
  if (/^\d/.test(word)) return word;
  return formatNameWord(word);
}

function formatNameWord(word: string): string {
  if (/^mc[\p{L}]/iu.test(word) && word.length > 3) {
    const rest = word.slice(2);
    return `Mc${rest.charAt(0).toLocaleUpperCase()}${rest.slice(1).toLocaleLowerCase()}`;
  }
  return word.split(/([-’'])/).map((part) => {
    if (part === '-' || part === "'" || part === '’' || part.length === 0) return part;
    return part.charAt(0).toLocaleUpperCase() + part.slice(1).toLocaleLowerCase();
  }).join('');
}

function formatMotorcycleWord(word: string): string {
  const acronym = word.toLocaleUpperCase();
  if (MOTORCYCLE_ACRONYMS.has(acronym) || MODEL_TOKENS.has(acronym)) return acronym;
  if (MODEL_CODE.test(word)) return acronym;
  return formatNameWord(word);
}

function formatHintWord(word: string): string {
  const { lead, core, tail } = splitAffix(word);
  if (!core) return word;
  const acronym = core.toLocaleUpperCase();
  if (HINT_ACRONYMS.has(acronym) && /^[\p{L}]+$/u.test(core)) return `${lead}${acronym}${tail}`;
  if (MODEL_CODE.test(core) || /^\d+$/.test(core)) return `${lead}${/^\d+$/.test(core) ? core : acronym}${tail}`;
  return `${lead}${core.toLocaleLowerCase()}${tail}`;
}

function hintCore(word: string): string {
  return splitAffix(word).core;
}

function splitAffix(word: string): { lead: string; core: string; tail: string } {
  const match = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(word);
  return { lead: match?.[1] ?? '', core: match?.[2] ?? word, tail: match?.[3] ?? '' };
}

function capitaliseFirstLetter(word: string): string {
  const characters = Array.from(word);
  const index = characters.findIndex((character) => /\p{L}/u.test(character));
  if (index < 0) return word;
  characters[index] = characters[index]?.toLocaleUpperCase() ?? '';
  return characters.join('');
}
