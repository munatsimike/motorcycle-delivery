const ZIMBABWE_MOBILE = /^\+2637\d{8}$/;
const DUTCH_MOBILE = /^\+316\d{8}$/;

export function normalizeRiderPhone(input: string): string {
  const compact = input.trim().replace(/[\s().-]/g, '');
  if (!compact) {
    throw new Error('Enter a valid mobile number.');
  }
  const digits = compact.startsWith('+') ? compact.slice(1) : compact;
  if (!/^\d+$/.test(digits)) {
    throw new Error('Enter a valid mobile number.');
  }
  const dutch = dutchTestE164(digits);
  if (dutch) {
    return dutch;
  }
  let national = digits;
  if (national.startsWith('00')) {
    national = national.slice(2);
  }
  if (national.startsWith('0')) {
    national = `263${national.slice(1)}`;
  } else if (national.length === 9 && national.startsWith('7')) {
    national = `263${national}`;
  }
  if (national.startsWith('2630')) {
    national = `263${national.slice(4)}`;
  }
  const e164 = `+${national}`;
  if (!ZIMBABWE_MOBILE.test(e164)) {
    throw new Error('Enter a valid mobile number.');
  }
  return e164;
}

function dutchTestE164(digits: string): string | null {
  const international = digits.startsWith('003106') && digits.length === 14
    ? `+316${digits.slice(6)}`
    : digits.startsWith('00316') && digits.length === 13
      ? `+316${digits.slice(5)}`
      : /^316\d{8}$/.test(digits)
        ? `+${digits}`
        : /^3106\d{8}$/.test(digits)
          ? `+316${digits.slice(4)}`
          : null;
  if (international && DUTCH_MOBILE.test(international)) {
    return international;
  }
  const national = /^06\d{8}$/.test(digits)
    ? `+316${digits.slice(2)}`
    : /^6\d{8}$/.test(digits)
      ? `+31${digits}`
      : null;
  return national && DUTCH_MOBILE.test(national) ? national : null;
}
