// Book Us storage in Netlify Blobs (store "bookus"). Layout:
//   groups/<gid>            the group: title, organizer, restrictions, invite key
//   people/<gid>/<pid>      one person who shared their free/busy (one blob each, so joins never overwrite each other)
//   organizers/<emailhash>  an organizer's own (encrypted) Google access and their list of groups
export async function netlifyStore() {
  const { getStore } = await import('@netlify/blobs');
  return getStore({ name: 'bookus', consistency: 'strong' });
}

/** Same surface as a Netlify Blobs store, kept in memory (tests and local tries). */
export function memoryStore() {
  const m = new Map();
  return {
    async get(key, opts) {
      if (!m.has(key)) return null;
      return opts?.type === 'json' ? JSON.parse(m.get(key)) : m.get(key);
    },
    async set(key, value) { m.set(key, String(value)); },
    async setJSON(key, value) { m.set(key, JSON.stringify(value)); },
    async delete(key) { m.delete(key); },
    async list({ prefix = '' } = {}) {
      return { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })) };
    },
    _map: m,
  };
}

export const groupKey = (gid) => `groups/${gid}`;
export const personKey = (gid, pid) => `people/${gid}/${pid}`;
export const organizerKey = (hash) => `organizers/${hash}`;

export async function listPeople(store, gid) {
  const { blobs } = await store.list({ prefix: `people/${gid}/` });
  const out = await Promise.all(blobs.map((b) => store.get(b.key, { type: 'json' })));
  return out.filter(Boolean).sort((a, b) => a.joinedAt - b.joinedAt);
}

/**
 * The app's signing/encryption secret. BOOKUS_SECRET in Netlify wins if set; otherwise one is made
 * once and kept in a separate Blobs store ("bookus-keys"), so setup needs no secret pasted by hand.
 * Deleting that blob (or changing BOOKUS_SECRET) signs everyone out and disconnects all calendars.
 */
export async function appSecret(env, keyStore) {
  if (env.BOOKUS_SECRET) return env.BOOKUS_SECRET;
  const existing = await keyStore.get('app-secret');
  if (existing) return existing;
  const { randomBytes } = await import('node:crypto');
  await keyStore.set('app-secret', randomBytes(48).toString('base64url'), { onlyIfNew: true });
  return keyStore.get('app-secret'); // re-read: if two cold starts raced, both use the one that was stored first
}

export async function netlifyKeyStore() {
  const { getStore } = await import('@netlify/blobs');
  return getStore({ name: 'bookus-keys', consistency: 'strong' });
}
