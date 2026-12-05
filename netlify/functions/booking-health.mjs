// GET /api/booking/health -> read-only setup check (no calendar or contact data is returned).
import { loadConfig, missingSettings } from '../booking-lib/config.mjs';
import { healthCheck } from '../booking-lib/google.mjs';
import { json } from '../booking-lib/slots.mjs';

export default async () => {
  const missing = missingSettings();
  if (missing.length) return json(503, { missing });
  return json(200, await healthCheck(loadConfig()));
};

export const config = { path: '/api/booking/health' };
