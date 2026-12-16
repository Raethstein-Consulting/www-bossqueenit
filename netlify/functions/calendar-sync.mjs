// Every 15 minutes: copies events from other calendars (SYNC_GOOGLE_CALENDARS, SYNC_ICS_FEEDS)
// into Ocean's Boss Queen IT calendar, and updates or removes copies when the originals change.
// With SYNC_ENABLED not "true" it only logs what it would do. Netlify runs scheduled functions
// on the published site only. "Run now" in Netlify > Logs & metrics > Functions runs it at once.
import { loadConfig, missingSettings } from '../booking-lib/config.mjs';
import { runSync } from '../booking-lib/sync.mjs';
import { syncApi } from '../booking-lib/sync-sources.mjs';

export default async () => {
  const cfg = loadConfig();
  if (missingSettings().length) return;
  if (!cfg.sync.googleCalendars.length && !cfg.sync.icsFeeds.length) return;
  try {
    const done = await runSync(cfg, syncApi(cfg));
    console.log('Calendar sync', JSON.stringify(done)); // counts and error codes only
  } catch (err) {
    console.error('Calendar sync failed', err.diag || '', err.status || '');
  }
};

export const config = { schedule: '*/15 * * * *' };
