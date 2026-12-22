/** Dates are plain `YYYY-MM-DD` strings throughout, so time zones can't shift them. */
export const locale = navigator.language || 'en-GB';

export const toDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y!, m! - 1, d!);
};
export const toIso = (d: Date) => `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => toIso(new Date());

export const daysUntil = (iso: string, from = today()) => Math.round((toDate(iso).getTime() - toDate(from).getTime()) / 864e5);

/** Moves by whole months, stopping at the end of shorter ones. */
export function addMonths(iso: string, n: number) {
  const d = toDate(iso);
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate();
  return toIso(new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last)));
}
export function addDays(iso: string, n: number) {
  const d = toDate(iso);
  return toIso(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

const fmt = (o: Intl.DateTimeFormatOptions) => {
  const f = new Intl.DateTimeFormat(locale, o);
  return (d: string | number) => f.format(typeof d === 'string' ? toDate(d) : d);
};
export const dayMonth = fmt({ day: 'numeric', month: 'short' });
export const year = fmt({ year: 'numeric' });
export const full = fmt({ day: 'numeric', month: 'long', year: 'numeric' });
export const weekday = fmt({ weekday: 'short', day: 'numeric', month: 'short' });
export const monthYear = fmt({ month: 'long', year: 'numeric' });
const month = fmt({ month: 'short' });

/** "Jan–Jun 2027", or full dates when a period doesn't start on the 1st. */
export function period(start: string, end: string) {
  const wholeMonths = start.endsWith('-01') && addDays(end, 1).endsWith('-01');
  const same = year(start) === year(end);
  if (!wholeMonths) return `${dayMonth(start)}${same ? '' : ` ${year(start)}`} – ${dayMonth(end)} ${year(end)}`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${month(start)} ${year(start)}`;
  return `${month(start)}${same ? '' : ` ${year(start)}`}–${month(end)} ${year(end)}`;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export function span(days: number) {
  const n = Math.abs(days);
  if (n < 21) return plural(n, 'day');
  if (n < 60) return plural(Math.round(n / 7), 'week');
  if (n < 700) return plural(Math.round(n / 30.4), 'month');
  return plural(Math.floor(n / 365), 'year');
}
export function relative(iso: string) {
  const n = daysUntil(iso);
  return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n < 0 ? `${span(n)} ago` : `in ${span(n)}`;
}
