// Book Us: optional "describe it in plain English" helper. Claude turns a sentence like
// "an hour on weekday afternoons in the next two weeks" into the form's settings.
// It only fills in the form; the organizer still reviews it, and the time finding itself is plain code.
// Turned on when ANTHROPIC_API_KEY is set in Netlify. Model can be changed with BOOKUS_AI_MODEL.
import Anthropic from '@anthropic-ai/sdk';
import { localDate, weekday } from '../booking-lib/time.mjs';
import { DAY_NAMES, InputError, validateConstraints } from './constraints.mjs';

export const DEFAULT_MODEL = 'claude-opus-5-6';

const SCHEMA = {
  type: 'object',
  properties: {
    durationMin: { type: 'integer', description: 'Meeting length in minutes, 15 to 480.' },
    dateFrom: { type: 'string', description: 'First allowed date, YYYY-MM-DD.' },
    dateTo: { type: 'string', description: 'Last allowed date, YYYY-MM-DD, at most 60 days after dateFrom.' },
    days: { type: 'array', items: { type: 'integer', enum: [0, 1, 2, 3, 4, 5, 6] }, description: 'Allowed weekdays, 0=Sunday ... 6=Saturday.' },
    windowStart: { type: 'string', description: 'Earliest start time of day, 24-hour HH:MM.' },
    windowEnd: { type: 'string', description: 'Latest end time of day, 24-hour HH:MM.' },
    summary: { type: 'string', description: 'One short sentence restating the settings in plain English.' },
  },
  required: ['durationMin', 'dateFrom', 'dateTo', 'days', 'windowStart', 'windowEnd', 'summary'],
  additionalProperties: false,
};

const SYSTEM = `You fill in the settings of a group scheduling tool from the organizer's description.
Start from the current settings you are given and change only what the description asks for; keep everything else as it is.
Resolve relative dates ("next week", "the week of the 12th", "this weekend") from today's date in the organizer's time zone. "Next two weeks" starts tomorrow.
"Weekdays" means Monday to Friday (1-5); "weekends" means Saturday and Sunday (0 and 6). "Morning" means 9:00-12:00, "afternoon" 12:00-17:00, "evening" 17:00-20:00 unless the description gives times.
If the description is not about scheduling, return the current settings unchanged and say so in the summary.`;

export function aiEnabled(env) {
  return Boolean(env.ANTHROPIC_API_KEY);
}

/** Returns { constraints, summary }. `current` is the form as it is now (already validated shape). */
export async function parseRequest(env, text, current, now = Date.now(), client = null) {
  const request = String(text || '').trim().slice(0, 500);
  if (!request) throw new InputError('Type what you are looking for first.');
  const tz = current.timeZone;
  const today = localDate(now, tz);
  const anthropic = client || new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 20000 });
  const { timeZone, ...form } = current;
  const res = await anthropic.beta.messages.create({
    model: env.BOOKUS_AI_MODEL || DEFAULT_MODEL,
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [
      {
        role: 'user',
        content: `Today is ${DAY_NAMES[weekday(today)]} ${today} (time zone ${tz}).\nCurrent settings: ${JSON.stringify(form)}\n\n<description>\n${request}\n</description>`,
      },
    ],
  });
  if (res.stop_reason !== 'end_turn') {
    const err = new Error(`AI stopped: ${res.stop_reason}`);
    err.diag = `ai_${res.stop_reason}`;
    throw err;
  }
  const block = res.content.find((b) => b.type === 'text');
  let out;
  try {
    out = JSON.parse(block?.text || '');
  } catch {
    const err = new Error('AI returned unreadable settings');
    err.diag = 'ai_bad_json';
    throw err;
  }
  const { summary, ...rest } = out;
  let constraints;
  try {
    constraints = validateConstraints({ ...rest, timeZone }, now);
  } catch (e) {
    if (e instanceof InputError) throw new InputError(`I couldn't turn that into settings (${e.message}) Try rephrasing, or fill in the form.`);
    throw e;
  }
  return { constraints, summary: String(summary || '').slice(0, 300) };
}
