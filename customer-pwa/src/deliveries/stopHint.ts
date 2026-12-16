import { formatStopHint } from '../text/format.ts';

/** A typed hint in sentence case. Blank text stays hidden, and the stored value is left unchanged. */
export function visibleStopHint(value: string | null | undefined): string | null {
  const text = formatStopHint(value ?? '');
  return text ? text : null;
}
