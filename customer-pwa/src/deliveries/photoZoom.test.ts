import assert from 'node:assert/strict';
import test from 'node:test';
import { clampPhotoTransform, initialPhotoTransform, photoDistance, photoMidpoint, zoomPhoto } from './photoZoom.ts';
const bounds = { width: 320, height: 480, imageWidth: 320, imageHeight: 240 };
const center = { x: 0, y: 0 };
test('zoom resets to the original fitted photo', () => {
  assert.deepEqual(zoomPhoto({ scale: 3, x: 50, y: 70 }, 1, center, center, bounds), initialPhotoTransform);
});
test('pinch scale is bounded between one and four', () => {
  assert.equal(zoomPhoto(initialPhotoTransform, 20, center, center, bounds).scale, 4);
  assert.equal(zoomPhoto(initialPhotoTransform, .1, center, center, bounds).scale, 1);
});
test('drag is bounded to the enlarged image', () => {
  assert.deepEqual(clampPhotoTransform({ scale: 3, x: -900, y: 900 }, bounds), { scale: 3, x: -320, y: 120 });
});
test('an image shorter than the stage remains centered vertically', () => {
  assert.deepEqual(clampPhotoTransform({ scale: 1.5, x: 10, y: 100 }, bounds), { scale: 1.5, x: 10, y: 0 });
});
test('zoom anchors to the tapped point when bounds allow', () => {
  assert.deepEqual(zoomPhoto(initialPhotoTransform, 3, { x: 30, y: 20 }, { x: 30, y: 20 }, bounds), { scale: 3, x: -60, y: -40 });
});
test('moving pinch midpoint pans the image', () => {
  assert.deepEqual(zoomPhoto({ scale: 3, x: 0, y: 0 }, 3, center, { x: 40, y: -30 }, bounds), { scale: 3, x: 40, y: -30 });
});
test('pinch distance and midpoint are measured in screen coordinates', () => {
  assert.equal(photoDistance(center, { x: 3, y: 4 }), 5);
  assert.deepEqual(photoMidpoint(center, { x: 30, y: 40 }), { x: 15, y: 20 });
});
