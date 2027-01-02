// Book Us: reading a calendar link (.ics) that someone pasted, for people not on Google.
// Outlook / Microsoft 365 can publish a "Can view when I'm busy" link that holds only busy times.
// The link is user-supplied, so we refuse private network addresses and cap the download size.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { eventsInRange } from '../booking-lib/ics.mjs';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export class FeedError extends Error {
  constructor(message, diag) {
    super(message);
    this.diag = diag;
  }
}

export function isPrivateAddress(ip) {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** Normalizes and checks a pasted link. Returns the https URL string or throws FeedError. */
export function checkFeedUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim().replace(/^webcals?:/i, 'https:'));
  } catch {
    throw new FeedError("That doesn't look like a calendar link.", 'feed_bad_url');
  }
  if (u.protocol !== 'https:') throw new FeedError('Calendar links must start with https:// or webcal://', 'feed_not_https');
  if (u.username || u.password || (u.port && u.port !== '443')) throw new FeedError("That doesn't look like a calendar link.", 'feed_bad_url');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) {
    throw new FeedError("That doesn't look like a public calendar link.", 'feed_private');
  }
  return u.toString();
}

async function assertPublicHost(url, resolve = lookup) {
  const host = new URL(url).hostname;
  let addrs;
  try {
    addrs = await resolve(host, { all: true });
  } catch {
    throw new FeedError("We couldn't reach that calendar link.", 'feed_dns');
  }
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new FeedError("That doesn't look like a public calendar link.", 'feed_private');
}

export async function downloadFeed(rawUrl, { fetchImpl = fetch, resolve = lookup } = {}) {
  let url = checkFeedUrl(rawUrl);
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    await assertPublicHost(url, resolve);
    let res;
    try {
      res = await fetchImpl(url, { headers: { Accept: 'text/calendar' }, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    } catch {
      throw new FeedError("We couldn't reach that calendar link.", 'feed_unreachable');
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = checkFeedUrl(new URL(res.headers.get('location'), url).toString());
      continue;
    }
    if (!res.ok) throw new FeedError(`That calendar link returned an error (${res.status}).`, `feed_${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new FeedError('That calendar is too large to read.', 'feed_too_big');
    const text = await readCapped(res);
    if (!text.includes('BEGIN:VCALENDAR')) throw new FeedError("That link isn't a calendar feed (.ics).", 'feed_not_ics');
    return text;
  }
  throw new FeedError('That calendar link redirects too many times.', 'feed_redirects');
}

async function readCapped(res) {
  if (!res.body?.getReader) {
    const t = await res.text();
    if (t.length > MAX_BYTES) throw new FeedError('That calendar is too large to read.', 'feed_too_big');
    return t;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      reader.cancel().catch(() => {});
      throw new FeedError('That calendar is too large to read.', 'feed_too_big');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/** Busy intervals [{start,end}] from .ics text. Free/"transparent" events don't count. */
export function busyFromIcs(text, minMs, maxMs, defaultTz) {
  return eventsInRange(text, minMs, maxMs, defaultTz)
    .filter((e) => e.busy)
    .map((e) => ({ start: e.startMs, end: e.endMs }));
}
