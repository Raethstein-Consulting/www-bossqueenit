// All settings come from Netlify environment variables, with sensible defaults.
// Change them in Netlify: Site configuration > Environment variables.

// Trim spaces and stray quotes that sneak in when values are pasted into Netlify.
const clean = (v) => (v === undefined ? '' : String(v).trim().replace(/^["']|["']$/g, '').trim());
const env = (k, d) => (clean(process.env[k]) !== '' ? clean(process.env[k]) : d);
const num = (k, d) => Number(env(k, d));

/** "Gainesville Pride=https://..., https://..." -> [{ label, url }]. */
export function parseFeeds(v) {
  const out = [];
  const re = /(?:([^=,\n]+?)\s*=\s*)?((?:https?|webcal):\/\/[^\s,]+)/gi;
  let m;
  while ((m = re.exec(v))) {
    let label = (m[1] || '').trim();
    if (!label) {
      let host = 'calendar';
      try { host = new URL(m[2].replace(/^webcal:/i, 'https:')).hostname; } catch {}
      label = `calendar feed ${out.length + 1} (${host})`;
    }
    out.push({ label, url: m[2] });
  }
  return out;
}

/** "AMCrawford=ocean@amcrawfordinc.com, other@x.com" -> { googleCalendars: [ids], googleLabels: { id: label } }. */
export function parseGoogleCalendars(v) {
  const googleCalendars = [];
  const googleLabels = {};
  for (const part of v.split(',').map((x) => x.trim()).filter(Boolean)) {
    const eq = part.lastIndexOf('=');
    const id = (eq >= 0 ? part.slice(eq + 1) : part).trim();
    if (!id) continue;
    googleCalendars.push(id);
    if (eq > 0) googleLabels[id] = part.slice(0, eq).trim();
  }
  return { googleCalendars, googleLabels };
}

export function loadConfig() {
  const cfg = {
    timeZone: env('BOOKING_TIME_ZONE', 'America/New_York'),
    homeAddress: env('BOOKING_HOME_ADDRESS', ''),
    // Added to calendar addresses that have no city, e.g. "1200 SW 6th St".
    defaultCity: env('BOOKING_DEFAULT_CITY', 'Gainesville, FL'),
    saveContacts: env('BOOKING_SAVE_CONTACTS', 'true') === 'true',
    // Calendars whose events count as busy. The first one receives new bookings.
    calendarIds: env('BOOKING_CALENDAR_IDS', 'primary').split(',').map((s) => s.trim()).filter(Boolean),
    workDays: env('BOOKING_WORK_DAYS', '1,2,3,4,5').split(',').map(Number), // Mon-Fri
    // Days off (YYYY-MM-DD, comma-separated), e.g. holidays.
    blockedDates: env('BOOKING_BLOCKED_DATES', '').split(',').map((s) => s.trim()).filter(Boolean),
    dayStart: env('BOOKING_DAY_START', '08:30'),
    lastMeetingEnd: env('BOOKING_LAST_MEETING_END', '17:00'), // no meetings after 5pm
    travelBeforeDayStart: env('BOOKING_TRAVEL_BEFORE_DAY_START', 'false') === 'true',
    prepMinutes: num('BOOKING_PREP_MINUTES', 10),
    parkingMinutes: num('BOOKING_PARKING_MINUTES', 5),
    goHomeGapMinutes: num('BOOKING_GO_HOME_GAP_MINUTES', 90), // longer gaps between stops = go home
    trafficPaddingPct: num('BOOKING_TRAFFIC_PADDING_PCT', 0),
    bufferMinutes: num('BOOKING_BUFFER_MINUTES', 0), // gap after any meeting
    focusMinutes: num('BOOKING_FOCUS_MINUTES', 90),
    focusWindowEnd: env('BOOKING_FOCUS_WINDOW_END', '12:00'),
    focusTitlePattern: env('BOOKING_FOCUS_TITLE_PATTERN', 'focus'), // calendar events that count as focus time
    // Task/habit blocks a booking may move to another time the same day (matched in the event description).
    movableMark: env('BOOKING_MOVABLE_MARK', 'Habit block placed by AI Wing Woman'),
    // Tasks placed first when moving (matched in title or description).
    requiredPattern: env('BOOKING_REQUIRED_PATTERN', 'Required|Apply to 10 jobs'),
    taskDayStart: env('BOOKING_TASK_DAY_START', '08:30'), // moved tasks stay inside these hours
    taskDayEnd: env('BOOKING_TASK_DAY_END', '17:30'),
    slotStepMinutes: num('BOOKING_SLOT_STEP_MINUTES', 15),
    minNoticeHours: num('BOOKING_MIN_NOTICE_HOURS', 12),
    horizonDays: num('BOOKING_HORIZON_DAYS', 30),
    // Title prefixes of events to ignore (e.g. Reclaim's own travel buffers).
    ignoreTitlePrefixes: env('BOOKING_IGNORE_TITLE_PREFIXES', '').split('|').map((s) => s.trim()).filter(Boolean),
    meetingTypes: JSON.parse(
      env(
        'BOOKING_MEETING_TYPES',
        JSON.stringify([
          { id: 'quick', label: 'Quick meeting', minutes: 30, modes: ['online', 'inperson'] },
          { id: 'session', label: 'Working session', minutes: 60, modes: ['online', 'inperson'] },
        ])
      )
    ),
    onlineLink: env('BOOKING_ONLINE_LINK', ''), // e.g. a Zoom room. Empty = create a Google Meet.
    ownerName: env('BOOKING_OWNER_NAME', 'Boss Queen IT'),
    hashSalt: env('BOOKING_HASH_SALT', 'bossqueenit-booking'), // for hashing visitor IPs
    // Calendar sync: copies events from other calendars into the target calendar.
    sync: {
      // Google calendars shared with this account ("See all event details"), comma-separated ids.
      // Optional "Label=" in front of an id names it in "Busy (Label)" blocks, e.g. "AMCrawford=ocean@amcrawfordinc.com".
      ...parseGoogleCalendars(env('SYNC_GOOGLE_CALENDARS', '')),
      // .ics feeds: "Label=https://..." entries separated by commas or new lines (label optional).
      icsFeeds: parseFeeds(env('SYNC_ICS_FEEDS', '')),
      target: env('SYNC_TARGET_CALENDAR', ''),
      enabled: env('SYNC_ENABLED', 'false') === 'true', // false = only count what it would do
      daysAhead: num('SYNC_DAYS_AHEAD', 60),
      visibility: env('SYNC_VISIBILITY', 'private'), // private: people who see your calendar see "busy" only
      maxWritesPerRun: num('SYNC_MAX_WRITES_PER_RUN', 40),
    },
    google: {
      clientId: env('GOOGLE_CLIENT_ID', ''),
      clientSecret: env('GOOGLE_CLIENT_SECRET', ''),
      refreshToken: env('GOOGLE_REFRESH_TOKEN', ''),
      mapsKey: env('GOOGLE_MAPS_SERVER_KEY', ''),
    },
  };
  if (!cfg.sync.target) cfg.sync.target = cfg.calendarIds[0];
  return cfg;
}

/** Names (never values) of required settings that are missing. */
export function missingSettings() {
  return ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GOOGLE_MAPS_SERVER_KEY', 'BOOKING_HOME_ADDRESS'].filter(
    (k) => !clean(process.env[k])
  );
}
