import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUTTON_LOADING_LABEL,
  beginAction,
  modalActionFeedback,
  pageActionFeedback,
  searchAgainControl,
} from './buttonState.ts';

test('page actions use one spinner label with three dots only while they are running', () => {
  for (const label of Object.values(BUTTON_LOADING_LABEL)) {
    assert.equal(label.endsWith('...'), true);
    assert.equal(label.includes('…'), false);
    assert.equal(label.split('...').length, 2);
  }
  assert.equal(pageActionFeedback('search', false), null);
  assert.deepEqual(pageActionFeedback('cancel', true), { label: 'Cancelling...', spinner: true });
  assert.deepEqual(pageActionFeedback('delete', true), { label: 'Deleting...', spinner: true });
  assert.deepEqual(pageActionFeedback('loadMore', true), { label: 'Loading...', spinner: true });
  assert.equal(pageActionFeedback('loadMore', false), null);
  assert.equal(pageActionFeedback('retry', false), null);
  assert.equal(pageActionFeedback('signIn', true)?.label, 'Signing in...');
  assert.equal(pageActionFeedback('verify', true)?.label, 'Verifying...');
  assert.equal(pageActionFeedback('createAccount', true)?.label, 'Creating account...');
  assert.equal(pageActionFeedback('sendCode', true)?.label, 'Sending code...');
  assert.equal(modalActionFeedback('save', true)?.spinner, false);
});

test('open confirmation dialogs name the action and do not use a spinner', () => {
  assert.deepEqual(modalActionFeedback('choose', true), { label: 'Confirming...', spinner: false });
  assert.deepEqual(modalActionFeedback('decline', true), { label: 'Declining...', spinner: false });
  assert.deepEqual(modalActionFeedback('save', true), { label: 'Saving...', spinner: false });
  assert.equal(modalActionFeedback('search', false), null);
});

test('a running action cannot be started again', () => {
  assert.equal(beginAction(false), true);
  assert.equal(beginAction(true), false);
});

test('search again stays quiet during cooldown and other work', () => {
  assert.deepEqual(searchAgainControl({ searching: false, busy: false, coolingDown: true }), {
    feedback: null,
    disabled: true,
  });
  assert.deepEqual(searchAgainControl({ searching: false, busy: true, coolingDown: false }), {
    feedback: null,
    disabled: true,
  });
  assert.deepEqual(searchAgainControl({ searching: true, busy: true, coolingDown: false }), {
    feedback: { label: 'Searching...', spinner: true },
    disabled: true,
  });
});

test('dark secondary buttons use the lighter primary token', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles/app.css'), 'utf8');
  assert.match(css, /\[data-theme="dark"\] \.button-secondary \{\s*color: var\(--primary\);/);
  assert.match(css, /\.button-secondary \{\s*background: var\(--surface\);\s*color: var\(--primary-dark\);/);
});

test('buttons suppress the browser tap colour and destructive presses stay red', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles/app.css'), 'utf8');
  assert.match(css, /-webkit-tap-highlight-color: transparent;/);
  assert.match(css, /\.button-destructive:active:not\(:disabled\) \{\s*background: #fad4d1;/);
  assert.match(css, /\.confirm-cancel:active:not\(:disabled\),\s*\.confirm-decline:active:not\(:disabled\) \{\s*background: #b42318;/);
  assert.match(css, /\[data-theme="dark"\] \.confirm-cancel:active:not\(:disabled\)/);
  assert.match(css, /\.motion-dialog\.is-open \.confirm-dialog,\s*\.motion-dialog\.is-open \.profile-dialog-card,\s*\.motion-dialog\.is-open \.deliveries-sheet \{\s*transform: translateY\(0\) scale\(1\);\s*transition-duration: 300ms;/);
  assert.match(css, /transition: opacity 250ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/);
});

test('refresh uses the shared spinner and loading label without dimming the orange button', () => {
  assert.equal(pageActionFeedback('refresh', false), null);
  assert.deepEqual(pageActionFeedback('refresh', true), { label: 'Refreshing...', spinner: true });
  const component = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'UpdateNotice.tsx'), 'utf8');
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles/app.css'), 'utf8');
  assert.match(component, /pageActionFeedback\('refresh', processing\)/);
  assert.match(component, /disabled=\{processing\}\s+aria-busy=\{processing\}\s+aria-label=\{feedback\?\.label\}/);
  assert.match(component, /\{feedback\?\.spinner \? \(\s*<span className="update-refresh-spinner" aria-hidden="true"><ButtonSpinner \/><\/span>\s*\) : null\}\s*<span className="update-refresh-label">\{feedback\?\.label \?\? 'Refresh'\}<\/span>/);
  assert.match(css, /\.banner-update-refresh:focus-visible \{[^}]*gap: 8px;\s*white-space: nowrap;/);
  assert.match(css, /\.banner-update-refresh > \.update-refresh-spinner \{\s*display: inline-flex;\s*flex: 0 0 auto;/);
  assert.match(css, /\.banner-update-refresh:disabled \{\s*opacity: 1;\s*cursor: wait;/);
  assert.match(css, /\.banner-update-refresh:focus-visible \{[^}]*background: #e67e22;/);
});

test('refresh toast shares the warning surface and has taller padding without resizing its button', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles/app.css'), 'utf8');
  assert.match(css, /\.outcome-icon-no-rider \{\s*background: var\(--warning-surface\);/);
  assert.match(css, /\.banner-update-host \.banner-update \{[^}]*padding: var\(--space-lg\) var\(--space-md\);[^}]*background: var\(--warning-surface\);/);
  assert.match(css, /\.banner-update-host \.banner-update-refresh \{[^}]*min-height: 36px;\s*padding: 0 12px;/);
});

test('refresh toast uses the same fixed-width app column as other desktop overlays', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../styles/app.css'), 'utf8');
  assert.match(css, /@media \(min-width: 768px\) \{\s*\.shell-nav,\s*\.success-toast-host,\s*\.install-toast-host,\s*\.notification-reminder-host,\s*\.banner-update-host,[^}]*width: min\(100%, var\(--customer-app-width\)\);/);
  assert.match(css, /\.banner-update-host \{\s*position: fixed;\s*top: env\(safe-area-inset-top, 0px\);\s*bottom: auto;/);
});
