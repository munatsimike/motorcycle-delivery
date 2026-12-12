import assert from 'node:assert/strict';
import test from 'node:test';
import { addressAvatarColor } from './addressAvatarColor.ts';

test('saved address colour is stable across reads and independent of contact name', () => {
  const id = 'address-123';
  assert.equal(addressAvatarColor(id), addressAvatarColor(id));
  assert.equal(addressAvatarColor(id), addressAvatarColor(` ${id} `));
});

test('eight distinct colours all meet 4.5:1 contrast against white', () => {
  const colours = new Set(Array.from({ length: 200 }, (_, i) => addressAvatarColor(`address-${i}`)));
  assert.equal(colours.size, 8);
  for (const colour of colours) {
    const channels = [1, 3, 5].map(i => parseInt(colour.slice(i, i + 2), 16) / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    assert.ok(1.05 / (luminance + 0.05) >= 4.5, colour);
  }
});
