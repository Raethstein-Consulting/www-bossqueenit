// Every 10 minutes: removes the meeting and its 🚗 travel blocks when a booking is deleted
// or declined (see booking-lib/cleanup.mjs). Netlify runs scheduled functions on the
// published site only, not on deploy previews. "Run now" in Netlify > Functions runs it at once.
import { loadConfig, missingSettings } from '../booking-lib/config.mjs';
import { runCleanup, calendarApi } from '../booking-lib/cleanup.mjs';

export default async () => {
  const cfg = loadConfig();
  if (missingSettings().length) return;
  try {
    const done = await runCleanup(cfg, calendarApi(cfg));
    console.log('Booking cleanup', JSON.stringify(done));
  } catch (err) {
    console.error('Booking cleanup failed', err.diag || '', err.message);
  }
};

export const config = { schedule: '*/10 * * * *' };
