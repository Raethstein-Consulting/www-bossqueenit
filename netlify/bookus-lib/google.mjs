// Book Us: Google sign-in and free/busy reads (plain fetch, no SDK).
// Scope is deliberately small: who you are (openid email profile) and calendar.freebusy,
// which lets us see only WHEN someone is busy, never event titles, places or guests.

export const SCOPES = ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/calendar.freebusy'];

export class GoogleError extends Error {
  constructor(message, diag, status) {
    super(message);
    this.diag = diag;
    this.status = status;
  }
}

export function authUrl({ clientId, redirectUri, state, loginHint }) {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline', // a refresh token, so suggestions stay current
    prompt: 'consent', // always return a refresh token, even on a second connect
    include_granted_scopes: 'false',
    state,
  });
  if (loginHint) q.set('login_hint', loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenCall(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new GoogleError(`Google token call failed: ${res.status}`, `token_${body.error || res.status}`, res.status);
  return body;
}

/** One-time code -> { refreshToken, accessToken, email, name, scopes } */
export async function exchangeCode({ clientId, clientSecret, redirectUri, code }) {
  const t = await tokenCall({ client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code, grant_type: 'authorization_code' });
  const claims = decodeIdToken(t.id_token);
  return {
    refreshToken: t.refresh_token || null,
    accessToken: t.access_token,
    email: claims.email_verified === false ? null : claims.email || null,
    name: claims.name || claims.given_name || '',
    scopes: String(t.scope || '').split(' '),
  };
}

/** The id_token comes straight from Google over TLS in the token response, so reading its claims is safe here. */
export function decodeIdToken(idToken) {
  try {
    return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

export async function refreshAccess({ clientId, clientSecret, refreshToken }) {
  const t = await tokenCall({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' });
  return t.access_token;
}

/** Busy intervals [{start,end}] (ms) on the person's main calendar. */
export async function freeBusy(accessToken, timeMinMs, timeMaxMs) {
  const res = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timeMin: new Date(timeMinMs).toISOString(), timeMax: new Date(timeMaxMs).toISOString(), items: [{ id: 'primary' }] }),
  });
  if (!res.ok) throw new GoogleError(`freeBusy failed: ${res.status}`, `freebusy_${res.status}`, res.status);
  const data = await res.json();
  const cal = data.calendars?.primary || {};
  if (cal.errors?.length) throw new GoogleError('freeBusy calendar error', `freebusy_${cal.errors[0].reason || 'error'}`);
  return (cal.busy || []).map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
}

/** Best effort: tells Google to drop our access when someone leaves a group. */
export async function revoke(token) {
  try {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    });
  } catch {
    /* ignore */
  }
}
