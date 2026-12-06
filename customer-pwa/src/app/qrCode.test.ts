import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { CUSTOMER_APP_URL } from './mobileAccess.ts';
import { qrMatrix } from './qrCode.ts';

test('the customer address is a locally generated QR symbol', () => {
  const matrix = qrMatrix(CUSTOMER_APP_URL);
  assert.equal(matrix.length, 25);
  assert.equal(matrix.every((row) => row.length === 25), true);
  assert.equal(matrix[0]?.[0], true);
  assert.equal(matrix[0]?.[18], true);
  assert.equal(matrix[18]?.[0], true);
  const bits = matrix.map((row) => row.map((cell) => (cell ? '1' : '0')).join('')).join('');
  assert.equal(createHash('sha256').update(bits).digest('hex'), '6b59ebe18eb304df414a667c6f0aa21f5289d55e2db63e565e7f6a24ecce7df1');
});
