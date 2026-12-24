import { getStore } from '@netlify/blobs';
import { createAccounts } from './accounts.mjs';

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
