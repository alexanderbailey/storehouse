// @ts-expect-error The app has no Node types; only this test reads a file.
import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import { affected, asShown, chooseSticker, loadRules, stickerSchedule, stickerWindows, withoutColour, type StickerConfig } from './index';

beforeAll(() => loadRules(readFileSync(new URL('./rules.wasm', import.meta.url))));

const today = '2026-12-23';
// Started a year ago, so the first two have had their turn and are shown last, for 2030.
const names = ['Pink', 'Red', 'Pink', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple'];
const config: StickerConfig = { start: '2025-07-01', colours: names.map((name, i) => ({ id: `c${i}`, name, bg: '#c4231c', months: 6 })) };
const shown = (c: StickerConfig) => stickerWindows(c, today).map((w) => `${w.name} ${w.start}`);
const without = (c: StickerConfig, id: string) => withoutColour(asShown(c, today), id, today);

test('storing colours in the order shown changes nothing', () => {
  const same = asShown(config, today);
  expect(shown(same)).toEqual(shown(config));
  for (const date of ['2026-06-30', '2026-12-31', '2027-03-01', '2029-12-31', '2030-02-01', '2030-12-31', '2031-01-01', '2031-07-01'])
    expect(chooseSticker(same, date, today)).toEqual(chooseSticker(config, date, today));
});
test('removing the last colours shown leaves the others where they are', () => {
  const before = shown(config);
  expect(before.slice(-2)).toEqual(['Pink 2030-01-01', 'Red 2030-07-01']);
  const noRed = without(config, 'c1');
  expect(shown(noRed)).toEqual(before.slice(0, 8));
  expect(shown(without(noRed, 'c0'))).toEqual(before.slice(0, 7));
});
test('colours that have not started yet stay as they are', () => {
  const later = { ...config, start: '2027-01-01' };
  expect(asShown(later, today)).toEqual(later);
});
test('removing any colour leaves the others where they are', () => {
  const before = shown(config);
  asShown(config, today).colours.forEach((c, i) => {
    expect(shown(without(config, c.id))).toEqual(before.filter((_, j) => j !== i));
  });
  // Orange, in the middle, leaves a gap that can be filled again.
  const gap = without(config, 'c4');
  expect(chooseSticker(gap, '2027-08-01', today)).toEqual({ status: 'gap' });
  expect(stickerSchedule(gap, today).length).toBe(9);
  // Taking out the ones before it as well leaves nothing to fill, so they start later instead.
  const late = without(without(gap, 'c2'), 'c3');
  expect(late).toMatchObject({ start: '2028-01-01' });
  expect(shown(late)).toEqual(before.slice(3));
  expect(chooseSticker(late, '2026-12-31', today)).toEqual({ status: 'past' });
});
test('the last colour left cannot be removed', () => {
  const one = { ...config, colours: config.colours.slice(0, 1) };
  expect(without(one, 'c0').colours.length).toBe(1);
});
test('changing a colour asks only about things wearing it', () => {
  const now = asShown(config, today);
  const item = (id: string, expiry: string) => {
    const c = chooseSticker(now, expiry, today);
    return { id, expiry, worn: c.status === 'ok' ? c.sticker : null };
  };
  const items = [item('red27', '2027-03-01'), item('orange', '2027-08-01'), item('red30', '2030-08-31'), { id: 'none', expiry: '2027-08-01', worn: null }];
  const ids = (to: StickerConfig, from = now) => {
    const { ask, redate } = affected(from, to, items, today);
    return [ask.map((s) => `${s.id} ${s.to?.name ?? 'none'}`), redate.map((s) => s.id)];
  };
  const edit = (c: StickerConfig, id: string, v: object) => ({ ...c, colours: c.colours.map((x) => (x.id === id ? { ...x, ...v } : x)) });
  expect(ids(now)).toEqual([[], []]);
  // The colours start again from pink straight after the last one.
  expect(ids(withoutColour(now, 'c1', today))).toEqual([['red30 Pink'], []]);
  expect(ids(withoutColour(now, 'c4', today))).toEqual([['orange none'], []]);
  const blue = edit(now, 'c4', { name: 'Black', bg: '#151817' });
  expect(ids(blue)).toEqual([['orange Black'], []]);
  // Kept orange last time, so another change to that colour doesn't ask again, and going back is quiet.
  expect(ids(edit(blue, 'c4', { name: 'White', bg: '#ffffff' }), blue)).toEqual([[], []]);
  expect(ids(now, blue)).toEqual([[], []]);
  // Still the right colours, only for longer or shifted by a month.
  expect(ids(edit(now, 'c4', { months: 7 }))).toEqual([[], ['orange', 'red30']]);
});
