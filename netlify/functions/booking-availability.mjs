// GET /api/booking/availability                 -> meeting types and bookable dates
// GET /api/booking/availability?date=&type=&mode=&address=  -> open start times that day
import { loadConfig } from '../booking-lib/config.mjs';
import { bookableDates, validate, slotsFor, json, errorResponse } from '../booking-lib/slots.mjs';

export default async (req) => {
  const cfg = loadConfig();
  const q = Object.fromEntries(new URL(req.url).searchParams);
  try {
    if (!q.date) {
      return json(200, {
        ownerName: cfg.ownerName,
        timeZone: cfg.timeZone,
        meetingTypes: cfg.meetingTypes,
        dates: bookableDates(cfg),
      });
    }
    const v = validate(cfg, q);
    const slots = await slotsFor(cfg, v);
    // Only start/end go to the browser: never event titles, locations or travel details.
    return json(200, { slots: slots.map((s) => ({ start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString() })) });
  } catch (err) {
    return errorResponse(err);
  }
};

export const config = { path: '/api/booking/availability' };
