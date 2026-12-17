import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  for (const viewport of [portrait, landscape, desktop]) {
    assert.ok(Math.abs(viewport.refreshHostWidth - viewport.appWidth) < 1, 'update notice must stay inside the app column');
    assert.ok(Math.abs(viewport.refreshHostLeft - viewport.appLeft) < 1);
    assert.ok(Math.abs(viewport.refreshToastWidth - (viewport.appWidth - 32)) < 1);
    assert.ok(Math.abs(viewport.refreshToastLeft - (viewport.appLeft + 16)) < 1);
  }
  assert.ok(Math.abs(portrait.appWidth - portrait.viewportWidth) < 1);
  assert.equal(portrait.touchAction, 'manipulation');
  assert.equal(portrait.textSizeAdjust, '100%');
  assert.equal(portrait.appOverflowX, 'clip');
  assert.ok(portrait.scrollWidth <= portrait.clientWidth + 1);
  assert.ok(landscape.scrollWidth <= landscape.clientWidth + 1);
  const booking = await render(browsers[0], 390, 900, bookMarkup());
  assert.equal(booking.touchAction, 'manipulation');
  assert.equal(booking.bodyOverflowX, 'visible');
  assert.equal(booking.appOverflowX, 'clip');
  assert.ok(booking.scrollWidth <= booking.clientWidth + 1);
  const bookingLandscape = await render(browsers[0], 900, 420, bookMarkup());
  assert.ok(bookingLandscape.scrollWidth <= bookingLandscape.clientWidth + 1);

  const signedOut = await render(browsers[0], 390, 900, signedOutMarkup());
  assert.equal(signedOut.customerAppDisplay, 'block');
  assert.ok(signedOut.screenHeight > 200);

  const tracking = await render(browsers[0], 390, 900, trackingMarkup());
  assert.ok(tracking.mapHeight >= 280, `tracking map collapsed to ${tracking.mapHeight}px`);
  assert.ok(tracking.screenHeight >= tracking.viewportHeight);
});

