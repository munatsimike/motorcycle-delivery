export type PhotoPoint = { x: number; y: number };
export type PhotoTransform = PhotoPoint & { scale: number };
export type PhotoBounds = { width: number; height: number; imageWidth: number; imageHeight: number };

export const initialPhotoTransform: PhotoTransform = { scale: 1, x: 0, y: 0 };
export const maxPhotoScale = 4;

export function clampPhotoTransform(value: PhotoTransform, bounds: PhotoBounds): PhotoTransform {
  const scale = Math.max(1, Math.min(maxPhotoScale, value.scale));
  if (scale === 1) return initialPhotoTransform;
  const maxX = Math.max(0, (bounds.imageWidth * scale - bounds.width) / 2);
  const maxY = Math.max(0, (bounds.imageHeight * scale - bounds.height) / 2);
  return { scale, x: Math.max(-maxX, Math.min(maxX, value.x)), y: Math.max(-maxY, Math.min(maxY, value.y)) };
}

// Keep the image point underneath the pinch centre (or double tap) stationary.
export function zoomPhoto(value: PhotoTransform, scale: number, from: PhotoPoint, to: PhotoPoint, bounds: PhotoBounds): PhotoTransform {
  const nextScale = Math.max(1, Math.min(maxPhotoScale, scale));
  const ratio = nextScale / value.scale;
  return clampPhotoTransform({ scale: nextScale, x: to.x - (from.x - value.x) * ratio, y: to.y - (from.y - value.y) * ratio }, bounds);
}

export function photoDistance(a: PhotoPoint, b: PhotoPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function photoMidpoint(a: PhotoPoint, b: PhotoPoint): PhotoPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
