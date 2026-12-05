// Per-visitor limits, kept in Netlify Blobs (a key/value store built into Netlify).
// Visitors are identified by a one-way hash of their IP address; raw IPs are never stored.
import { createHash } from 'node:crypto';

const MIN = 60 * 1000;
export const LIMITS = {
  bookingGapMs: 2 * MIN, // one booking form per 2 minutes
  bookingsPerDay: 5, // no more than 5 invites per 24 hours
  lookupsPerHour: 60, // availability checks (protects the Maps bill)
};

export function visitorKey(ip, salt = '') {
  return createHash('sha256').update(`${salt}|${ip || 'unknown'}`).digest('hex').slice(0, 32);
}

export async function defaultStore() {
  const { getStore } = await import('@netlify/blobs');
  return getStore({ name: 'booking-rate-limits', consistency: 'strong' });
}

async function read(store, key) {
  return (await store.get(key, { type: 'json' })) || { submits: [], bookings: [], lookups: [] };
}

/** Throws {status:429, message} if this visitor must wait; otherwise records the attempt. */
export async function checkBookingAttempt(store, key, now = Date.now()) {
  const rec = await read(store, key);
  const last = Math.max(0, ...rec.submits);
  if (now - last < LIMITS.bookingGapMs) {
    const wait = Math.ceil((LIMITS.bookingGapMs - (now - last)) / 1000);
    throw limitError(`Please wait ${wait} seconds before booking again.`);
  }
  rec.bookings = rec.bookings.filter((t) => now - t < 24 * 60 * MIN);
  if (rec.bookings.length >= LIMITS.bookingsPerDay) {
    throw limitError('You have reached the limit of 5 bookings in 24 hours. Please contact us directly to book more.');
  }
  rec.submits = [now];
  await store.setJSON(key, rec);
  return rec;
}

/** Call after the outcome is known: counts a booking, or frees the 2-minute wait if nothing was booked. */
export async function finishBookingAttempt(store, key, booked, now = Date.now()) {
  const rec = await read(store, key);
  if (booked) rec.bookings = [...rec.bookings.filter((t) => now - t < 24 * 60 * MIN), now];
  else rec.submits = [];
  await store.setJSON(key, rec);
}

export async function checkLookup(store, key, now = Date.now()) {
  const rec = await read(store, key);
  rec.lookups = (rec.lookups || []).filter((t) => now - t < 60 * MIN);
  if (rec.lookups.length >= LIMITS.lookupsPerHour) throw limitError('Too many searches. Please try again in a little while.');
  rec.lookups.push(now);
  await store.setJSON(key, rec);
}

function limitError(message) {
  const err = new Error(message);
  err.code = 'RATE_LIMIT';
  return err;
}
