/** A typed hint with the surrounding spaces removed. Blank text stays hidden. */
export function visibleStopHint(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  return text ? text : null;
}
