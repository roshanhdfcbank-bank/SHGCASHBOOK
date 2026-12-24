import { getStore } from '@netlify/blobs';
import { createAccounts } from './accounts.mjs';
import { createJobs } from './jobs.mjs';

/** Jobs kept in Netlify Blobs and run by the background function. */
export function netlifyJobs(origin) {
  const blobs = () => getStore({ name: 'photo-scans', consistency: 'strong' });
  return createJobs({
    accounts: netlifyAccounts(),
    store: {
      get: k => blobs().get(k, { type: 'json' }),
      set: (k, v) => blobs().setJSON(k, v),
      delete: k => blobs().delete(k),
      list: async () => (await blobs().list()).blobs.map(b => b.key)
    },
    async launch(id) {
      const res = await fetch(new URL('/api/scan-worker', origin), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id })
      });
      if (!res.ok) throw new Error(`Background function answered ${res.status}`);
    }
  });
}

/** Logins and cash books kept in Netlify Blobs. */
export function netlifyAccounts() {
  const blobs = () => getStore({ name: 'cash-books', consistency: 'strong' });
  return createAccounts({
    store: {
      async get(k) {
        const hit = await blobs().getWithMetadata(k, { type: 'json' });
        return hit && { value: hit.data, etag: hit.etag };
      },
      async info(k) {
        const hit = await blobs().getMetadata(k);
        return hit && { meta: hit.metadata, etag: hit.etag };
      },
      async put(k, v, { meta, etag, isNew } = {}) {
        const res = await blobs().setJSON(k, v, { metadata: meta, ...(isNew ? { onlyIfNew: true } : etag ? { onlyIfMatch: etag } : {}) });
        return res.modified;
      },
      delete: k => blobs().delete(k),
      list: async prefix => (await blobs().list({ prefix })).blobs.map(b => b.key)
    }
  });
}
