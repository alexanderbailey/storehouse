// @ts-expect-error The app has no Node types; only this test reads a file.
import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { defaultStickers, loadRules } from '../rules';
import { chooseFor, getDraft, start, stickerFor } from './draft';

await loadRules(readFileSync(new URL('../rules/rules.wasm', import.meta.url)));
vi.useFakeTimers({ now: new Date('2026-12-22T10:00:00') });

const setting = { on: true, config: defaultStickers('2026-12-22') };
const [red, orange] = ['2027-03-14', '2027-09-01'].map((expiry) => stickerFor({ expiry, location: 'Cupboard', wore: null }, setting).sticker!);
const outcome = () => {
  const { sticker, why } = stickerFor(getDraft()!, setting);
  return [sticker?.name ?? 'none', why];
};

test('goes along with the suggestion until they choose', () => {
  start({ expiry: '2027-03-14', location: 'Cupboard' });
  expect(outcome()).toEqual(['Red', undefined]);
  chooseFor(getDraft()!, setting, orange!);
  expect(outcome()).toEqual(['Orange', 'chosen']);
  chooseFor(getDraft()!, setting, null);
  expect(outcome()).toEqual(['none', 'chosen']);
  // Picking what was suggested is the same as never having chosen.
  chooseFor(getDraft()!, setting, red!);
  expect(getDraft()!.sticker).toBeUndefined();
});
test('nothing in a freezer gets one unless asked for', () => {
  start({ expiry: '2027-03-14', location: 'Garage freezer' });
  expect(outcome()).toEqual(['none', 'freezer']);
  chooseFor(getDraft()!, setting, red!);
  expect(outcome()).toEqual(['Red', 'chosen']);
});
test('something already wearing one keeps it, whatever its date turns out to be', () => {
  start({ expiry: '2027-03-14', location: 'Cupboard', wore: orange, sticker: orange });
  expect(outcome()).toEqual(['Orange', 'on']);
  expect(stickerFor(getDraft()!, { ...setting, on: false }).sticker).toEqual(orange);
});
