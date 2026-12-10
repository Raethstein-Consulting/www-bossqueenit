// POST /api/booking/create  {date,type,mode,address,start,name,email,phone,notes,website}
// Re-checks the slot is still open, then puts the meeting on Ocean's calendar and emails the
// client an invite. For in-person meetings it also adds 🚗 travel blocks (prep + drive before,
// and drive home or on to the next appointment after), and saves the client to Google Contacts.
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../booking-lib/config.mjs';
import { validate, slotsFor, json, errorResponse, clientIp } from '../booking-lib/slots.mjs';
import { createEvent, updateEvent, deleteEvent, saveContact, TRAVEL_MARK } from '../booking-lib/google.mjs';
import { meetingTag, travelTag } from '../booking-lib/cleanup.mjs';
import { movedTask } from '../booking-lib/tasks.mjs';
import { cleanName, cleanEmail, cleanPhone, cleanNotes, cleanStart } from '../booking-lib/sanitize.mjs';
import { defaultStore, visitorKey, checkBookingAttempt, finishBookingAttempt } from '../booking-lib/ratelimit.mjs';

export default async (req, context) => {
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  const cfg = loadConfig();
  let limiter = null; // set once this attempt is counted against the visitor
  let booked = false;
  try {
    const raw = await req.text();
    if (raw.length > 10_000) return json(413, { error: 'Request too large.' });
    let b;
    try { b = JSON.parse(raw); } catch { return json(400, { error: 'Bad request.' }); }
    if (b.website) return json(200, { ok: true }); // honeypot: bots fill hidden fields
    const v = validate(cfg, b);
    const name = cleanName(b.name);
    const email = cleanEmail(b.email);
    const phone = cleanPhone(b.phone, v.mode === 'inperson');
    const notes = cleanNotes(b.notes);
    const startMs = cleanStart(b.start);

    // Rate limit: 1 booking per 2 minutes and 5 per 24 hours for each visitor.
    try {
      const store = await defaultStore();
      const key = visitorKey(clientIp(req, context), cfg.hashSalt);
      await checkBookingAttempt(store, key);
      limiter = { store, key };
    } catch (err) {
      if (err.code === 'RATE_LIMIT') throw err;
      console.error('Rate-limit store unavailable; allowing booking', err); // fail open
    }

    const slots = await slotsFor(cfg, v);
    const slot = slots.find((s) => s.start === startMs);
    if (!slot) return json(409, { error: 'That time was just taken. Please pick another.' });

    const tz = cfg.timeZone;
    const inPerson = v.mode === 'inperson';
    const when = new Date(slot.start).toLocaleString('en-US', {
      timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
    // Plain lines only: Google Calendar treats <...> as HTML and hides it.
    const details = [
      `Name: ${name}`,
      `Email: ${email}`,
      phone ? `Phone: ${phone}` : '',
      `Type: ${v.type.label} (${inPerson ? 'in person' : 'online'})`,
      inPerson ? `Address: ${v.address}` : '',
      notes ? `\nNotes from client:\n${notes}` : '',
      '\nBooked online.',
    ].filter(Boolean).join('\n');

    const useMeet = !inPerson && !cfg.onlineLink;
    const event = await createEvent(
      cfg,
      {
        summary: `${v.type.label}: ${name}${inPerson ? ' (in person)' : ''}`,
        description: !inPerson && cfg.onlineLink ? `Join: ${cfg.onlineLink}\n\n${details}` : details,
        location: inPerson ? v.address : cfg.onlineLink || undefined,
        start: { dateTime: new Date(slot.start).toISOString(), timeZone: tz },
        end: { dateTime: new Date(slot.end).toISOString(), timeZone: tz },
        attendees: [{ email, displayName: name }],
        extendedProperties: meetingTag(),
        ...(useMeet ? { conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
      },
      { sendUpdates: 'all', meet: useMeet }
    );

    const warnings = [];
    // Tasks/habits this booking lands on move to their new times the same day.
    for (const m of slot.moves || []) {
      try {
        await updateEvent(cfg, m.calId, m.id, movedTask(cfg, m, name, event.id));
      } catch (err) {
        console.error('Moving a task failed', err);
        if (!warnings.includes('task_moves')) warnings.push('task_moves');
      }
    }
    if (inPerson) {
      try {
        await placeTravelBlocks(cfg, slot, slots.travelBlocks, name, event.id);
      } catch (err) {
        console.error('Travel blocks failed', err);
        warnings.push('travel_blocks');
      }
    }

    if (cfg.saveContacts) {
      const meetLink = inPerson ? '' : event.hangoutLink || cfg.onlineLink || '';
      const note = [
        `${when}: ${v.type.label} (${inPerson ? `in person at ${v.address}` : 'online'})`,
        meetLink ? `Link: ${meetLink}` : '',
        notes ? `Client notes: ${notes}` : '',
      ].filter(Boolean).join('\n');
      try {
        await saveContact(cfg, { name, email, phone, address: inPerson ? v.address : '', note });
      } catch (err) {
        // The booking already happened; a Contacts problem must not undo it.
        console.error('Saving contact failed', err);
        warnings.push(err.diag || 'contacts');
      }
    }

    booked = true;
    return json(200, {
      ok: true,
      start: new Date(slot.start).toISOString(),
      end: new Date(slot.end).toISOString(),
      meetLink: inPerson ? null : event.hangoutLink || cfg.onlineLink || null,
      ...(warnings.length ? { warnings } : {}),
    });
  } catch (err) {
    return errorResponse(err);
  } finally {
    if (limiter) await finishBookingAttempt(limiter.store, limiter.key, booked).catch((e) => console.error('Rate-limit update failed', e));
  }
};

// Every block is tagged with the meeting it belongs to, plus what it replaced, so the cleanup
// job can undo it if the meeting is deleted or declined.
async function placeTravelBlocks(cfg, slot, travelBlocks = [], name, meetingId) {
  const tz = cfg.timeZone;
  const iso = (ms) => ({ dateTime: new Date(ms).toISOString(), timeZone: tz });
  const block = (summary, start, end, why, tag) => ({
    summary, start: iso(start), end: iso(end), transparency: 'opaque',
    description: `${why}\n${TRAVEL_MARK}`,
    extendedProperties: tag,
  });

  // She now goes from the previous stop to this client instead of home.
  const replacedHome = slot.prev
    ? travelBlocks.filter((t) => t.title.startsWith('🚗 Drive home') && t.start === slot.prev.end)
    : [];

  // Before: prep + drive + parking.
  await createEvent(
    cfg,
    block(`🚗 Prep + drive: ${name}`, slot.travelStart, slot.start,
      `${cfg.prepMinutes} min prep + ${slot.driveIn} min drive from ${slot.from} + ${cfg.parkingMinutes} min parking.`,
      travelTag(meetingId, { restoreHome: replacedHome[0] || null })),
    { sendUpdates: 'none' }
  );
  for (const t of replacedHome) await deleteEvent(cfg, t.calId, t.id);

  const a = slot.after;
  if (!a) return;
  if (a.kind === 'home') {
    await createEvent(cfg, block(`🚗 Drive home from ${name}`, a.start, a.end, `${a.drive} min drive home from ${name}'s address.`, travelTag(meetingId)), { sendUpdates: 'none' });
    return;
  }
  // On to the next in-person appointment: replace any travel block the page made for it earlier.
  const old = travelBlocks.find((t) => t.end === a.end);
  const body = block(`🚗 Prep + drive: ${a.title}`, a.start, a.end,
    `${cfg.prepMinutes} min prep + ${a.drive} min drive from ${name}'s address + ${cfg.parkingMinutes} min parking.`,
    travelTag(meetingId, { restorePrev: old || null }));
  if (old) await updateEvent(cfg, old.calId, old.id, body);
  else await createEvent(cfg, body, { sendUpdates: 'none' });
}

export const config = { path: '/api/booking/create' };
