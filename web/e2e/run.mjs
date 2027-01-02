// Drives the built app in a phone-sized browser. Run `npm run e2e`.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { barcodeVideo, services } from './fake.mjs';

const dir = mkdtempSync(join(tmpdir(), 'storehouse-e2e-'));
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
barcodeVideo(join(dir, 'cam.y4m'), '5000157024671');
const fake = await services(8191);
const URL = 'http://localhost:8190';
let log = '';
const server = spawn(process.env.STOREHOUSE_BIN ?? '../target/debug/storehouse', [], {
  env: { ...process.env, PORT: '8190', DATA_DIR: join(dir, 'data'), AI_BASE_URL: 'http://localhost:8191/v1', AI_MODEL: 'test-model', AI_API_KEY: 'k', PRODUCT_LOOKUP_URL: 'http://localhost:8191', NO_PROXY: 'localhost', NO_COLOR: '1' },
});
for (const s of [server.stdout, server.stderr]) s.on('data', (d) => (log += d));
for (let i = 0; i < 100 && !(await fetch(`${URL}/api/health`).catch(() => null)); i++) await new Promise((r) => setTimeout(r, 50));

const browser = await chromium.launch({
  ...(process.env.CHROMIUM && { executablePath: process.env.CHROMIUM }),
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${join(dir, 'cam.y4m')}`],
});
const problems = [];
async function phone(name, options = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-GB', timezoneId: 'Europe/London', permissions: ['camera'], ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  // Most of the app depends on today's date, so start every phone on the same one.
  await page.clock.install({ time: new Date('2026-12-22T10:00:00Z') });
  page.on('pageerror', (e) => problems.push(`${name}: ${e}`));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_INTERNET/.test(m.text()) && problems.push(`${name}: ${m.text()}`));
  const tap = (label, exact = false) => page.getByRole('button', { name: label, exact }).click();
  const see = (text) => page.getByText(text).first().waitFor();
  const shot = async (n) => shots && (await page.waitForTimeout(350), await page.screenshot({ path: join(shots, `${n}.png`) }));
  const signIn = async (email) => {
    await page.getByLabel('Your email').fill(email);
    await tap('Email me a code');
    await page.getByLabel('Your code').waitFor();
    const codes = [...log.matchAll(new RegExp(`${email}: (\\d{6})`, 'g'))];
    await page.getByLabel('Your code').fill(codes.at(-1)[1]);
    await tap('Sign in');
  };
  // Gives the file picker behind a photo button a real JPEG, as if the phone's camera took one.
  const pickPhoto = async (button) =>
    page.locator('label', { hasText: button }).locator('input[type=file]').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: await page.screenshot({ type: 'jpeg', quality: 50 }) });
  // A photo that has actually loaded, not the empty placeholder.
  const seePhoto = (alt) => page.waitForFunction((alt) => [...document.querySelectorAll(`img[alt="${alt}"]`)].some((i) => i.complete && i.naturalWidth > 0), alt);
  return { context, page, tap, see, shot, signIn, pickPhoto, seePhoto };
}
const step = (s) => console.log('·', s);

try {
  const a = await phone('Rowan');
  step('sign in and choose stickers');
  await a.page.goto(URL);
  await a.shot('01-sign-in');
  await a.signIn('rowan@example.com');
  await a.page.getByLabel('Your name').fill('Rowan');
  await a.tap('Carry on');
  await a.see('Want to see what to eat first');
  await a.shot('02-stickers');
  await a.tap('Yes, use stickers');
  await a.tap('Go to my stock');
  await a.see('Your shelves are empty');
  await a.shot('03-empty');

  step('scan a known barcode, read a clear date');
  fake.state.product = { product_name: 'Baked beans', brands: 'Heinz', quantity: '415g', categories_tags: ['en:canned-foods'] };
  fake.state.date = { dates: [{ day: 14, month: 3, year: 2027 }], sure: true, reason: '', type: 'best_before' };
  await a.tap('Add item');
  await a.see('Found it');
  await a.see('Heinz Baked beans');
  await a.see('415 g · Tins');
  await a.shot('04-found');
  // Open Food Facts had no picture for this one, so take our own.
  await a.pickPhoto('Add a photo');
  await a.seePhoto('Product photo');
  assert.equal(await a.page.getByText('Add a photo').count(), 0);
  await a.shot('04b-found-own-photo');
  await a.tap('Yes, that’s it');
  await a.page.locator('.shut:enabled').waitFor();
  await a.shot('05-date-camera');
  await a.tap('Take photo of the date');
  await a.see('14 March 2027');
  await a.see('in 3 months');
  await a.shot('06-confirm');
  await a.tap('Date is right');
  await a.tap('6', true);
  await a.page.getByLabel('Name the place').fill('Garage rack A');
  // The colour is shown before choosing where it goes, not only after saving.
  await a.page.getByRole('status').filter({ hasText: 'Red sticker' }).filter({ hasText: 'Suggested for 14 March 2027' }).waitFor();
  await a.shot('07-quantity');
  await a.tap('Save 6 to Garage rack A');
  await a.see('Grab 6 red stickers');
  await a.see('Jan–Jun 2027');
  await a.shot('08-added');

  step('scan it again: our own copy answers, and the same thing is topped up');
  fake.state.product = null;
  await a.tap('Add another');
  await a.see('Found it');
  await a.tap('Yes, that’s it');
  await a.page.locator('.shut:enabled').waitFor();
  await a.tap('Take photo of the date');
  await a.tap('Date is right');
  await a.tap('Save 1 to Garage rack A');
  await a.see('Grab a red sticker');
  await a.tap('Done');
  await a.see('7 × 415 g');
  await a.see('1 item');

  step('photograph a label, then choose between two possible dates');
  fake.state.label = { name: 'Farm shop damson jam', size: '340 g', category: 'Spreads' };
  fake.state.date = { dates: [{ day: 14, month: 9, year: 27 }, { day: 19, month: 9, year: 27 }], sure: false, reason: 'The second digit is smudged.', type: 'best_before' };
  fake.state.strict = false; // an AI service without structured output
  await a.page.route('**/api/lookup/*', (r) => r.fulfill({ json: { product: null } }));
  await a.tap('Add item');
  // The camera always shows our beans, so go through "Something else" instead.
  await a.see('Found it');
  await a.page.goBack();
  await a.page.evaluate(() => 0);
  await a.page.getByRole('button', { name: 'Something else' }).or(a.page.getByRole('button', { name: 'No barcode? Photograph label' })).first().click();
  await a.page.locator('.shut:enabled').waitFor();
  await a.shot('09-label');
  await a.tap('Take photo');
  await a.see('Check the details');
  assert.equal(await a.page.getByLabel('Name').inputValue(), 'Farm shop damson jam');
  await a.shot('10-check');
  await a.tap('Looks right');
  await a.page.locator('.shut:enabled').waitFor();
  await a.tap('Take photo of the date');
  await a.see('The second digit is smudged.');
  await a.shot('11-unsure');
  await a.tap('19 September 2027');
  await a.tap('Change the date');
  await a.tap('Earlier day');
  await a.see('18 September 2027');
  await a.tap('Use by');
  await a.tap('Date is right');
  await a.tap('Save 1 to Garage rack A');
  await a.see('Grab an orange sticker');
  await a.tap('Done');
  await a.see('Farm shop damson jam');
  assert.equal(fake.state.requests[0].auth, 'Bearer k');
  assert.equal(fake.state.requests[0].ask.model, 'test-model');

  const typed = async (p, name, date, { by = 'Best before', where } = {}) => {
    await p.page.goto(`${URL}/add/scan`);
    await p.tap('Type it in');
    await p.page.getByLabel('Name').fill(name);
    await p.tap('Looks right');
    if (!date) await p.tap('No date');
    else {
      await p.tap('Set by hand');
      await p.page.getByLabel('Or pick from the calendar').fill(date);
      await p.tap(by);
      await p.tap('Date is right');
    }
    if (where) {
      await p.tap('Somewhere else');
      await p.page.getByLabel('Or somewhere new').fill(where);
    }
  };
  step('type things in, with and without dates');
  // The camera would jump in with the barcode first, so cover it.
  await a.page.addInitScript(() => (navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('covered'))));
  await typed(a, 'Clear honey', null, { where: 'Pantry shelf 1' });
  await a.tap('Save 1 to Pantry shelf 1');
  await a.see('No sticker needed.');
  await typed(a, 'Fresh gnocchi', '2026-12-24', { by: 'Use by', where: 'Fridge' });
  await a.tap('Save 1 to Fridge');
  // Both are due before the colours start (1 Jan 2027), so neither gets one.
  await a.see('No sticker needed.');
  await typed(a, 'Smoked bacon', '2026-12-19', { by: 'Use by' });
  await a.tap('Save 1 to Fridge');
  await a.see('No sticker needed.');
  await a.tap('Done');

  step('back always leads out of adding, never round in a loop');
  await a.page.goto(`${URL}/add/scan`);
  await a.tap('Type it in');
  await a.page.getByLabel('Name').fill('Oat milk');
  await a.tap('Looks right');
  await a.tap('Set by hand');
  await a.page.getByLabel('Or pick from the calendar').fill('2027-04-01');
  await a.tap('Date is right');
  await a.see('How many?');
  const path = () => new globalThis.URL(a.page.url()).pathname;
  const seen = [];
  for (let i = 0; i < 8 && path().startsWith('/add'); i++) {
    const here = path();
    assert.ok(!seen.includes(here), `back came round to ${here} again: ${seen.join(' > ')}`);
    seen.push(here);
    await a.page.locator('.top .ib').first().click();
    await a.page.waitForFunction((was) => location.pathname !== was, here);
  }
  assert.equal(path(), '/', `back ended up at ${path()} after ${seen.join(' > ')}`);
  await a.see('Fresh gnocchi');
  assert.equal(await a.page.getByText('Oat milk').count(), 0, 'nothing was saved');

  step('a colour can come round again, and changing a colour leaves the shelf alone');
  // Like a household that only owns some colours: the last one is Red again.
  await a.page.goto(`${URL}/settings/stickers/pink`);
  await a.page.getByRole('button', { name: 'Red', exact: true }).click();
  await a.shot('13-edit-colour');
  await a.tap('Save sticker');
  await a.page.getByText('Match these to the stickers you own').waitFor();
  // Red is already on the beans for Jan–Jun 2027. This is Red for Jan–Jun 2030, and that's fine.
  await typed(a, 'Tinned butter', '2030-02-28');
  await a.page.getByRole('status').filter({ hasText: 'Red sticker' }).filter({ hasText: 'Suggested for 28 February 2030' }).waitFor();
  await a.tap('Save 1 to Fridge');
  await a.see('Grab a red sticker');
  assert.equal(await a.page.getByText(/still on/).count(), 0, 'no warning about older items');
  await a.shot('12-red-again');
  await a.tap('Done');
  await a.see('Fresh gnocchi');
  const reds = await a.page.locator('.stk', { hasText: 'Red' }).count();
  assert.ok(reds >= 2, 'both Reds are on the shelf');
  await a.page.goto(`${URL}/settings/stickers/red`);
  await a.page.getByRole('button', { name: 'White', exact: true }).click();
  await a.tap('Save sticker');
  await a.page.getByText('Match these to the stickers you own').waitFor();
  await a.page.goto(URL);
  await a.see('Fresh gnocchi');
  assert.equal(await a.page.locator('.stk', { hasText: 'Red' }).count(), reds, 'existing items keep their colour');
  await a.shot('15-stock');
  await a.tap('Sticker', true);
  await a.shot('16-filter');
  // Two stretches of dates are red, but it's one colour on the shelf.
  const dialog = a.page.getByRole('dialog');
  assert.equal(await dialog.getByRole('button', { name: /^Red/ }).count(), 1);
  await dialog.getByRole('button', { name: /^Red/ }).click();
  await a.see(`${reds} of 6`);
  await a.tap('Red', true);
  await dialog.getByRole('button', { name: /^No sticker/ }).click();
  await a.see('Clear honey');
  assert.equal(await a.page.locator('.stk').count(), 0);
  await a.tap('No sticker', true);
  await dialog.getByRole('button', { name: 'All' }).click();

  step('filter by expiry: quick choices, the dates for a colour, or any dates');
  const rowsAre = (n) => a.page.waitForFunction((n) => document.querySelectorAll('button.row').length === n, n);
  await a.tap('Expiry', true);
  await a.tap('Next 30 days');
  assert.equal(await a.page.getByLabel('To', { exact: true }).inputValue(), '2027-01-21');
  await a.tap('Show 1 item');
  await rowsAre(1);
  await a.see('Fresh gnocchi');
  await a.tap('Next 30 days');
  // White is what Jan–Jun 2027 gets now, but what's there still wears Red.
  await dialog.getByRole('button', { name: 'White Jan–Jun 27' }).click();
  assert.equal(await a.page.getByLabel('From', { exact: true }).inputValue(), '2027-01-01');
  await a.shot('16a-expiry');
  await dialog.getByRole('button', { name: /^Show/ }).click();
  await rowsAre(reds - 1);
  assert.equal(await a.page.locator('.stk', { hasText: 'Red' }).count(), reds - 1);
  await a.shot('16a-filtered');
  await a.tap('Jan–Jun 2027');
  await a.page.getByLabel('From', { exact: true }).fill('2029-01-01');
  await a.see('From is later than To.');
  await a.page.getByLabel('To', { exact: true }).fill('');
  await a.tap('Show 1 item');
  await rowsAre(1);
  await a.see('Tinned butter');
  await a.tap('From 1 Jan 2029');
  await a.tap('Clear', true);
  await rowsAre(6);

  step('pick another colour, or none, and it stays that way');
  await typed(a, 'Tomato puree', '2027-08-01', { where: 'Fridge' });
  await a.tap('Change sticker');
  await a.see('Orange is suggested for 1 August 2027.');
  await a.shot('16c-pick');
  await dialog.getByRole('button', { name: 'Blue', exact: true }).click();
  await a.see('Orange is suggested');
  await a.tap('Save 1 to Fridge');
  await a.see('Grab a blue sticker');
  await a.see('1 August 2027');
  assert.equal(await a.page.getByText('Jul–Dec').count(), 0, 'not the dates blue stands for');
  await a.shot('16d-chosen');
  await a.tap('Done');
  await a.page.getByText('Tomato puree').click();
  await a.page.getByText('Blue sticker', { exact: true }).waitFor();
  await a.shot('16e-item');
  await a.tap('Edit');
  await a.page.getByLabel('Best before date').fill('2028-02-01');
  await a.tap('Save changes');
  await a.see('1 February 2028');
  await a.page.getByText('Blue sticker', { exact: true }).waitFor();
  await a.tap('Change sticker');
  await a.tap('No sticker', true);
  await a.page.locator('.stcard').getByText('No sticker', { exact: true }).waitFor();
  await a.tap('Use the last one');
  await a.tap('All gone. Back to stock');
  await typed(a, 'Tomato puree', '2027-08-01', { where: 'Fridge' });
  await a.tap('Change sticker');
  await a.tap('No sticker', true);
  await a.tap('Save 1 to Fridge');
  await a.see('1 added to Fridge');
  assert.equal(await a.page.getByText(/sticker/i).count(), 0, 'nothing more about it');
  await a.tap('Done');
  await a.page.getByText('Tomato puree').click();
  await a.tap('Use the last one');
  await a.tap('All gone. Back to stock');

  step('removing a colour in the middle leaves a gap, and the others keep their dates');
  await a.page.goto(`${URL}/settings/stickers`);
  const list = () => a.page.locator('button.stcard').allInnerTexts();
  await a.page.locator('button.stcard').first().waitFor();
  const colours = await list();
  const green = colours.findIndex((c) => c.includes('Green'));
  await a.page.locator('button.stcard').nth(green).click();
  await a.tap('Remove this colour');
  await a.see('No colour');
  assert.deepEqual(await list(), colours.map((c, i) => (i === green ? c.replace('Green', 'No colour') : c)));
  await a.shot('16b-gap');
  await typed(a, 'Tinned peaches', '2028-08-01');
  await a.tap('Save 1 to');
  await a.see('You have no colour for this date.');
  await a.tap('Done');
  await a.page.getByText('Tinned peaches').click();
  await a.tap('Use the last one');
  await a.tap('All gone. Back to stock');
  await a.page.goto(`${URL}/settings/stickers`);
  await a.tap('No colour');
  await a.see('Use a colour here');
  await a.tap('Save sticker');
  await a.see('Match these to the stickers you own');
  assert.deepEqual(await list(), colours);

  step('invite a second person, who sees the same stock');
  await a.page.goto(URL);
  await a.page.getByRole('link', { name: 'Settings' }).click();
  await a.shot('17-settings');
  await a.tap('Invite someone');
  const link = await a.page.getByText(/\/join\//).textContent();
  await a.shot('18-invite');
  const b = await phone('Jo', { colorScheme: 'dark' });
  await b.page.goto(link);
  await b.see('Rowan invited you');
  await b.see('1 person, 6 items');
  await b.shot('19-join');
  await b.tap('Join and sign in');
  await b.signIn('jo@example.com');
  await b.page.getByLabel('Your name').fill('Jo');
  await b.tap('Carry on');
  await b.tap('Go to my stock');
  await b.see('7 × 415 g');
  await b.shot('20-stock-dark');
  // Rowan's own photo of the beans reached the server, so Jo's phone can show it too.
  await b.page.getByText('Heinz Baked beans').click();
  await b.seePhoto('Product photo');
  await b.tap('Back');
  await b.page.getByRole('link', { name: 'Settings' }).click();
  await b.see('Only the owner can change this');
  assert.equal(await b.page.getByRole('switch', { name: 'Use coloured stickers' }).count(), 0);

  step('both use some while Jo is offline, and it adds up');
  await b.page.getByRole('link', { name: 'Stock' }).click();
  await b.context.setOffline(true);
  await b.see('You’re offline.');
  await b.page.getByText('Heinz Baked beans').click();
  await b.tap('Use one');
  await b.see('Used one. 6 left.');
  await b.shot('21-used-dark');
  await b.tap('Use one');
  await b.see('5 left.');
  await b.tap('Undo');
  await b.tap('Use one');
  await a.page.goto(URL);
  await a.page.getByText('Heinz Baked beans').click();
  await a.tap('Use one');
  await a.see('Used one. 6 left.');

  step('add offline: the date photo waits, then comes back to be checked');
  fake.state.date = { dates: [{ day: null, month: 6, year: 2028 }], sure: true, reason: '', type: 'best_before' };
  await b.tap('Back');
  await b.page.getByText('You’re offline.').waitFor();
  await b.tap('Add item');
  await b.see('Found it');
  await b.tap('Yes, that’s it');
  await b.page.locator('.shut:enabled').waitFor();
  await b.tap('Take photo of the date');
  await b.see('We’ll read this when you’re back online');
  await b.shot('22-photo-saved');
  await b.tap('Carry on');
  await b.tap('Save 1 to');
  await b.see('once the date is read');
  await b.tap('Done');
  await b.see('Waiting to sync');
  await b.shot('23-offline');
  await b.context.setOffline(false);
  await b.page.getByText('You’re offline.').waitFor({ state: 'detached' });
  await b.see('4 × 415 g');
  for (let i = 0; i < 20 && !(await b.page.getByText('1 date to check').count()); i++) {
    await b.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await b.page.waitForTimeout(250);
  }
  await b.page.getByText('1 date to check').click();
  await b.see('30 June 2028');
  await b.see('Yellow sticker');
  await b.tap('Date is right');
  await b.see('Grab a yellow sticker');
  await b.see('Jan–Jun 2028');
  await b.tap('Done');

  step('expired food is thrown away, and shows in history');
  await a.page.goto(`${URL}/expiring`);
  await a.see('Past use by. Don’t eat it');
  await a.shot('24-expiring');
  await a.page.getByText('Smoked bacon').click();
  await a.tap('Throw one away');
  await a.tap('All gone. Back to stock');
  await a.page.getByRole('link', { name: 'History' }).click();
  await a.see('Threw away 1');
  // Used by both of them, one while offline, and one undone. There are some left, but it's all here.
  const used = a.page.locator('.used', { hasText: 'Heinz Baked beans' });
  await used.getByText('Used 3 × 415 g').waitFor();
  await used.locator('button[aria-expanded]').click();
  assert.deepEqual((await used.locator('li').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).sort(), ['Tue 22 Dec, Jo 2', 'Tue 22 Dec, Rowan 1']);
  await a.shot('25a-history');
  await a.shot('25-history');

  step('edit an item');
  await a.page.getByRole('link', { name: 'Stock' }).click();
  await a.page.getByText('Clear honey').click();
  await a.shot('26-details');
  await a.tap('Edit');
  await a.page.getByLabel('Quantity').fill('3');
  await a.page.getByLabel('Best before date').fill('2028-07-15');
  // Typed in with no photo, so add one now.
  await a.pickPhoto('Add photo');
  await a.seePhoto('Product photo');
  await a.see('Change photo');
  await a.shot('27-edit');
  await a.tap('Save changes');
  await a.see('15 July 2028');
  // A new date never changes the sticker, but it does change what's suggested.
  await a.page.getByText('No sticker', { exact: true }).waitFor();
  await a.tap('Change sticker');
  await a.see('Green is suggested for 15 July 2028.');
  await a.page.getByRole('dialog').getByRole('button', { name: 'Green', exact: true }).click();
  await a.page.getByText('Green sticker', { exact: true }).waitFor();
  await a.seePhoto('Product photo');
  await a.page.reload();
  await a.seePhoto('Product photo');

  step('open a pack, keep track of what is left, and finish it');
  await a.page.goto(URL);
  const lines = (name) => a.page.locator('button.row', { hasText: name });
  await lines('Clear honey').waitFor();
  const total = await a.page.locator('button.row').count();
  await lines('Clear honey').click();
  await a.tap('Open one');
  // The first time, it asks how long it keeps. After that it knows.
  await a.see('The packet usually says.');
  await a.tap('Keep the printed date');
  await a.see('That makes it 15 July 2028.');
  await a.tap('Open it', true);
  await a.see('Opened one. It has its own line in your stock. 2 still sealed.');
  await a.shot('27b-opened');
  await a.tap('Undo');
  await a.page.locator('b.cond[aria-live="polite"]', { hasText: /^3$/ }).waitFor();
  await a.page.goto(URL);
  await lines('Clear honey').waitFor();
  assert.equal(await a.page.locator('button.row').count(), total);
  await lines('Clear honey').click();
  await a.tap('Open one');
  const sheet = a.page.getByRole('dialog', { name: 'Open one' });
  await sheet.getByRole('button', { name: 'Keep the printed date', pressed: true }).waitFor();
  await sheet.getByRole('button', { name: 'Nearly full', pressed: true }).waitFor();
  await a.tap('Open it', true);
  await a.see('2 still sealed');
  await a.page.goto(URL);
  await lines('Open, nearly full').click();
  await a.see('Opened 22 December 2026');
  await a.page.getByText('Green sticker', { exact: true }).waitFor();
  await a.tap('A little left');
  await a.page.locator('b.cond[aria-live="polite"]', { hasText: 'A little left' }).waitFor();
  assert.equal(await a.page.getByRole('button', { name: /^Open/ }).count(), 0);
  await a.shot('27c-open-pack');

  // Already open when it's added: it never joins the sealed ones, or another open one.
  for (const left of ['About half', 'Nearly full']) {
    await typed(a, 'Garden peas', '2028-07-15', { where: 'Freezer' });
    await a.tap('Already open');
    await a.tap(left);
    await a.see('Not usually needed in the freezer');
    await a.shot('27d-add-open');
    await a.tap('Save open pack to Freezer');
    await a.see('Open pack added to Freezer');
    assert.equal(await a.page.getByText(/sticker/i).count(), 0);
  }
  await typed(a, 'Garden peas', '2028-07-15', { where: 'Freezer' });
  await a.tap('6', true);
  await a.tap('Save 6 to Freezer');
  await a.tap('Done');
  await lines('Garden peas').first().waitFor();
  assert.equal(await lines('Garden peas').count(), 3);
  await a.shot('27e-stock');
  await a.tap('Open', true);
  await a.page.waitForFunction(() => document.querySelectorAll('button.row').length === 3);
  await a.shot('27f-open-only');
  await a.tap('Open', true);
  await a.page.waitForFunction((n) => document.querySelectorAll('button.row').length === n, total + 4);

  await lines('Garden peas').filter({ hasText: 'about half' }).click();
  await a.tap('Move');
  await a.page.getByLabel(/somewhere new|Name the place/).fill('Garage freezer');
  await a.tap('Move 1 to Garage freezer');
  await a.see('Garage freezer');
  await a.tap('Edit');
  await a.tap('Sealed');
  await a.page.getByLabel('Quantity').waitFor();
  await a.tap('Already open');
  await a.shot('27g-edit-open');
  await a.tap('Save changes');
  await a.tap('All gone');
  await a.see('All used up.');
  await a.tap('Undo');
  await a.tap('All gone');
  await a.tap('All gone. Back to stock');
  // Used up in one go from here on, so the steps below find what they expect.
  await lines('Open, a little left').click();
  await a.tap('All gone');
  await a.tap('All gone. Back to stock');
  await b.page.goto(URL);
  await b.see('Open, nearly full');

  step('something opened in the fridge has to be used within days');
  await typed(a, 'Houmous', '2027-01-04', { by: 'Use by', where: 'Fridge' });
  await a.tap('One more');
  await a.tap('Save 2 to Fridge');
  await a.tap('Done');
  await lines('Houmous').click();
  await a.tap('Open one');
  await a.tap('3 days');
  await a.see('That makes it 25 December 2026.');
  await a.shot('27h-within');
  await a.tap('Open it', true);
  await a.see('Opened one. Use by 25 December 2026.');
  await a.page.goto(URL);
  await lines('Houmous').filter({ hasText: '25 Dec' }).click();
  await a.see('Expires in 3 days');
  await a.see('Printed date 4 January 2027');
  await a.shot('27i-opened-fridge');
  // It turns out it was opened yesterday.
  await a.tap('Change how long it keeps');
  await a.tap('Yesterday');
  await a.tap('Save', true);
  await a.see('24 December 2026');
  await a.see('Opened 21 December 2026');
  // Closing it puts the printed date back, and it remembers 3 days for next time.
  await a.tap('Edit');
  await a.tap('Sealed');
  await a.tap('Save changes');
  await a.see('4 January 2027');
  assert.equal(await a.page.getByText('Printed date').count(), 0);
  await a.tap('Open it');
  await a.see('That makes it 25 December 2026.');
  await a.page.getByRole('dialog').getByRole('button', { name: 'Open it' }).click();
  await a.see('Opened. Use by 25 December 2026.');
  await a.tap('Undo');
  await a.see('Expires in 13 days');
  // Added when it's already open. It knows the days here too.
  await typed(a, 'Houmous', '2027-01-06', { by: 'Use by' });
  await a.tap('Already open');
  await a.see('When was it opened?');
  await a.tap('Yesterday');
  await a.shot('27j-add-open-fridge');
  await a.tap('Save open pack to Fridge');
  await a.see('Use by 24 December 2026');

  step('freeze some, then defrost it');
  await a.page.goto(URL);
  await lines('Houmous').filter({ hasText: '4 Jan' }).first().click();
  await a.tap('Freeze it');
  await a.see('Use it within');
  await a.shot('27k-freeze');
  await a.page.getByLabel(/somewhere new/).fill('Kitchen freezer');
  await a.tap('Freeze it in Kitchen freezer');
  await a.see('Frozen.');
  await a.see('22 March 2027');
  await a.see('Frozen 22 December 2026');
  await a.shot('27l-frozen');
  await a.tap('Undo');
  await a.see('Expires in 13 days');
  await a.tap('Freeze it');
  await a.page.getByLabel(/somewhere new/).fill('Kitchen freezer');
  await a.tap('Freeze it in Kitchen freezer');
  await a.tap('Defrost it');
  await a.shot('27m-defrost');
  await a.tap('Defrost it in Fridge');
  await a.see('Defrosting.');
  await a.see('23 December 2026');
  await a.see('Expires tomorrow');
  assert.equal(await a.page.getByRole('button', { name: /^(Freeze|Defrost)/ }).count(), 0, 'not frozen twice');
  // Finish what's left, so the steps below find what they expect.
  for (let left = 3; left; left--) {
    await a.page.goto(URL);
    await lines('Houmous').first().waitFor();
    assert.equal(await lines('Houmous').count(), left);
    await lines('Houmous').first().click();
    await a.tap(/^(All gone|Use the last one)$/);
    await a.tap('All gone. Back to stock');
  }

  step('homemade things go by the day they were frozen');
  const homemade = async (name, on, months) => {
    await a.page.goto(`${URL}/add/scan`);
    await a.tap('Type it in');
    await a.page.getByLabel('Name').fill(name);
    await a.tap('Looks right');
    await a.tap('Set by hand');
    await a.tap('Frozen on');
    await a.see('Frozen today');
    await a.page.getByLabel('Or pick from the calendar').fill(on);
    if (months) await a.tap(months);
    await a.shot('27n-homemade');
    await a.tap('Date is right');
    await a.see('How many?');
  };
  for (const [on, qty] of [['2026-10-12', 'One more'], ['2026-10-12', 'One fewer'], ['2026-08-03', 'One fewer']]) {
    await homemade('Chilli', on);
    await a.tap(qty);
    await a.tap('Somewhere else');
    await a.tap('Freezer', true);
    await a.tap(/^Save \d to Freezer/);
    await a.see(on === '2026-10-12' ? 'Frozen 12 October 2026' : 'Frozen 3 August 2026');
  }
  await homemade('Fish pie', '2026-12-01', '3 months');
  await a.tap(/^Save 1 to Freezer/);
  await a.tap('Done');
  await lines('Fish pie').filter({ hasText: 'frozen 1 Dec' }).filter({ hasText: '1 Mar' }).waitFor();
  // The two frozen on the same day share a line, and the oldest comes first.
  const chilli = await lines('Chilli').allInnerTexts();
  assert.deepEqual(chilli.map((t) => t.replace(/\s+/g, ' ')), ['Chilli 1 Freezer Frozen 3 Aug 2026', 'Chilli 3 Freezer Frozen 12 Oct 2026']);
  await a.tap('Expiry', true);
  await a.page.getByRole('dialog').getByRole('button', { name: /^Frozen/ }).click();
  await a.tap('Show 3 items');
  await a.page.waitForFunction(() => document.querySelectorAll('button.row').length === 3);
  await a.shot('27o-frozen-list');
  await a.tap('Frozen', true);
  await a.tap('Clear', true);
  await lines('Chilli').first().click();
  await a.see('3 August 2026');
  await a.shot('27p-homemade-item');
  await a.tap('Edit');
  await a.page.getByLabel('Frozen on').fill('2026-08-04');
  await a.tap('Save changes');
  await a.see('4 August 2026');
  await a.tap('Defrost it');
  await a.tap('Defrost it in Fridge');
  await a.see('Expires tomorrow');
  assert.equal(await a.page.getByText('Printed date').count(), 0);
  for (const name of ['Chilli', 'Chilli', 'Fish pie']) {
    await a.page.goto(URL);
    await lines(name).first().click();
    await a.tap('Edit');
    await a.tap('Remove from stock');
    await a.page.waitForURL(`${URL}/`);
  }

  step('home canning goes by the day it was sealed');
  await a.page.goto(`${URL}/add/scan`);
  await a.tap('Type it in');
  await a.page.getByLabel('Name').fill('Beef stew');
  await a.tap('Looks right');
  await a.tap('Set by hand');
  await a.tap('Sealed on');
  await a.page.getByLabel('Or set the best before date yourself').fill('2034-05-20');
  await a.tap('Date is right');
  await a.tap(/^Pantry shelf 1/);
  await a.see('This date is past your last colour');
  await a.tap(/^Save 1 to/);
  await a.see('Best before 20 May 2034');
  await a.tap('Done');
  await lines('Beef stew').click();
  await a.tap('Use the last one');
  await a.tap('All gone. Back to stock');
  for (const [on, months, n] of [['2026-10-03', '1 year', 4], ['2025-08-01', 'No date', 1]]) {
    await a.page.goto(`${URL}/add/scan`);
    await a.tap('Type it in');
    await a.page.getByLabel('Name').fill('Beef stew');
    await a.tap('Looks right');
    await a.tap('Set by hand');
    await a.tap('Sealed on');
    await a.see('Sealed today');
    await a.page.getByLabel('Or pick from the calendar').fill(on);
    if (n === 4) {
      const by = a.page.getByLabel('Or set the best before date yourself');
      assert.equal(await by.inputValue(), '2027-10-03');
      await a.tap('10 years');
      assert.equal(await by.inputValue(), '2036-10-03');
      await by.fill('2034-05-20');
      assert.equal(await a.page.getByRole('group', { name: 'Use within' }).locator('[aria-pressed=true]').count(), 0);
    }
    await a.page.locator('.scroll').evaluate((e) => e.scrollTo(0, e.scrollHeight));
    await a.shot(`27q-sealed-${n}`);
    await a.tap(months, true);
    await a.tap('Date is right');
    await a.tap(String(n), true);
    await a.tap(/^Pantry shelf 1/);
    await a.see(n === 1 ? 'There’s no date to go by' : 'Suggested for 3 October 2027');
    await a.tap(`Save ${n} to Pantry shelf 1`);
    await a.see(n === 1 ? 'Sealed 1 August 2025' : 'Grab 4 orange stickers');
    await a.tap('Done');
  }
  await a.tap('Expiry', true);
  await a.tap('Sealed at home');
  await a.tap('Show 2 items');
  await a.page.waitForFunction(() => document.querySelectorAll('button.row').length === 2);
  assert.deepEqual((await lines('Beef stew').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['Orange Beef stew 4 Pantry shelf 1, sealed 3 Oct 3 Oct 2027', 'Beef stew 1 Pantry shelf 1 Sealed 1 Aug 2025']);
  await a.shot('27r-sealed-list');
  await lines('Beef stew').first().click();
  await a.see('Sealed 3 October 2026');
  await a.shot('27s-sealed-item');
  assert.equal(await a.page.getByRole('button', { name: /^Freeze/ }).count(), 0, 'jars stay out of the freezer');
  await a.tap('Open one');
  await a.see('Keep it in the fridge once it’s open.');
  await a.tap('A little left');
  await a.shot('27s-open-one');
  await a.tap('3 days', true);
  await a.tap('Open it', true);
  await a.see('Use by 25 December 2026');
  await a.page.goto(URL);
  await lines('Open, a little left').filter({ hasText: 'Beef stew' }).click();
  await a.see('Best before 3 October 2027 until opened');
  await a.shot('27t-sealed-open');
  await a.tap('Edit');
  assert.equal(await a.page.getByLabel(/^Sealed on/).inputValue(), '2026-10-03');
  await a.tap('Cancel');
  for (let i = 0; i < 3; i++) {
    await a.page.goto(URL);
    await lines('Beef stew').first().click();
    await a.tap('Edit');
    await a.tap('Remove from stock');
    await a.page.waitForURL(`${URL}/`);
  }

  step('a jar with no date can be given a best before later, by typing it');
  // Month first, as the browser here has it. Typed a key at a time, as people do.
  const type = async (label, keys) => {
    const box = a.page.getByLabel(label);
    await box.click({ position: { x: 20, y: 30 } });
    await a.page.keyboard.type(keys, { delay: 20 });
    return box;
  };
  const jar = async () => {
    await a.page.goto(`${URL}/add/scan`);
    await a.tap('Type it in');
    await a.page.getByLabel('Name').fill('Pickled onions');
    await a.tap('Looks right');
    await a.tap('Set by hand');
    await a.tap('Sealed on');
  };
  await jar();
  await a.tap('No date', true);
  const own = await type('Or set the best before date yourself', '05012029');
  assert.equal(await own.inputValue(), '2029-05-01');
  const sealedOn = await type('Or pick from the calendar', '12312025');
  assert.equal(await sealedOn.inputValue(), '2025-12-31', 'not held back to today halfway through');
  await a.see('31 December 2025');
  await type('Or pick from the calendar', '12312027');
  await a.page.keyboard.press('Tab');
  await a.page.keyboard.press('Tab');
  await a.page.getByLabel('Or set the best before date yourself').focus();
  assert.equal(await sealedOn.inputValue(), '2026-12-22', 'nothing is sealed in the future');
  await jar();
  await a.tap('No date', true);
  await a.tap('Date is right');
  await a.tap(/^Save 1 to/);
  await a.see('Sealed 22 December 2026');
  await a.tap('Done');
  await lines('Pickled onions').click();
  await a.tap('Edit');
  await a.tap('Use by', true);
  await a.page.getByLabel('Use by date').waitFor();
  await a.tap('Best before', true);
  await type('Best before date', '05012029');
  await a.shot('27v-edit-date');
  await a.tap('Save changes');
  await a.see('1 May 2029');
  await a.see('Sealed 22 December 2026');
  await a.page.reload();
  await a.see('1 May 2029');
  await a.tap('Open it');
  const last = a.page.getByRole('dialog', { name: 'Open it' });
  await last.getByRole('button', { name: 'About half' }).click();
  await last.getByRole('button', { name: '7 days' }).click();
  await last.getByRole('button', { name: 'Open it' }).click();
  await a.page.locator('b.cond[aria-live="polite"]', { hasText: 'About half' }).waitFor();
  await a.tap('All gone');
  await a.tap('All gone. Back to stock');

  step('move some of something to another place, then put it back');
  await a.page.goto(URL);
  const beans = (where) => a.page.locator('button.row', { hasText: 'Heinz Baked beans' }).filter({ hasText: where }).first();
  const qty = async () => Number(await a.page.locator('b.cond[aria-live="polite"]').first().textContent());
  await beans('Garage rack A').click();
  const before = await qty();
  assert.ok(before > 1, 'needs more than one to split');
  await a.tap('Move');
  await a.see(`From Garage rack A (${before} there)`);
  await a.tap('Pantry shelf 1', true);
  await a.shot('27b-move');
  await a.tap('Move 1 to Pantry shelf 1');
  await a.page.getByRole('button', { name: 'Move', exact: true }).waitFor();
  assert.equal(await qty(), before - 1, 'the rest stay where they were');
  await a.page.goto(URL);
  await beans('Pantry shelf 1').click();
  assert.equal(await qty(), 1);
  // All of it back onto the same beans with the same date, so it joins them.
  await a.tap('Move');
  await a.tap('Garage rack A', true);
  await a.tap('Move 1 to Garage rack A');
  await a.page.waitForURL(/\/item\/[^/]+$/);
  await a.page.getByRole('button', { name: 'Move', exact: true }).waitFor();
  assert.equal(await qty(), before, 'back together');
  await a.page.goto(`${URL}/history`);
  await a.page.getByRole('heading', { name: 'History' }).waitFor();
  await a.see('Used 3 × 415 g');
  await a.shot('27u-history');

  step('connect another app by signing in and allowing it, then disconnect it');
  // What Claude or ChatGPT does: find out how to sign in, register, then send the person to allow it.
  const denied = await fetch(`${URL}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get('www-authenticate'), /resource_metadata=/);
  const meta = await fetch(`${URL}/.well-known/oauth-authorization-server`).then((r) => r.json());
  const callback = 'http://localhost:8191/callback';
  const { client_id } = await fetch(meta.registration_endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Meal planner', redirect_uris: [callback] }),
  }).then((r) => r.json());
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const ask = new URLSearchParams({ response_type: 'code', client_id, redirect_uri: callback, code_challenge: challenge, code_challenge_method: 'S256', state: 's1', resource: `${URL}/mcp` });
  await a.page.goto(`${meta.authorization_endpoint}?${ask}`);
  await a.see('Connect Meal planner?');
  await a.see('localhost wants to see what your household has in stock');
  await a.shot('29-connect');
  await a.tap('Allow', true);
  await a.page.waitForURL(/localhost:8191\/callback/);
  const back = new globalThis.URL(a.page.url()).searchParams;
  assert.equal(back.get('state'), 's1');
  const tokens = await fetch(meta.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: back.get('code'), client_id, redirect_uri: callback, code_verifier: verifier }),
  }).then((r) => r.json());
  const stock = (token) =>
    fetch(`${URL}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_stock', arguments: { search: 'honey' } } }),
    });
  assert.match(await stock(tokens.access_token).then((r) => r.text()), /Clear honey/);
  await a.page.goto(`${URL}/settings/apps`);
  await a.see('Meal planner');
  await a.shot('29b-apps');
  a.page.once('dialog', (d) => void d.accept());
  await a.tap('Disconnect Meal planner');
  await a.see('Nothing is connected yet.');
  assert.equal((await stock(tokens.access_token)).status, 401, 'disconnected');

  step('stickers off leaves no trace outside settings');
  await a.page.goto(`${URL}/settings`);
  await a.page.getByRole('switch', { name: 'Use coloured stickers' }).click();
  await a.page.getByRole('switch', { name: 'Use coloured stickers', checked: false }).waitFor();
  for (const path of ['/', '/expiring', '/history']) {
    await a.page.goto(URL + path);
    await a.page.locator('.nav').waitFor();
    assert.doesNotMatch(await a.page.locator('body').innerText(), /sticker|colour/i, path);
    assert.equal(await a.page.locator('.stk').count(), 0);
  }
  await a.page.goto(URL);
  await a.shot('28-stock-plain');

  step('switching stickers on again brings them back, and a new colour can go on something without one');
  await a.page.goto(`${URL}/settings`);
  await a.page.getByRole('switch', { name: 'Use coloured stickers' }).click();
  await a.page.getByRole('switch', { name: 'Use coloured stickers', checked: true }).waitFor();
  await typed(a, 'Basmati rice', '2030-09-30');
  await a.tap('Save 1 to');
  await a.see('This date is past your last sticker colour.');
  await a.page.goto(`${URL}/settings/stickers/new`);
  await a.tap('Save sticker');
  await a.page.getByText('Match these to the stickers you own').waitFor();
  await a.page.goto(URL);
  await a.page.getByText('Basmati rice').click();
  await a.page.locator('.stcard').getByText('No sticker', { exact: true }).waitFor();
  await a.shot('28b-no-sticker');
  await a.tap('Change sticker');
  const [, fits] = (await a.page.getByText(/is suggested for 30 September 2030/).innerText()).match(/^(\w+)/);
  await a.page.getByRole('dialog').getByRole('button', { name: fits, exact: true }).click();
  await a.page.getByText(`${fits} sticker`, { exact: true }).waitFor();
  await a.page.reload();
  await a.page.getByText(`${fits} sticker`, { exact: true }).waitFor();

  step('opens with no connection at all');
  await b.page.evaluate(() => navigator.serviceWorker.ready.then(() => 0));
  await b.page.reload();
  await b.see('Heinz Baked beans');
  await b.context.setOffline(true);
  await b.page.reload();
  await b.see('Heinz Baked beans');

  assert.deepEqual(problems, []);
  console.log('All good');
} catch (e) {
  for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) {
    console.log(`--- phone ${i} at ${p.url()}\n${await p.locator('body').innerText().catch(() => '')}`);
    if (shots) await p.screenshot({ path: join(shots, `fail-${i}.png`) }).catch(() => {});
  }
  console.log(log.split('\n').filter((l) => /WARN|ERROR/.test(l)).slice(-15).join('\n'), problems);
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
}
