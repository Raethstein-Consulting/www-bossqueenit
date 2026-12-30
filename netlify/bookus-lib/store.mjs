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
