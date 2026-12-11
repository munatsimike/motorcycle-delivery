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

test('the notification sheet overlays Home without moving the map', async () => {
  assert.ok(browsers[0], 'Chrome or Edge is required to measure the notification sheet');
  for (const [width, height] of [[390, 844], [390, 700], [1280, 900]]) {
    const layout = await render(browsers[0], width, height, notificationSheetMarkup());
    assert.ok(layout.prompt);
    const { closed, open } = layout.prompt;
    assert.equal(open.position, 'fixed');
    assert.equal(open.background, 'rgb(255, 255, 255)');
    assert.equal(open.radius, '24px 24px 0px 0px');
    assert.equal(open.align, 'center');
    assert.equal(open.buttonRadius, '999px');
    assert.equal(open.buttonWeight, '700');
    assert.equal(open.buttonShadow, 'none');
    assert.equal(open.laterBackground, 'rgb(229, 246, 237)');
    assert.equal(open.laterColor, 'rgb(22, 155, 98)');
    assert.equal(open.laterRadius, '999px');
    assert.equal(open.laterWeight, '700');
    assert.equal(open.laterMinHeight, '56px');
    assert.equal(open.laterMargin, '12px');
    assert.equal(open.laterBorder, '0px');
    assert.equal(open.laterShadow, 'none');
    assert.equal(open.laterWidth, open.buttonWidth);
    assert.ok(open.paddingBottom >= 24);
    assert.deepEqual(open.map, closed.map);
    assert.ok(open.cardTop < open.viewportHeight);
    assert.ok(open.cardTop > open.map.top);
  }
});

test('drop-off arrival keeps the live map at full size behind the bottom sheet', async () => {
  assert.ok(browsers[0], 'Chrome or Edge is required to measure live tracking');
  for (const [width, height] of [[390, 900], [900, 420], [900, 620], [1280, 900]]) {
    const layout = await render(browsers[0], width, height, liveTrackingMarkup());
    assert.ok(layout.arrival);
    const { before, after } = layout.arrival;
    assert.notEqual(after.sheetHeight, before.sheetHeight, 'the arrival copy should change the sheet height');
    assert.deepEqual(after.canvas, before.canvas);
    assert.equal(after.canvas.width, after.screenWidth);
    assert.ok(after.canvas.height >= layout.viewportHeight);
    assert.ok(after.canvas.bottom > after.sheetTop);
    assert.deepEqual(after.back, before.back);
    assert.equal(after.recenter.left, before.recenter.left);
    assert.equal(after.sheetTop - after.recenter.bottom, before.sheetTop - before.recenter.bottom);
    assert.ok(after.mapReceivesInput);
    assert.ok(after.sheetReceivesInput);
  }
});

