// Moving task/habit blocks out of a new booking's way (the engine picks the new times).
import { movedTag } from './cleanup.mjs';

const MOVED_NOTE = /\n?Moved by the booking page[^\n]*/g;

/** Patch body that moves a task and notes why, keeping where it was so a cancellation can move it back. */
export function movedTask(cfg, m, name, meetingId) {
  const tz = cfg.timeZone;
  const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  const note = `Moved by the booking page from ${clock(m.start)} to make room for ${name}.`;
  return {
    start: { dateTime: new Date(m.newStart).toISOString(), timeZone: tz },
    end: { dateTime: new Date(m.newEnd).toISOString(), timeZone: tz },
    description: `${(m.description || '').replace(MOVED_NOTE, '').trim()}\n${note}`.trim(),
    extendedProperties: movedTag(meetingId, m),
  };
}

