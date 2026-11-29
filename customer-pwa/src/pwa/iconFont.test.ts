import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const hostedIcons = ['call'];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.tsx') || entry.name.endsWith('.css') ? [path] : [];
  });
}

test('the call icon is self-hosted and no other Material Symbol is used', () => {
  const css = readFileSync(join(root, 'src/styles/app.css'), 'utf8');
  const font = join(root, 'src/assets/fonts/material-symbols-outlined-call.woff2');
  assert.equal(css.includes('fonts.googleapis.com'), false);
  assert.equal(css.includes('fonts.gstatic.com'), false);
  assert.equal(css.includes('../assets/fonts/material-symbols-outlined-call.woff2'), true);
  assert.equal(readFileSync(font).subarray(0, 4).toString('ascii'), 'wOF2');
  assert.equal(statSync(font).size < 4_096, true);
  assert.equal(readFileSync(join(root, 'src/assets/fonts/LICENSE'), 'utf8').includes('Apache License'), true);

  const sources = sourceFiles(join(root, 'src')).map((path) => readFileSync(path, 'utf8'));
  const icons = sources.flatMap((source) => [...source.matchAll(/material-symbols-outlined[^>]*>\s*([^<{]+)\s*</g)].map((match) => match[1].trim()));
  const classUses = sources.reduce((count, source) => count + [...source.matchAll(/(?<![\w-])material-symbols-outlined(?![\w-])/g)].length, 0);
  assert.deepEqual(icons, hostedIcons);
  assert.equal(classUses, hostedIcons.length + 1);
});
