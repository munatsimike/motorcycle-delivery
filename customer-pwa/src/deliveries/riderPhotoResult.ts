export function riderPhotoResult(input: {
  active: boolean;
  request: number;
  current: number;
  url: string | null;
}): { show: string | null; release: string | null; failed: boolean } {
  if (!input.active || input.request !== input.current) {
    return { show: null, release: input.url, failed: false };
  }
  return { show: input.url, release: null, failed: input.url === null };
}
