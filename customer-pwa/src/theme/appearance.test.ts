import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appearanceLabel,
  parseAppearanceMode,
  profileSignOutRequest,
  readStoredAppearance,
  resolvedScheme,
  showsWelcomeStatusBar,
  statusBarColor,
  systemBarColor,
  WELCOME_STATUS_BAR,
  writeStoredAppearance,
} from './appearance.ts';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('appearance preference is saved and restored', () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  assert.equal(readStoredAppearance(storage), 'system');
  writeStoredAppearance(storage, 'dark');
  assert.equal(readStoredAppearance(storage), 'dark');
  assert.equal(parseAppearanceMode('nope'), 'system');
});

test('light system bars are white and dark system bars stay dark', () => {
  assert.equal(systemBarColor('light'), '#ffffff');
  assert.equal(systemBarColor('dark'), '#101614');
  assert.equal(statusBarColor('light', false), '#ffffff');
  assert.equal(statusBarColor('dark', false), '#101614');
  assert.equal(statusBarColor('dark', true), '#101614');
  const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  const css = readFileSync(join(root, 'src/styles/app.css'), 'utf8');
  assert.equal(WELCOME_STATUS_BAR, '#f1f7f3');
  assert.match(css, /--welcome-mint:\s*#f1f7f3/);
  assert.equal(statusBarColor('light', true), WELCOME_STATUS_BAR);
  assert.match(html, /content="#ffffff"/);
  assert.match(html, /media="\(prefers-color-scheme: light\)"/);
  assert.match(html, /content="#101614" media="\(prefers-color-scheme: dark\)"/);
  assert.match(html, /welcome \? '#f1f7f3' : '#ffffff'/);
  assert.match(html, /scheme === 'dark' \? '#101614'/);
  assert.match(html, /media'\) === '\(prefers-color-scheme: dark\)'/);
  assert.match(html, /riders\.customer\.session/);
  assert.match(html, /refreshTokenExpiresAt/);
  assert.equal(html.includes('#169B62'), false);
  assert.equal(showsWelcomeStatusBar('/', 'signed-out', false), true);
  assert.equal(showsWelcomeStatusBar('/', 'signed-out', true), true);
  assert.equal(showsWelcomeStatusBar('/', 'loading', false), true);
  assert.equal(showsWelcomeStatusBar('/', 'loading', true), false);
  assert.equal(showsWelcomeStatusBar('/', 'signed-in', false), false);
  assert.equal(showsWelcomeStatusBar('/home', 'signed-out', false), false);
  assert.equal(showsWelcomeStatusBar('/sign-in', 'signed-out', false), false);
  const manifest = readFileSync(join(root, 'vite.config.ts'), 'utf8');
  assert.match(manifest, /theme_color: '#ffffff'/);
  assert.match(manifest, /background_color: '#FFFFFF'/);
  assert.match(manifest, /theme_colors: \[\{ color: '#101614', media: '\(prefers-color-scheme: dark\)' \}\]/);
  assert.match(manifest, /background_colors: \[\{ color: '#101614', media: '\(prefers-color-scheme: dark\)' \}\]/);
  assert.match(manifest, /theme_color: '#101614'/);
  assert.match(manifest, /background_color: '#101614'/);
  const home = css.slice(css.indexOf('.home {'), css.indexOf('.home-map {'));
  assert.match(home, /overflow:\s*hidden/);
  assert.match(home, /overscroll-behavior:\s*none/);
  assert.doesNotMatch(home, /overflow-y:\s*auto/);
  assert.match(css, /\.home-map \{[^}]*flex:\s*1 1 auto/s);
});

test('system appearance follows the device scheme', () => {
  assert.equal(resolvedScheme('system', 'dark'), 'dark');
  assert.equal(resolvedScheme('system', 'light'), 'light');
  assert.equal(resolvedScheme('light', 'dark'), 'light');
  assert.equal(resolvedScheme('dark', 'light'), 'dark');
  assert.equal(appearanceLabel('system'), 'System default');
  assert.equal(appearanceLabel('light'), 'Light');
  assert.equal(appearanceLabel('dark'), 'Dark');
});

test('sign-out returns to welcome and marks the account as left', () => {
  assert.deepEqual(profileSignOutRequest(), { path: '/', replace: true, leftAccount: true });
});
