import { getStore } from '@netlify/blobs';
import { createJobs } from './jobs.mjs';

/** Jobs kept in Netlify Blobs and run by the background function. */
export function netlifyJobs(origin) {
  const blobs = () => getStore({ name: 'photo-scans', consistency: 'strong' });
  return createJobs({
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