type Box = { height: number; bottom: number; top: number; width: number; left: number };
type LiveTrackingMeasurement = {
  canvas: Box;
  back: Box;
  recenter: Box;
  screenWidth: number;
  sheetTop: number;
  sheetHeight: number;
  mapReceivesInput: boolean;
  sheetReceivesInput: boolean;
};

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
  arrival?: { before: LiveTrackingMeasurement; after: LiveTrackingMeasurement };
  prompt?: {
    closed: { map: Box };
    open: {
      map: Box;
      position: string;
      background: string;
      radius: string;
      align: string;
      buttonRadius: string;
      buttonWeight: string;
      buttonShadow: string;
      buttonWidth: number;
      laterBackground: string;
      laterColor: string;
      laterRadius: string;
      laterWeight: string;
      laterMinHeight: string;
      laterMargin: string;
      laterBorder: string;
      laterShadow: string;
      laterWidth: number;
      paddingBottom: number;
      cardTop: number;
      viewportHeight: number;
    };
  };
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
      const liveSheet = document.querySelector('.track-live > .track-sheet');
      let arrival;
      if (liveSheet) {
        const measureLiveTracking = () => {
          const sheet = box('.track-sheet');
          const canvas = box('.track-map-canvas');
          const hit = (y) => document.elementFromPoint(canvas.left + canvas.width / 2, y);
          const measurement = {
            canvas,
            back: box('.fullscreen-back'),
            recenter: box('.track-recenter'),
            screenWidth: liveSheet.parentElement.clientWidth,
            sheetTop: sheet.top,
            sheetHeight: sheet.height,
            mapReceivesInput: hit(canvas.top + 60)?.matches('.track-map-canvas'),
          };
          if (sheet.top + 20 >= innerHeight) liveSheet.scrollIntoView({ block: 'end' });
          const sheetReceivesInput = liveSheet.contains(hit(box('.track-sheet').top + 20));
          liveSheet.parentElement.scrollTop = 0;
          window.scrollTo(0, 0);
          return { ...measurement, sheetReceivesInput };
        };
        const before = measureLiveTracking();
        liveSheet.querySelector('h1').textContent = 'Rider has arrived';
        liveSheet.querySelector('p').textContent = 'Waiting for the rider to confirm delivery.';
        arrival = { before, after: measureLiveTracking() };
      }
      const promptCard = document.querySelector('.push-prompt-card');
      let prompt;
      if (promptCard) {
        const sheet = promptCard.closest('.push-prompt');
        const measureMap = () => box('.home-map');
        const openMap = measureMap();
        const cardStyle = getComputedStyle(promptCard);
        const buttonStyle = getComputedStyle(promptCard.querySelector('.button'));
        const laterStyle = getComputedStyle(promptCard.querySelector('.push-prompt-later'));
        const open = {
          map: openMap,
          position: getComputedStyle(sheet).position,
          background: cardStyle.backgroundColor,
          radius: cardStyle.borderRadius,
          align: cardStyle.textAlign,
          buttonRadius: buttonStyle.borderRadius,
          buttonWeight: buttonStyle.fontWeight,
          buttonShadow: buttonStyle.boxShadow,
          buttonWidth: promptCard.querySelector('.button').getBoundingClientRect().width,
          laterBackground: laterStyle.backgroundColor,
          laterColor: laterStyle.color,
          laterRadius: laterStyle.borderRadius,
          laterWeight: laterStyle.fontWeight,
          laterMinHeight: laterStyle.minHeight,
          laterMargin: laterStyle.marginTop,
          laterBorder: laterStyle.borderTopWidth,
          laterShadow: laterStyle.boxShadow,
          laterWidth: promptCard.querySelector('.push-prompt-later').getBoundingClientRect().width,
          paddingBottom: Number.parseFloat(cardStyle.paddingBottom),
          cardTop: promptCard.getBoundingClientRect().top,
          viewportHeight: window.innerHeight,
        };
        sheet.remove();
        const closed = { map: measureMap() };
        prompt = { closed, open };
      }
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
        arrival,
        prompt,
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

function notificationSheetMarkup(): string {
  return `<div id="root"><div class="customer-app"><div class="push-prompt motion-sheet is-open"><div class="push-prompt-card" role="dialog"><div class="push-prompt-handle"></div><h2>Stay updated</h2><p>Get notified when riders send offers, collect or deliver your parcel.</p><button class="button" type="button">Enable notifications</button><button class="push-prompt-later" type="button">Not now</button></div></div><div class="shell"><div class="shell-main"><main class="home" id="main"><div class="home-map"><div class="home-map-canvas"></div></div><section class="home-card" style="height:160px">Nearby riders</section></main></div><nav class="shell-nav">Home</nav></div></div></div>`;
}

function signedOutMarkup(): string {
  return `<div id="root"><div class="customer-app"><main class="auth-screen"><h1>Sign in</h1><p>We will send a verification code on WhatsApp.</p></main></div></div>`;
}

function trackingMarkup(): string {
  return `<div id="root"><div class="customer-app"><main class="track"><div class="track-map"><div class="track-map-canvas"></div></div></main></div></div>`;
}

function liveTrackingMarkup(): string {
  return `<div id="root"><div class="customer-app"><main class="track track-live">
    <a class="fullscreen-back" href="#deliveries" aria-label="Back"></a>
    <div class="track-map"><div class="track-map-canvas"></div><button class="track-recenter" aria-label="Recenter map"></button></div>
    <section class="track-sheet" aria-label="Delivery details"><div class="track-title-row"><h1>Parcel collected</h1></div><p>On its way to 4 Jason Moyo Street, the entrance past the courtyard next to the market on the corner of Fourth Street and Central Avenue.</p></section>
  </main></div></div>`;
}
