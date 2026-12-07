import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const styles = join(dirname(fileURLToPath(import.meta.url)), '../styles/app.css');
const browsers = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter((path) => existsSync(path));

test('the home map keeps its height above the rider card in portrait and landscape', async () => {
  assert.ok(browsers[0], 'Chrome or Edge is required to measure the home map');
  const portrait = await render(browsers[0], 390, 900, homeMarkup());
  assert.ok(portrait.mapHeight > 200, `portrait map collapsed to ${portrait.mapHeight}px`);
  assert.ok(portrait.cardTop >= portrait.mapBottom - 1, 'portrait card is not below the map');
  assert.ok(portrait.navBottom >= portrait.viewportHeight - 2, 'portrait navigation left the bottom of the screen');

  const landscape = await render(browsers[0], 900, 420, homeMarkup());
  assert.ok(landscape.viewportHeight < landscape.viewportWidth, 'landscape viewport did not rotate');
  assert.ok(landscape.mapHeight > 60, `landscape map collapsed to ${landscape.mapHeight}px`);
  assert.ok(landscape.cardTop >= landscape.mapBottom - 1, 'landscape card is not below the map');
  assert.ok(landscape.navBottom >= landscape.viewportHeight - 2, 'landscape navigation left the bottom of the screen');

  const desktop = await render(browsers[0], 1280, 900, homeMarkup());
  assert.ok(desktop.mapHeight > 200);
  assert.ok(Math.abs(desktop.appWidth - 480) < 1);
  assert.ok(Math.abs(desktop.appLeft - (desktop.viewportWidth - 480) / 2) < 1);
  assert.ok(Math.abs(desktop.navWidth - desktop.appWidth) < 1);
  assert.ok(Math.abs(desktop.navLeft - desktop.appLeft) < 1);
  assert.ok(Math.abs(desktop.overlayWidth - desktop.appWidth) < 1);
  assert.ok(Math.abs(desktop.overlayLeft - desktop.appLeft) < 1);
  assert.ok(Math.abs(portrait.appWidth - portrait.viewportWidth) < 1);

  const signedOut = await render(browsers[0], 390, 900, signedOutMarkup());
  assert.equal(signedOut.customerAppDisplay, 'block');
  assert.ok(signedOut.screenHeight > 200);

  const tracking = await render(browsers[0], 390, 900, trackingMarkup());
  assert.ok(tracking.mapHeight >= 280, `tracking map collapsed to ${tracking.mapHeight}px`);
  assert.ok(tracking.screenHeight >= tracking.viewportHeight);
});

type Measurement = {
  appWidth: number;
  appLeft: number;
  navWidth: number;
  navLeft: number;
  overlayWidth: number;
  overlayLeft: number;
  mapHeight: number;
  mapBottom: number;
  cardTop: number;
  navBottom: number;
  customerAppDisplay: string;
  screenHeight: number;
  viewportWidth: number;
  viewportHeight: number;
};

async function render(browser: string, width: number, height: number, body: string): Promise<Measurement> {
  const directory = mkdtempSync(join(tmpdir(), 'riders-home-layout-'));
  const href = styles.replaceAll('\\', '/');
  const file = join(directory, 'layout.html');
  writeFileSync(file, `<!doctype html><html><head><link rel="stylesheet" href="file:///${href}"></head><body>${body}<script>
    window.addEventListener('load', () => {
      const box = (selector) => {
        const node = document.querySelector(selector);
        if (!node) return { height: 0, bottom: 0, top: 0 };
        const rect = node.getBoundingClientRect();
        return { height: rect.height, bottom: rect.bottom, top: rect.top, width: rect.width, left: rect.left };
      };
      const map = box('.home-map, .track-map');
      const card = box('.home-card');
      const nav = box('.shell-nav');
      const screen = box('.track, .auth-screen');
      const app = document.querySelector('.customer-app');
      document.documentElement.dataset.layout = JSON.stringify({
        appWidth: box('.customer-app').width,
        appLeft: box('.customer-app').left,
        navWidth: nav.width,
        navLeft: nav.left,
        overlayWidth: box('.confirm-dialog-backdrop').width,
        overlayLeft: box('.confirm-dialog-backdrop').left,
        mapHeight: map.height,
        mapBottom: map.bottom,
        cardTop: card.top,
        navBottom: nav.bottom,
        customerAppDisplay: app ? getComputedStyle(app).display : '',
        screenHeight: screen.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
    });
  </script></body></html>`);
  try {
    const dom = await dumpDom(browser, file, width, height);
    const match = dom.match(/data-layout="([^"]+)"/);
    assert.ok(match, 'the browser did not report the home layout');
    return JSON.parse(match[1].replaceAll('&quot;', '"')) as Measurement;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function dumpDom(browser: string, file: string, width: number, height: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(browser, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${width},${height}`,
      '--virtual-time-budget=3000',
      '--dump-dom',
      `file:///${file.replaceAll('\\', '/')}`,
    ]);
    let output = '';
    let error = '';
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { error += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(error || `browser exited ${code}`));
      else resolve(output);
    });
  });
}

function homeMarkup(): string {
  return `<div id="root"><div class="customer-app"><a class="skip" href="#main">Skip</a><div class="shell"><div class="shell-main"><main class="home" id="main"><div class="home-map"><div class="home-map-canvas"></div></div><section class="home-card" style="height:160px">Nearby riders</section></main></div><nav class="shell-nav">Home</nav><div class="confirm-dialog-backdrop" style="visibility:hidden"></div></div></div></div>`;
}

function signedOutMarkup(): string {
  return `<div id="root"><div class="customer-app"><main class="auth-screen"><h1>Sign in</h1><p>We will send a verification code on WhatsApp.</p></main></div></div>`;
}

function trackingMarkup(): string {
  return `<div id="root"><div class="customer-app"><main class="track"><div class="track-map"><div class="track-map-canvas"></div></div></main></div></div>`;
}