test('parcel details matches the sender heading gap and uses circular options', async () => {
  assert.ok(browsers[0], 'Chrome or Edge is required to measure parcel details');
  const layout = await render(browsers[0], 390, 844, parcelDetailsMarkup());
  assert.ok(layout.parcel, JSON.stringify(layout).slice(0, 800));
  assert.equal(layout.parcel.parcelGap, layout.parcel.senderGap);
  assert.equal(layout.parcel.backClearsBar, true);
  assert.equal(layout.parcel.radioRadius, '50%');
  assert.equal(layout.parcel.checkedColor, 'rgb(22, 155, 98)');
  assert.equal(layout.parcel.uncheckedColor, 'rgb(55, 65, 81)');
  assert.equal(layout.parcel.buttonBackground, layout.parcel.senderButtonBackground);
  assert.equal(layout.parcel.buttonBackground, 'rgb(22, 155, 98)');
  assert.equal(layout.parcel.noteBackground, 'rgb(231, 245, 237)');
  assert.equal(layout.parcel.noteColor, 'rgb(55, 65, 81)');
  assert.equal(layout.parcel.noteWeight, '400');
  assert.equal(layout.parcel.notePadding, '12px');
  assert.equal(layout.parcel.noteRadius, '10px');
  assert.equal(layout.parcel.noteBorder, '0px');
  assert.equal(layout.parcel.noteShadow, 'none');
  assert.equal(layout.parcel.squareRadius, '12px');
  assert.equal(layout.parcel.darkNoteBackground, 'rgb(22, 53, 42)');
  assert.notEqual(layout.parcel.darkNoteColor, 'rgb(55, 65, 81)');
  assert.equal(layout.parcel.sectionGap, 20);
  assert.equal(layout.parcel.headingGap, 16);
  for (const gap of layout.parcel.radioHeadingGaps) assert.ok(gap >= 12 && gap <= 16, `radio heading gap: ${gap}px`);
  for (const gap of layout.parcel.radioSectionGaps) assert.ok(gap >= 20 && gap <= 24, `radio section gap: ${gap}px`);
  assert.ok(layout.parcel.radioTouchHeight >= 44);
  assert.ok(layout.parcel.noteGap >= 16 && layout.parcel.noteGap <= 20, `payment note gap: ${layout.parcel.noteGap}px`);
  assert.equal(layout.parcel.continueGap, 16);
  assert.equal(layout.parcel.titleSize, layout.parcel.senderTitleSize);
  assert.equal(layout.parcel.progressMargin, layout.parcel.senderProgressMargin);
  assert.match(readFileSync(styles, 'utf8'), /@media \(hover: hover\) and \(pointer: fine\) \{[^}]*book-actions > \.button/);
  assert.ok(layout.review);
  assert.equal(layout.review.reviewGap, layout.parcel.senderGap);
  assert.equal(layout.review.titleSize, layout.parcel.senderTitleSize);
  assert.equal(layout.review.buttonBackground, 'rgb(22, 155, 98)');
  assert.equal(layout.review.cardGap, layout.review.nextCardGap);
  assert.equal(layout.review.visibleStopLabels, 0);
  assert.deepEqual(layout.review.pinLabels, ['Pickup', 'Drop-off']);
  assert.equal(layout.review.addressesFirst, true);
  assert.equal(layout.review.addressWeight, '600');
  assert.deepEqual(layout.review.stopGaps, [2, 4, 2, 14, 2]);
  assert.deepEqual(layout.review.supportingSizes, ['13px', '14px', '14px']);
  assert.equal(layout.review.supportingColors[0], 'rgb(102, 116, 109)');
  assert.deepEqual(layout.review.supportingColors.slice(1), [layout.review.addressColor, layout.review.addressColor]);
  assert.notEqual(layout.review.supportingColors[0], layout.review.addressColor);
  assert.deepEqual(layout.review.supportingWeights, ['400', '400', '400']);
  assert.equal(layout.review.payment, 'Cash · USD');
  assert.equal(layout.review.darkHintColor, 'rgb(154, 171, 163)');
  assert.deepEqual(layout.review.factBorders, ['0px', '0px', '0px']);
  assert.deepEqual(layout.review.factBackgrounds, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
  assert.deepEqual(layout.review.factRadii, ['0px', '0px', '0px']);
  assert.deepEqual(layout.review.sectionBorders, [['0px', '0px', '1px', '0px'], ['1px', '0px', '0px', '0px']]);
  assert.deepEqual(layout.review.sectionRadii, ['0px', '0px']);
  assert.deepEqual(layout.review.dividerColors, ['rgb(225, 232, 227)', 'rgb(225, 232, 227)']);
  assert.equal(layout.review.offerBorder, '1px');
});

test('pickup and drop-off gaps match across detailed summaries and remain compact on list cards', async () => {
  assert.ok(browsers[0], 'Chrome or Edge is required to measure delivery stop spacing');
  for (const width of [390, 320]) {
    const layout = await render(browsers[0], width, 900, stopGroupsMarkup());
    assert.deepEqual(layout.stopGroupGaps, {
      outcome: 14,
      modal: 14,
      status: 14,
      delivered: 14,
      list: 3,
    });
    assert.equal(layout.parcelSheetHeadingOffset, 0, 'Parcel details heading should align with the labels');
    assert.deepEqual(layout.parcelSheetClose, { width: 44, height: 44, centreOffset: 0, background: 'rgba(0, 0, 0, 0)', border: '0px', label: 'Close parcel details' });
  }
});

test('the location notice uses equal compact pill buttons with the primary on the right', async () => {
  assert.ok(browsers[0], 'Chrome or Edge is required to measure the location notice');
  const layout = await render(browsers[0], 390, 900, locationNoticeMarkup());
  assert.ok(layout.notice);
  assert.equal(layout.notice.enableHeight, layout.notice.dismissHeight);
  assert.equal(layout.notice.enableHeight, 40);
  assert.equal(layout.notice.headingFontSize, '16px');
  assert.equal(layout.notice.descriptionFontSize, '14px');
  assert.equal(layout.notice.gap, '8px');
  assert.equal(layout.notice.padding, '12px');
  assert.equal(layout.notice.radius, '16px');
  assert.equal(layout.notice.enableRadius, '999px');
  assert.equal(layout.notice.dismissRadius, '999px');
  assert.equal(layout.notice.primaryOnRight, true);
  assert.equal(layout.notice.enableBackground, 'rgb(22, 155, 98)');
  assert.equal(layout.notice.enableColor, 'rgb(255, 255, 255)');
  assert.equal(layout.notice.dismissBackground, 'rgb(241, 243, 244)');
  assert.equal(layout.notice.dismissColor, 'rgb(55, 65, 81)');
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
  refreshHostWidth: number;
  refreshHostLeft: number;
  refreshToastWidth: number;
  refreshToastLeft: number;
  mapHeight: number;
  mapBottom: number;
  cardTop: number;
  navBottom: number;
  customerAppDisplay: string;
  touchAction: string;
  textSizeAdjust: string;
  bodyOverflowX: string;
  appOverflowX: string;
  scrollWidth: number;
  clientWidth: number;
  screenHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  arrival?: { before: LiveTrackingMeasurement; after: LiveTrackingMeasurement };
  notice?: {
    enableHeight: number;
    dismissHeight: number;
    headingFontSize: string;
    descriptionFontSize: string;
    gap: string;
    padding: string;
    radius: string;
    enableBackground: string;
    enableColor: string;
    dismissBackground: string;
    dismissColor: string;
    enableRadius: string;
    dismissRadius: string;
    primaryOnRight: boolean;
  } | null;
  parcel?: {
    senderGap: number;
    parcelGap: number;
    backClearsBar: boolean;
    radioRadius: string;
    checkedColor: string;
    uncheckedColor: string;
    noteBackground: string;
    noteColor: string;
    noteWeight: string;
    notePadding: string;
    noteRadius: string;
    noteBorder: string;
    noteShadow: string;
    buttonBackground: string;
    senderButtonBackground: string;
    squareRadius: string;
    darkNoteBackground: string;
    darkNoteColor: string;
    sectionGap: number;
    headingGap: number;
    radioHeadingGaps: number[];
    radioSectionGaps: number[];
    radioTouchHeight: number;
    noteGap: number;
    continueGap: number;
    titleSize: string;
    senderTitleSize: string;
    progressMargin: string;
    senderProgressMargin: string;
  } | null;
  stopGroupGaps?: Record<string, number>;
  parcelSheetHeadingOffset?: number | null;
  parcelSheetClose?: { width: number; height: number; centreOffset: number; background: string; border: string; label: string | null } | null;
  review?: {
    reviewGap: number;
    titleSize: string;
    buttonBackground: string;
    cardGap: number;
    nextCardGap: number;
    visibleStopLabels: number;
    pinLabels: string[];
    addressesFirst: boolean;
    addressWeight: string;
    stopGaps: number[];
    supportingSizes: string[];
    supportingColors: string[];
    addressColor: string;
    supportingWeights: string[];
    payment: string;
    darkHintColor: string;
    factBorders: string[];
    factBackgrounds: string[];
    factRadii: string[];
    sectionBorders: string[][];
    sectionRadii: string[];
    dividerColors: string[];
    offerBorder: string;
  } | null;
};

async function render(browser: string, width: number, height: number, body: string): Promise<Measurement> {
  const directory = mkdtempSync(join(tmpdir(), 'riders-home-layout-'));
  const href = styles.replaceAll('\\', '/');
  const file = join(directory, 'layout.html');
  writeFileSync(file, `<!doctype html><html><head><link rel="stylesheet" href="file:///${href}"></head><body>${body}<script>
    window.addEventListener('load', () => {
      try {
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
      const enable = document.querySelector('.location-notice-enable');
      const dismiss = document.querySelector('.location-notice-dismiss');
      const actions = document.querySelector('.location-notice-actions');
      const noticeNode = document.querySelector('.location-notice');
      const senderSubtitle = document.querySelector('.book-header-subtitle');
      const senderBar = document.querySelector('#sender .book-progress-track');
      const parcelTitle = document.querySelector('.book-header--parcel h1');
      const parcelBar = document.querySelector('#parcel .book-progress-track');
      const parcelBack = document.querySelector('.book-header--parcel .book-back');
      let parcel = null;
      if (senderSubtitle && senderBar && parcelTitle && parcelBar && parcelBack) {
        const checked = document.querySelector('#parcel .book-choices input:checked');
        const unchecked = document.querySelector('#parcel .book-choices input:not(:checked)');
        const note = document.querySelector('#parcel .book-payment-note');
        const noteStyle = getComputedStyle(note);
        const darkNote = document.querySelector('[data-theme="dark"] .book-payment-note');
        const darkStyle = getComputedStyle(darkNote);
        const button = document.querySelector('#parcel .book-actions .button');
        const senderButton = document.querySelector('#sender .book-actions .button');
        const between = (start, end) => Math.round(end.getBoundingClientRect().top - start.getBoundingClientRect().bottom);
        const sections = [...document.querySelectorAll('#parcel .book-parcel-fields > .book-block')];
        const radioSections = sections.filter(section => section.querySelector('.book-choices'));
        const radio = section => section.querySelector('.book-choices input[type="radio"]');
        parcel = {
          senderGap: between(senderSubtitle, senderBar),
          parcelGap: between(parcelTitle, parcelBar),
          backClearsBar: parcelBack.getBoundingClientRect().bottom <= parcelBar.getBoundingClientRect().top + 1,
          radioRadius: getComputedStyle(checked).borderRadius,
          checkedColor: getComputedStyle(checked.closest('label')).color,
          uncheckedColor: getComputedStyle(unchecked.closest('label')).color,
          noteBackground: noteStyle.backgroundColor,
          noteColor: noteStyle.color,
          noteWeight: noteStyle.fontWeight,
          notePadding: noteStyle.padding,
          noteRadius: noteStyle.borderRadius,
          noteBorder: noteStyle.borderTopWidth,
          noteShadow: noteStyle.boxShadow,
          buttonBackground: getComputedStyle(button).backgroundColor,
          senderButtonBackground: getComputedStyle(senderButton).backgroundColor,
          squareRadius: getComputedStyle(document.querySelector('#parcel .book-squares button')).borderRadius,
          darkNoteBackground: darkStyle.backgroundColor,
          darkNoteColor: darkStyle.color,
          sectionGap: between(sections[0], sections[1]),
          headingGap: between(sections[0].querySelector('legend'), sections[0].querySelector('.book-squares')),
          radioHeadingGaps: radioSections.map(section => between(section.querySelector('legend'), radio(section))),
          radioSectionGaps: radioSections.slice(0, -1).map((section, index) => between(radio(section), radioSections[index + 1].querySelector('legend'))),
          radioTouchHeight: Math.min(...radioSections.flatMap(section => [...section.querySelectorAll('.book-choices label')].map(label => label.getBoundingClientRect().height))),
          noteGap: between(radio(radioSections.at(-1)), note),
          continueGap: between(note, button),
          titleSize: getComputedStyle(parcelTitle).fontSize,
          senderTitleSize: getComputedStyle(document.querySelector('#sender h1')).fontSize,
          progressMargin: getComputedStyle(document.querySelector('#parcel .book-progress')).marginBottom,
          senderProgressMargin: getComputedStyle(document.querySelector('#sender .book-progress')).marginBottom,
        };
      }
      const reviewTitle = document.querySelector('.book-header--review h1');
      const reviewBar = document.querySelector('#review .book-progress-track');
      const reviewCards = [...document.querySelectorAll('#review .book-review > *')];
      let review = null;
      if (reviewTitle && reviewBar && reviewCards.length >= 3) {
        const between = (start, end) => Math.round(end.getBoundingClientRect().top - start.getBoundingClientRect().bottom);
        const [pickup, dropoff] = document.querySelectorAll('#review .book-stop');
        const pickupAddress = pickup.querySelector('.stop-address');
        const hint = pickup.querySelector('.book-stop-hint');
        const name = pickup.querySelector('.book-stop-person');
        const phone = pickup.querySelector('.book-stop-copy > p:last-child');
        const dropoffAddress = dropoff.querySelector('.stop-address');
        const dropoffName = dropoff.querySelector('.book-stop-person');
        const darkHint = document.querySelector('[data-theme="dark"] .book-stop-hint');
        const facts = [...document.querySelectorAll('#review .book-facts > div')];
        const sectionStyles = [reviewCards[0], reviewCards[2]].map(card => getComputedStyle(card));
        review = {
          reviewGap: between(reviewTitle, reviewBar),
          titleSize: getComputedStyle(reviewTitle).fontSize,
          buttonBackground: getComputedStyle(document.querySelector('#review .book-actions .button')).backgroundColor,
          cardGap: between(reviewCards[0], reviewCards[1]),
          nextCardGap: between(reviewCards[1], reviewCards[2]),
          visibleStopLabels: document.querySelectorAll('#review .book-stop-kind').length,
          pinLabels: [...document.querySelectorAll('#review .stop-address-pin')].map(pin => pin.getAttribute('aria-label')),
          addressesFirst: [pickup, dropoff].every(stop => stop.querySelector('.book-stop-copy').firstElementChild.classList.contains('stop-address')),
          addressWeight: getComputedStyle(pickupAddress).fontWeight,
          stopGaps: [between(pickupAddress, hint), between(hint, name), between(name, phone), between(pickup, dropoff), between(dropoffAddress, dropoffName)],
          supportingSizes: [hint, name, phone].map(node => getComputedStyle(node).fontSize),
          supportingColors: [hint, name, phone].map(node => getComputedStyle(node).color),
          addressColor: getComputedStyle(pickupAddress).color,
          supportingWeights: [hint, name, phone].map(node => getComputedStyle(node).fontWeight),
          payment: document.querySelector('#review .book-facts div:last-child dd').textContent,
          darkHintColor: getComputedStyle(darkHint).color,
          factBorders: facts.map(fact => getComputedStyle(fact).borderTopWidth),
          factBackgrounds: facts.map(fact => getComputedStyle(fact).backgroundColor),
          factRadii: facts.map(fact => getComputedStyle(fact).borderTopLeftRadius),
          sectionBorders: sectionStyles.map(style => [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]),
          sectionRadii: sectionStyles.map(style => style.borderTopLeftRadius),
          dividerColors: [sectionStyles[0].borderBottomColor, sectionStyles[1].borderTopColor],
          offerBorder: getComputedStyle(document.querySelector('#review .book-offer-field')).borderTopWidth,
        };
      }
      let notice = null;
      if (enable && dismiss && actions && noticeNode) {
        const enableStyle = getComputedStyle(enable);
        const dismissStyle = getComputedStyle(dismiss);
        const noticeStyle = getComputedStyle(noticeNode);
        notice = {
          enableHeight: enable.getBoundingClientRect().height,
          dismissHeight: dismiss.getBoundingClientRect().height,
          headingFontSize: getComputedStyle(noticeNode.querySelector('h2')).fontSize,
          descriptionFontSize: getComputedStyle(noticeNode.querySelector('p')).fontSize,
          gap: getComputedStyle(actions).columnGap,
          padding: noticeStyle.padding,
          radius: noticeStyle.borderRadius,
          enableBackground: enableStyle.backgroundColor,
          enableColor: enableStyle.color,
          dismissBackground: dismissStyle.backgroundColor,
          dismissColor: dismissStyle.color,
          enableRadius: enableStyle.borderRadius,
          dismissRadius: dismissStyle.borderRadius,
          primaryOnRight: enable.getBoundingClientRect().left > dismiss.getBoundingClientRect().left,
        };
      }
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
      const stopGroupGaps = Object.fromEntries([...document.querySelectorAll('[data-stop-group-case]')].map(group => {
        const [pickup, dropoff] = group.querySelectorAll(':scope > .delivery-stop');
        return [group.dataset.stopGroupCase, Math.round(dropoff.getBoundingClientRect().top - pickup.getBoundingClientRect().bottom)];
      }));
      const parcelSheetHeading = document.querySelector('.parcel-sheet-head h2');
      const parcelSheetLabels = document.querySelector('.parcel-sheet-head + .delivery-facts-card .delivery-labels');
      const parcelSheetHeadingOffset = parcelSheetHeading && parcelSheetLabels ? Math.round(parcelSheetHeading.getBoundingClientRect().left - parcelSheetLabels.getBoundingClientRect().left) : null;
      const parcelSheetCloseButton = document.querySelector('.parcel-sheet-close');
      const parcelSheetClose = parcelSheetCloseButton && parcelSheetHeading ? (() => {
        const button = parcelSheetCloseButton.getBoundingClientRect();
        const heading = parcelSheetHeading.getBoundingClientRect();
        const style = getComputedStyle(parcelSheetCloseButton);
        return { width: button.width, height: button.height, centreOffset: Math.round(button.top + button.height / 2 - heading.top - heading.height / 2), background: style.backgroundColor, border: style.borderTopWidth, label: parcelSheetCloseButton.getAttribute('aria-label') };
      })() : null;
      document.documentElement.dataset.layout = JSON.stringify({
        parcelSheetClose,
        parcelSheetHeadingOffset,
        stopGroupGaps,
        review,
        appWidth: box('.customer-app').width,
        appLeft: box('.customer-app').left,
        navWidth: nav.width,
        navLeft: nav.left,
        overlayWidth: box('.confirm-dialog-backdrop').width,
        overlayLeft: box('.confirm-dialog-backdrop').left,
        refreshHostWidth: box('.banner-update-host').width,
        refreshHostLeft: box('.banner-update-host').left,
        refreshToastWidth: box('.banner-update-host .banner-update').width,
        refreshToastLeft: box('.banner-update-host .banner-update').left,
        mapHeight: map.height,
        mapBottom: map.bottom,
        cardTop: card.top,
        navBottom: nav.bottom,
        customerAppDisplay: app ? getComputedStyle(app).display : '',
        touchAction: getComputedStyle(document.documentElement).touchAction,
        textSizeAdjust: getComputedStyle(document.documentElement).webkitTextSizeAdjust || getComputedStyle(document.documentElement).textSizeAdjust,
        bodyOverflowX: getComputedStyle(document.body).overflowX,
        appOverflowX: app ? getComputedStyle(app).overflowX : '',
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        screenHeight: screen.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        arrival,
        notice,
        parcel,
        review,
      });
      } catch (error) {
        document.documentElement.dataset.layout = JSON.stringify({ scriptError: String(error.stack || error) });
      }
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
  return `<div id="root"><div class="customer-app"><a class="skip" href="#main">Skip</a><div class="shell"><div class="shell-main"><main class="home" id="main"><div class="home-map"><div class="home-map-canvas"></div></div><section class="home-card" style="height:160px">Nearby riders</section></main></div><nav class="shell-nav">Home</nav><div class="banner banner-update-host"><div class="banner-update" role="status"><span class="update-notice-copy"><strong>Update available</strong><span>A new version of Riders is ready.</span></span><button class="banner-update-refresh" type="button">Refresh</button></div></div><div class="confirm-dialog-backdrop" style="visibility:hidden"></div></div></div></div>`;
}

function locationNoticeMarkup(): string {
  return `<div id="root"><div class="customer-app"><div class="shell"><main class="home" id="main"><div class="home-map"><div class="location-notice" role="status"><h2>Location is off</h2><p>Enable location to see riders near you.</p><div class="location-notice-actions"><button type="button" class="location-notice-dismiss">Dismiss</button><button type="button" class="location-notice-enable">Enable location</button></div></div></div></main></div></div></div>`;
}

function parcelDetailsMarkup(): string {
  const progress = '<div class="book-progress"><div class="book-progress-track"><span class="book-progress-segment is-active"></span></div><p class="book-progress-step">Step 1 of 4</p></div>';
  const sender = `<main class="book" id="sender"><header class="book-header book-header--stop"><button type="button" class="book-back" aria-label="Back"></button><h1>Sender details</h1><p class="book-header-subtitle">Who is sending the parcel?</p></header><div class="book-scroll"><div class="book-column">${progress}<div class="book-actions"><button class="button" type="button">Continue</button></div></div></div></main>`;
  const parcel = `<main class="book" id="parcel"><header class="book-header book-header--parcel"><button type="button" class="book-back" aria-label="Back"></button><h1>Parcel details</h1></header><div class="book-scroll"><div class="book-column"><div class="book-progress"><div class="book-progress-track"><span class="book-progress-segment is-active"></span></div><p class="book-progress-step">Step 3 of 4</p></div><div class="book-fields book-parcel-fields"><fieldset class="book-block"><legend>What are you sending?</legend><div class="book-squares"><button type="button" class="is-selected">Parcel</button><button type="button">Document</button><button type="button">Food</button></div></fieldset><fieldset class="book-block"><legend>Delivery type</legend><div class="book-choices"><label><input type="radio" checked>Flexible</label><label><input type="radio">Urgent</label></div></fieldset><fieldset class="book-block"><legend>Currency</legend><div class="book-choices"><label><input type="radio" checked>USD</label><label><input type="radio">ZiG</label></div></fieldset><fieldset class="book-block"><legend>Payment method</legend><div class="book-choices"><label><input type="radio" checked>Cash</label><label><input type="radio">EcoCash</label></div><p class="book-payment-note"><svg class="book-payment-note-icon" viewBox="0 0 24 24"></svg><span>Payment is made directly to the rider.</span></p></fieldset></div><div class="message-with-action"><div class="book-actions"><button class="button" type="button">Continue</button></div></div></div></div></main>`;
  const review = `<main class="book" id="review"><header class="book-header book-header--review"><button type="button" class="book-back" aria-label="Back"></button><h1>Review</h1></header><div class="book-scroll"><div class="book-column"><div class="book-progress"><div class="book-progress-track"><span class="book-progress-segment is-active"></span></div><p class="book-progress-step">Step 4 of 4</p></div><div class="book-review"><div class="book-route"><div class="book-stop"><div class="book-stop-copy"><p class="stop-address"><svg class="stop-address-pin" aria-label="Pickup" viewBox="4 1 16 22"></svg>12 Samora Machel</p><p class="book-stop-hint">Use the side entrance</p><p class="book-stop-person">John Muti</p><p class="book-stop-person">+263 771234567</p></div></div><div class="book-stop"><div class="book-stop-copy"><p class="stop-address"><svg class="stop-address-pin" aria-label="Drop-off" viewBox="4 1 16 22"></svg>4 Jason Moyo</p><p class="book-stop-person">Mary Muti</p><p class="book-stop-person">+263 772345678</p></div></div></div><dl class="book-facts"><div><dt>Sending</dt><dd>Parcel</dd></div><div><dt>Delivery type</dt><dd>Flexible</dd></div><div><dt>Payment</dt><dd>Cash · USD</dd></div></dl><div class="book-price"><label class="book-offer"><span>Your offer</span><span class="book-offer-field"><input value="4.50"></span></label></div></div><div class="message-with-action"><div class="book-actions"><button class="button" type="button">Confirm booking</button></div></div></div></div></main>`;
  return `<div id="root"><div class="customer-app">${sender}${parcel}${review}</div></div><div data-theme="dark"><p class="book-payment-note"><span>Payment is made directly to the rider.</span></p><div class="book-review"><div class="book-stop-copy"><p class="stop-address">12 Samora Machel</p><p class="book-stop-hint">Use the side entrance</p></div></div></div>`;
}

function stopGroupsMarkup(): string {
  const stops = '<p class="delivery-stop delivery-stop-with-pin"><span class="delivery-stop-copy"><strong>John Muti</strong><span class="stop-address">12 Samora Machel</span><span class="delivery-stop-hint">Use the side entrance</span></span></p><p class="delivery-stop delivery-stop-with-pin"><span class="delivery-stop-copy"><strong>Mary Muti</strong><span class="stop-address">4 Jason Moyo</span></span></p>';
  const listStops = '<span class="delivery-stop delivery-stop-with-pin"><span class="stop-address">12 Samora Machel</span></span><span class="delivery-stop delivery-stop-with-pin"><span class="stop-address">4 Jason Moyo</span></span>';
  const facts = (name: string) => `<div class="delivery-facts-card" data-stop-group-case="${name}"><div class="facts-badge"><span class="delivery-labels">Parcel · Flexible</span><strong>#12345</strong></div>${stops}</div>`;
  return `<div id="root"><div class="customer-app">
    <section class="track-sheet"><div class="outcome">${facts('outcome')}</div></section>
    <div class="deliveries-sheet"><div class="parcel-sheet-head"><h2>Parcel details</h2><button type="button" class="parcel-sheet-close" aria-label="Close parcel details"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"></path></svg></button></div>${facts('modal')}</div>
    <section class="status-band">${facts('status')}</section>
    <section class="track-sheet"><div class="delivered-summary" data-stop-group-case="delivered">${stops}</div></section>
    <article class="delivery-card"><button class="delivery-card-open" data-stop-group-case="list">${listStops}</button></article>
  </div></div>`;
}

function bookMarkup(): string {
  return `<div id="root"><div class="customer-app"><main class="book" id="main"><header class="book-header"><h1>Send</h1></header><div class="book-scroll"><div class="book-column"><p>Pickup</p></div></div></main></div></div>`;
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
