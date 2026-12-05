import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, cleanEmail, cleanPhone, cleanPlace, cleanNotes, cleanStart, InputError } from '../netlify/booking-lib/sanitize.mjs';
import { checkBookingAttempt, finishBookingAttempt, checkLookup, visitorKey } from '../netlify/booking-lib/ratelimit.mjs';

test('phone allows only digits, +, -, spaces, parentheses', () => {
  assert.equal(cleanPhone('+1 (352) 555-0100', true), '+1 (352) 555-0100');
  assert.throws(() => cleanPhone('352.555.0100', true), InputError);
  assert.throws(() => cleanPhone('352-555-0100 ext 4', true), InputError);
  assert.throws(() => cleanPhone('<script>', true), InputError);
  assert.throws(() => cleanPhone('12345', true), InputError); // too few digits
  assert.equal(cleanPhone('', false), '');
  assert.throws(() => cleanPhone('', true), InputError);
});

test('names, emails, places, notes and times are checked', () => {
  assert.equal(cleanName("  Mary-Jo  O'Neil "), "Mary-Jo O'Neil");
  assert.equal(cleanName('José Núñez'), 'José Núñez');
  assert.throws(() => cleanName('<b>Bob</b>'), InputError);
  assert.equal(cleanEmail(' Test@Example.COM '), 'test@example.com');
  assert.throws(() => cleanEmail('a@b'), InputError);
  assert.throws(() => cleanEmail('a b@c.com'), InputError);
  assert.equal(cleanPlace('Starbucks on Archer Rd'), 'Starbucks on Archer Rd');
  assert.equal(cleanPlace('1204 NW 10th Ave, Gainesville, FL 32608'), '1204 NW 10th Ave, Gainesville, FL 32608');
  assert.equal(cleanPlace('Suite #4 (back door), 12 Main St'), 'Suite #4 (back door), 12 Main St');
  assert.throws(() => cleanPlace('<img src=x>'), InputError);
  assert.equal(cleanNotes('hi <b>there</b>\u0000\n\n\n\nbye'), 'hi bthere/b\n\nbye');
  assert.throws(() => cleanNotes('x'.repeat(1001)), InputError);
  assert.equal(cleanStart('2026-12-30T19:00:00.000Z'), Date.parse('2026-12-30T19:00:00.000Z'));
  assert.throws(() => cleanStart('tomorrow'), InputError);
});

function memoryStore() {
  const m = new Map();
  return { get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), setJSON: async (k, v) => m.set(k, JSON.stringify(v)) };
}

test('one booking per 2 minutes, 5 per 24 hours, per visitor', async () => {
  const store = memoryStore();
  const key = visitorKey('203.0.113.9', 'salt');
  assert.notEqual(key, '203.0.113.9'); // IPs are hashed
  let t = Date.parse('2026-12-05T12:00:00Z');
  await checkBookingAttempt(store, key, t);
  await finishBookingAttempt(store, key, true, t);
  await assert.rejects(checkBookingAttempt(store, key, t + 60_000), /wait/);
  for (let i = 1; i <= 4; i++) {
    t += 3 * 60_000;
    await checkBookingAttempt(store, key, t);
    await finishBookingAttempt(store, key, true, t);
  }
  t += 3 * 60_000;
  await assert.rejects(checkBookingAttempt(store, key, t), /5 bookings in 24 hours/);
  await checkBookingAttempt(store, key, t + 24 * 3600_000); // a day later it's fine
  await checkBookingAttempt(store, visitorKey('198.51.100.1', 'salt'), t); // other visitors unaffected
});

test('a failed attempt (e.g. time just taken) does not start the 2-minute wait', async () => {
  const store = memoryStore();
  const key = visitorKey('203.0.113.10');
  const t = Date.now();
  await checkBookingAttempt(store, key, t);
  await finishBookingAttempt(store, key, false, t);
  await checkBookingAttempt(store, key, t + 1000);
});

test('availability lookups are capped per hour', async () => {
  const store = memoryStore();
  const key = visitorKey('203.0.113.11');
  const t = Date.now();
  for (let i = 0; i < 60; i++) await checkLookup(store, key, t + i);
  await assert.rejects(checkLookup(store, key, t + 100), /Too many/);
});
