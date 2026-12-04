// POST /api/booking/create  {date,type,mode,address,start,name,email,phone,notes,website}
// Re-checks the slot is still open, then puts the meeting (and, for in person, a
// prep + drive block) on Ocean's calendar and emails the client an invite.
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../booking-lib/config.mjs';
import { validate, slotsFor, json, errorResponse, BadRequest } from '../booking-lib/slots.mjs';
import { createEvent } from '../booking-lib/google.mjs';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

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
    const notes = String(b.notes || '').trim().slice(0, 2000);
    if (name.length < 2) throw new BadRequest('Please enter your name.');
    if (!EMAIL.test(email)) throw new BadRequest('Please enter a valid email.');
    if (v.mode === 'inperson' && phone.length < 7) throw new BadRequest('Please enter a phone number for in-person meetings.');

    const startMs = Date.parse(b.start);
    const slots = await slotsFor(cfg, v);
    const slot = slots.find((s) => s.start === startMs);
    if (!slot) return json(409, { error: 'That time was just taken. Please pick another.' });

    const tz = cfg.timeZone;
    const inPerson = v.mode === 'inperson';
    const description = [
      `Booked online by ${name} <${email}>${phone ? `, ${phone}` : ''}.`,
      `Type: ${v.type.label} (${inPerson ? 'in person' : 'online'}).`,
      inPerson ? `Address: ${v.address}` : '',
      notes ? `\nNotes from client:\n${notes}` : '',
    ].filter(Boolean).join('\n');

    const useMeet = !inPerson && !cfg.onlineLink;
    const event = await createEvent(
      cfg,
      {
        summary: `${v.type.label}: ${name}${inPerson ? ' (in person)' : ''}`,
        description: !inPerson && cfg.onlineLink ? `Join: ${cfg.onlineLink}\n\n${description}` : description,
        location: inPerson ? v.address : cfg.onlineLink || undefined,
        start: { dateTime: new Date(slot.start).toISOString(), timeZone: tz },
        end: { dateTime: new Date(slot.end).toISOString(), timeZone: tz },
        attendees: [{ email, displayName: name }],
        ...(useMeet ? { conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } } : {}),
      },
      { sendUpdates: 'all', meet: useMeet }
    );

    if (inPerson) {
      await createEvent(
        cfg,
        {
          summary: `🚗 Prep + drive: ${name}`,
          description: `${cfg.prepMinutes} min prep + ${slot.driveIn} min drive from ${slot.from} + ${cfg.parkingMinutes} min parking.\nAdded by the booking page.`,
          start: { dateTime: new Date(slot.travelStart).toISOString(), timeZone: tz },
          end: { dateTime: new Date(slot.start).toISOString(), timeZone: tz },
          transparency: 'opaque',
        },
        { sendUpdates: 'none' }
      );
    }

    return json(200, {
      ok: true,
      start: new Date(slot.start).toISOString(),
      end: new Date(slot.end).toISOString(),
      meetLink: inPerson ? null : event.hangoutLink || cfg.onlineLink || null,
    });
  } catch (err) {
    return errorResponse(err);
  }
};

export const config = { path: '/api/booking/create' };
