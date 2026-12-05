// POST /api/booking/create  {date,type,mode,address,start,name,email,phone,notes,website}
// Re-checks the slot is still open, then puts the meeting on Ocean's calendar and emails the
// client an invite. For in-person meetings it also adds 🚗 travel blocks (prep + drive before,
// and drive home or on to the next appointment after), and saves the client to Google Contacts.
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../booking-lib/config.mjs';
import { validate, slotsFor, json, errorResponse, BadRequest } from '../booking-lib/slots.mjs';
import { createEvent, updateEvent, deleteEvent, saveContact, TRAVEL_MARK } from '../booking-lib/google.mjs';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);

export default async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  const cfg = loadConfig();
  try {
    const b = await req.json();
    if (b.website) return json(200, { ok: true }); // honeypot: bots fill hidden fields
    const v = validate(cfg, b);
    const name = clean(b.name, 100);
    const email = clean(b.email, 200);
    const phone = clean(b.phone, 40);
    const notes = String(b.notes || '').replace(/[<>]/g, ' ').trim().slice(0, 2000);
    if (name.length < 2) throw new BadRequest('Please enter your name.');
    if (!EMAIL.test(email)) throw new BadRequest('Please enter a valid email.');
    if (v.mode === 'inperson' && phone.length < 7) throw new BadRequest('Please enter a phone number for in-person meetings.');

    const startMs = Date.parse(b.start);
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
        ...(useMeet ? { conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
      },
      { sendUpdates: 'all', meet: useMeet }
    );

    const warnings = [];
    if (inPerson) {
      try {
        await placeTravelBlocks(cfg, slot, slots.travelBlocks, name);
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

    return json(200, {
      ok: true,
      start: new Date(slot.start).toISOString(),
      end: new Date(slot.end).toISOString(),
      meetLink: inPerson ? null : event.hangoutLink || cfg.onlineLink || null,
      ...(warnings.length ? { warnings } : {}),
    });
  } catch (err) {
    return errorResponse(err);
  }
};

async function placeTravelBlocks(cfg, slot, travelBlocks = [], name) {
  const tz = cfg.timeZone;
  const iso = (ms) => ({ dateTime: new Date(ms).toISOString(), timeZone: tz });
  const block = (summary, start, end, why) => ({
    summary, start: iso(start), end: iso(end), transparency: 'opaque',
    description: `${why}\n${TRAVEL_MARK}`,
  });

  // Before: prep + drive + parking.
  await createEvent(
    cfg,
    block(`🚗 Prep + drive: ${name}`, slot.travelStart, slot.start,
      `${cfg.prepMinutes} min prep + ${slot.driveIn} min drive from ${slot.from} + ${cfg.parkingMinutes} min parking.`),
    { sendUpdates: 'none' }
  );

  // She now goes from the previous stop to this client instead of home.
  if (slot.prev) {
    for (const t of travelBlocks.filter((t) => t.title.startsWith('🚗 Drive home') && t.start === slot.prev.end)) {
      await deleteEvent(cfg, t.calId, t.id);
    }
  }

  const a = slot.after;
  if (!a) return;
  if (a.kind === 'home') {
    await createEvent(cfg, block(`🚗 Drive home from ${name}`, a.start, a.end, `${a.drive} min drive home from ${name}'s address.`), { sendUpdates: 'none' });
    return;
  }
  // On to the next in-person appointment: replace any travel block the page made for it earlier.
  const body = block(`🚗 Prep + drive: ${a.title}`, a.start, a.end,
    `${cfg.prepMinutes} min prep + ${a.drive} min drive from ${name}'s address + ${cfg.parkingMinutes} min parking.`);
  const old = travelBlocks.find((t) => t.end === a.end);
  if (old) await updateEvent(cfg, old.calId, old.id, body);
  else await createEvent(cfg, body, { sendUpdates: 'none' });
}

export const config = { path: '/api/booking/create' };
