// Book Us: the restrictions an organizer sets ("weekdays, 10 to 4, next two weeks, one hour").
import { addDays, localDate } from '../booking-lib/time.mjs';

export class InputError extends Error {}

export const MAX_RANGE_DAYS = 60;
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const isHhmm = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

export function isTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function cleanText(s, max) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Defaults for a new group: next 14 days, weekdays, 10 AM to 4 PM, one hour. */
export function defaultConstraints(tz = 'America/New_York', now = Date.now()) {
  const today = localDate(now, tz);
  return { timeZone: tz, durationMin: 60, dateFrom: addDays(today, 1), dateTo: addDays(today, 14), days: [1, 2, 3, 4, 5], windowStart: '10:00', windowEnd: '16:00' };
}

/** Throws InputError with a plain-English message; returns a clean copy. */
export function validateConstraints(c, now = Date.now()) {
  if (!c || typeof c !== 'object') throw new InputError('Missing meeting details.');
  const out = {};
  if (!isTimeZone(c.timeZone)) throw new InputError('Please pick a time zone.');
  out.timeZone = c.timeZone;
  const dur = Number(c.durationMin);
  if (!Number.isInteger(dur) || dur < 15 || dur > 480) throw new InputError('Meeting length must be between 15 minutes and 8 hours.');
  out.durationMin = dur;
  if (!isDate(c.dateFrom) || !isDate(c.dateTo)) throw new InputError('Please pick a start and end date.');
  if (c.dateTo < c.dateFrom) throw new InputError('The end date is before the start date.');
  const span = (Date.parse(c.dateTo) - Date.parse(c.dateFrom)) / 86400000 + 1;
  if (span > MAX_RANGE_DAYS) throw new InputError(`Please pick a date range of ${MAX_RANGE_DAYS} days or less.`);
  if (c.dateTo < localDate(now, out.timeZone)) throw new InputError('That date range is already over.');
  out.dateFrom = c.dateFrom;
  out.dateTo = c.dateTo;
  const days = Array.isArray(c.days) ? [...new Set(c.days.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort() : [];
  if (!days.length) throw new InputError('Pick at least one day of the week.');
  out.days = days;
  if (!isHhmm(c.windowStart) || !isHhmm(c.windowEnd)) throw new InputError('Please set the earliest and latest times.');
  if (toMin(c.windowEnd) - toMin(c.windowStart) < dur) throw new InputError('The time window is shorter than the meeting.');
  out.windowStart = c.windowStart;
  out.windowEnd = c.windowEnd;
  return out;
}

/** "Weekdays, 10:00 AM to 4:00 PM, Jan 5 to Jan 16, 60 min" (for invite pages and AI summaries). */
export function describeConstraints(c) {
  const t = (hhmm) => {
    const h = Number(hhmm.slice(0, 2));
    const m = hhmm.slice(3);
    return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
  };
  const d = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const key = c.days.join(',');
  const days = key === '1,2,3,4,5' ? 'Weekdays' : key === '0,6' ? 'Weekends' : key === '0,1,2,3,4,5,6' ? 'Any day' : c.days.map((x) => DAY_NAMES[x]).join(', ');
  return `${days}, ${t(c.windowStart)} to ${t(c.windowEnd)}, ${d(c.dateFrom)} to ${d(c.dateTo)}, ${c.durationMin} min`;
}

export { toMin };
