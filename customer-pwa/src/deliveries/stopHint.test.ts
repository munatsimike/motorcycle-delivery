import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { visibleStopHint } from './stopHint.ts';

test('blank hints stay hidden and a real hint keeps its text', () => {
  assert.equal(visibleStopHint(null), null);
  assert.equal(visibleStopHint(undefined), null);
  assert.equal(visibleStopHint(''), null);
  assert.equal(visibleStopHint('   '), null);
  assert.equal(visibleStopHint('  Blue gate  '), 'Blue gate');
});

test('hints appear on review and delivery details, not on the home screen or list cards', () => {
  const review = readFileSync(new URL('../pages/BookPage.tsx', import.meta.url), 'utf8');
  const details = readFileSync(new URL('../pages/DeliveryDetailsPage.tsx', import.meta.url), 'utf8');
  const list = readFileSync(new URL('./DeliveryCard.tsx', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../pages/HomePage.tsx', import.meta.url), 'utf8');
  assert.match(review, /book-stop-hint/);
  assert.match(details, /hint=\{delivery\.pickupLandmark\}/);
  assert.match(details, /hint=\{delivery\.dropoffLandmark\}/);
  assert.equal(list.includes('stop-hint') || list.includes('Landmark'), false);
  assert.equal(home.includes('stop-hint') || home.includes('Landmark'), false);
});
