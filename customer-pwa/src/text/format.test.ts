import assert from 'node:assert/strict';
import test from 'node:test';
import { addressTextForSave, formatManualAddress, formatMotorcycleText, formatPersonName, formatStopHint, hasGivenNameAndSurname } from './format.ts';

test('rejects a single-word name and accepts multi-part names', () => {
  assert.equal(hasGivenNameAndSurname('Tariro'), false);
  assert.equal(hasGivenNameAndSurname('  Michael   Munatsi  '), true);
  assert.equal(hasGivenNameAndSurname('Mary Ann Smith'), true);
  assert.equal(hasGivenNameAndSurname("Mary-Ann O'Connor"), true);
  assert.equal(hasGivenNameAndSurname('Jo Lee'), true);
  assert.equal(hasGivenNameAndSurname('John 2'), false);
});

test('formats names and manual places without corrupting punctuation or abbreviations', () => {
  assert.equal(formatPersonName('michael munatsi'), 'Michael Munatsi');
  assert.equal(formatPersonName('JOHN DOE'), 'John Doe');
  assert.equal(formatPersonName('mary ann smith'), 'Mary Ann Smith');
  assert.equal(formatPersonName("o'connor mcdonald"), "O'Connor McDonald");
  assert.equal(formatManualAddress('borrowdale west'), 'Borrowdale West');
  assert.equal(formatManualAddress('12 samora machel, cbd, harare'), '12 Samora Machel, CBD, Harare');
  assert.equal(formatManualAddress("mcdonald road, borrowdale west"), 'McDonald Road, Borrowdale West');
});

test('title-cases motorcycle details and keeps acronyms, model codes, and plates out of that formatting', () => {
  assert.equal(formatMotorcycleText('HYNDAI BINGO'), 'Hyndai Bingo');
  assert.equal(formatMotorcycleText('HYNDAl BINGO'), 'Hyndal Bingo');
  assert.equal(formatMotorcycleText('honda ace'), 'Honda Ace');
  assert.equal(formatMotorcycleText('BLACK'), 'Black');
  assert.equal(formatMotorcycleText('white'), 'White');
  assert.equal(formatMotorcycleText('tvs apache'), 'TVS Apache');
  assert.equal(formatMotorcycleText('bmw g310'), 'BMW G310');
  assert.equal(formatMotorcycleText('honda cb125'), 'Honda CB125');
  assert.equal(formatMotorcycleText('cb'), 'CB');
  assert.equal(formatMotorcycleText('xl'), 'XL');
  assert.equal(formatMotorcycleText(''), '');
  assert.equal(formatMotorcycleText('   '), '');
});

test('uses sentence case for hints and keeps acronyms, numbers, and reference codes', () => {
  assert.equal(formatStopHint('NEXT TO THE PARK'), 'Next to the park');
  assert.equal(formatStopHint('opposite OK SUPERMARKET'), 'Opposite OK supermarket');
  assert.equal(formatStopHint('next to the cbd'), 'Next to the CBD');
  assert.equal(formatStopHint('gate b12'), 'Gate B12');
  assert.equal(formatStopHint('shop 4'), 'Shop 4');
  assert.equal(formatStopHint('  Blue gate  '), 'Blue gate');
  assert.equal(formatStopHint('NeXt To THE park'), 'Next to the park');
  assert.equal(formatStopHint(''), '');
  assert.equal(formatStopHint('   '), '');
});

test('keeps an autocomplete address and formats only manual entry', () => {
  const selected = '12 Samora Machel Avenue, Borrowdale, Harare';
  assert.equal(addressTextForSave(selected, 'GOOGLE_PLACES'), selected);
  assert.equal(addressTextForSave('  borrowdale   west ', null), 'Borrowdale West');
  assert.equal(addressTextForSave('PO Box 12, Harare', 'DEVICE_GEOCODER'), 'PO Box 12, Harare');
});
