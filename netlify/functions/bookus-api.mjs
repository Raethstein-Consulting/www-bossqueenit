// Book Us (group meeting-time finder, proof of concept). All routes: netlify/bookus-lib/api.mjs. Docs: BOOKUS.md.
import { createApi } from '../bookus-lib/api.mjs';
import { netlifyStore, netlifyKeyStore, appSecret } from '../bookus-lib/store.mjs';
import * as google from '../bookus-lib/google.mjs';
import { downloadFeed, busyFromIcs } from '../bookus-lib/feeds.mjs';
import { parseRequest } from '../bookus-lib/ai.mjs';

let api;

export default async (req) => {
  if (!api) {
    const env = { ...process.env, BOOKUS_SECRET: await appSecret(process.env, await netlifyKeyStore()) };
    api = createApi({
      env,
      store: await netlifyStore(),
      google,
      feeds: { downloadFeed, busyFromIcs },
      ai: { parseRequest },
    });
  }
  return api(req);
};

export const config = { path: '/api/bookus/*' };
