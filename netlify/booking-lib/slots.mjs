// Glue: validate a request, pull the day's calendar, run the engine with real drive times.
import { computeSlots } from './engine.mjs';
import { listBusyEvents, driveMinutes, withDefaultCity } from './google.mjs';
import { zonedTime, addDays, localDate, weekday } from './time.mjs';
import { missingSettings } from './config.mjs';
import { cleanPlace, InputError } from './sanitize.mjs';

export class BadRequest extends Error {}

export function bookableDates(cfg, now = Date.now()) {
  const today = localDate(now, cfg.timeZone);
  const out = [];
  for (let i = 0; i <= cfg.horizonDays; i++) {
    const d = addDays(today, i);
    if (cfg.workDays.includes(weekday(d)) && !cfg.blockedDates.includes(d)) out.push(d);
  }
  return out;
}

export function validate(cfg, q, now = Date.now()) {
  const date = String(q.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !bookableDates(cfg, now).includes(date)) throw new BadRequest('Pick a date from the list.');
  const type = cfg.meetingTypes.find((t) => t.id === q.type);
  if (!type) throw new BadRequest('Pick a meeting type.');
  const mode = q.mode === 'inperson' ? 'inperson' : q.mode === 'online' ? 'online' : null;
  if (!mode || !type.modes.includes(mode)) throw new BadRequest('Pick online or in person.');
  const address = mode === 'inperson' ? cleanPlace(q.address) : '';
  return { date, type, mode, address: mode === 'inperson' ? withDefaultCity(cfg, address) : '' };
}

export async function slotsFor(cfg, v, now = Date.now()) {
  const missing = missingSettings();
  if (missing.length) {
    const err = new Error('Missing settings');
    err.code = 'NOT_CONFIGURED';
    err.missing = missing; // names only, never values
    throw err;
  }
  const from = +zonedTime(v.date, '00:00', cfg.timeZone);
  const to = +zonedTime(addDays(v.date, 1), '00:00', cfg.timeZone);
  const { events, travelBlocks } = await listBusyEvents(cfg, from, to);
  const slots = await computeSlots({
    cfg,
    date: v.date,
    events,
    mode: v.mode,
    durationMin: v.type.minutes,
    clientAddress: v.address,
    now,
    drive: (a, b, depart) => driveMinutes(cfg, a, b, depart),
  });
  return Object.assign(slots, { travelBlocks });
}

export const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export function errorResponse(err) {
  if (err instanceof BadRequest || err instanceof InputError) return json(400, { error: err.message });
  if (err.code === 'RATE_LIMIT') return json(429, { error: err.message });
  if (err.code === 'NOT_CONFIGURED') return json(503, { error: 'Online booking is being set up. Please check back soon.', missing: err.missing });
  if (err.code === 'NO_ROUTE') return json(400, { error: "We couldn't find a driving route to that address. Please check it." });
  console.error(err);
  // `code` is a short, secret-free hint for troubleshooting (e.g. token_invalid_grant, calendar_404_cal2).
  return json(500, { error: 'Something went wrong. Please try again or contact us directly.', code: err.diag || 'unknown' });
}

/** Visitor IP as Netlify reports it. */
export const clientIp = (req, context) => context?.ip || req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '';
