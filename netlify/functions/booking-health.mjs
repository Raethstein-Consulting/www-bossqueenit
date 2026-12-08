// GET /api/booking/health -> read-only setup check (no calendar or contact data is returned).
import { loadConfig, missingSettings } from '../booking-lib/config.mjs';
import { healthCheck } from '../booking-lib/google.mjs';
import { json } from '../booking-lib/slots.mjs';
import { defaultStore } from '../booking-lib/ratelimit.mjs';
import { syncHealth } from '../booking-lib/sync-sources.mjs';

async function rateLimitStore() {
  try {
    const store = await defaultStore();
    const stamp = String(Date.now());
    await store.set('health-check', stamp);
    return (await store.get('health-check')) === stamp ? 'ok' : 'stale';
  } catch {
    return 'unavailable';
  }
}

export default async () => {
  const missing = missingSettings();
  if (missing.length) return json(503, { missing });
  const cfg = loadConfig();
  const sync = cfg.sync.googleCalendars.length || cfg.sync.icsFeeds.length ? await syncHealth(cfg) : {};
  return json(200, { ...(await healthCheck(cfg)), rateLimitStore: await rateLimitStore(), ...sync });
};

export const config = { path: '/api/booking/health' };
