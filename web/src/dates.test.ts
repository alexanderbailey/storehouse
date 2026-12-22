import { expect, test } from 'vitest';
import { addMonths, daysUntil, period, span } from './dates';

test('months keep to the end of short months', () => {
  expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
  expect(addMonths('2027-01-01', -6)).toBe('2026-07-01');
});
test('days are counted across a clock change', () => {
  expect(daysUntil('2027-04-01', '2027-03-20')).toBe(12);
});
test('periods and gaps read naturally', () => {
  expect(period('2027-01-01', '2027-06-30')).toMatch(/^Jan.Jun 2027$/);
  expect(span(1)).toBe('1 day');
  expect(span(-3)).toBe('3 days');
});
