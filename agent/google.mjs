// The app on Google Cloud: Cloud Run answers, Cloud Storage keeps the data, Cloud Tasks starts the readings.
import { GoogleGenAI } from '@google/genai';
import { createAccounts } from './accounts.mjs';
import { createJobs } from './jobs.mjs';
import { readPhotos, routes } from './read-photos.mjs';

const pause = ms => new Promise(ok => setTimeout(ok, ms));

/** The token of the service account that Cloud Run gives this program. No key is stored anywhere. */
export function serviceToken(ask = fetch) {
  let kept = { value: '', until: 0 };
  return async () => {
    if (Date.now() < kept.until) return kept.value;
    const res = await ask('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'metadata-flavor': 'Google' } });
    if (!res.ok) throw new Error(`No Google token: ${res.status}`);
    const t = await res.json();
    kept = { value: t.access_token, until: Date.now() + (t.expires_in - 120) * 1000 };
    return kept.value;
  };
}

/**
 * JSON values in a Cloud Storage bucket, as createAccounts() needs them. The number Google gives each version of an
 * object ("generation") serves as etag, so that two devices cannot overwrite each other.
 */
export function bucketStore({ bucket, token, ask = fetch, base = 'https://storage.googleapis.com' }) {
  const at = k => `${base}/storage/v1/b/${bucket}/o/${encodeURIComponent(k)}`;

  /** Google answers 429 when one object is written more than once a second, and 5xx now and then. */
  async function call(url, options = {}, fine = []) {
    for (let i = 0; ; i++) {
      let res = null;
      try {
        res = await ask(url, { ...options, headers: { ...options.headers, authorization: `Bearer ${await token()}` } });
      } catch (e) { if (i >= 4) throw e; }
      if (res && (res.ok || fine.includes(res.status))) return res;
      if (res && res.status !== 429 && res.status < 500) throw new Error(`Cloud Storage answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      if (i >= 4) throw new Error(`Cloud Storage answered ${res && res.status}`);
      await pause(250 * 2 ** i + Math.random() * 250);
    }
  }

  return {
    async get(k) {
      const res = await call(`${at(k)}?alt=media`, {}, [404]);
      return res.status === 404 ? null : { value: await res.json(), etag: res.headers.get('x-goog-generation') };
    },
    async info(k) {
      const res = await call(at(k), {}, [404]);
      if (res.status === 404) return null;
      const o = await res.json();
      return { meta: JSON.parse((o.metadata && o.metadata.about) || '{}'), etag: o.generation };
    },
    async put(k, v, { meta = {}, etag, isNew } = {}) {
      const mark = 'shg-cash-book-part';
      const about = { name: k, contentType: 'application/json', cacheControl: 'no-store', metadata: { about: JSON.stringify(meta) } };
      const body = `--${mark}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(about)}\r\n--${mark}\r\ncontent-type: application/json\r\n\r\n${JSON.stringify(v)}\r\n--${mark}--`;
      const only = isNew ? '&ifGenerationMatch=0' : etag ? `&ifGenerationMatch=${etag}` : '';
      const res = await call(`${base}/upload/storage/v1/b/${bucket}/o?uploadType=multipart${only}`, {
        method: 'POST', headers: { 'content-type': `multipart/related; boundary=${mark}` }, body
      }, [412]);
      return res.status !== 412;
    },
    async delete(k) { await call(at(k), { method: 'DELETE' }, [404]); },
    async list(prefix = '') {
      const keys = [];
      for (let page = ''; ;) {
        const res = await call(`${base}/storage/v1/b/${bucket}/o?fields=items(name),nextPageToken&prefix=${encodeURIComponent(prefix)}${page && `&pageToken=${encodeURIComponent(page)}`}`);
        const { items = [], nextPageToken } = await res.json();
        keys.push(...items.map(o => o.name));
        if (!nextPageToken) return keys;
        page = nextPageToken;
      }
    }
  };
}

/** Starts a reading as a request of its own: Cloud Run only gives a program computing time while it answers one. */
export function taskLauncher({ queue, url, token, ask = fetch }) {
  return async id => {
    const res = await ask(`https://cloudtasks.googleapis.com/v2/${queue}/tasks`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ task: {
        dispatchDeadline: '900s',
        httpRequest: { url: `${url}/api/scan-worker`, httpMethod: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ id })).toString('base64') }
      } })
    });
    if (!res.ok) throw new Error(`Cloud Tasks answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  };
}

/**
 * Where photos are read on Google Cloud: with GOOGLE_FREE_KEY for nothing, and only when SCAN_PAID_LIMIT is above 0
 * that many photos a day through Vertex AI, which is billed to the project.
 */
export function googleWays({ store, env = process.env, now = Date.now, makeClient = o => new GoogleGenAI(o) }) {
  const ways = env.GOOGLE_FREE_KEY ? routes(env).filter(w => w.free) : [];
  const most = Number(env.SCAN_PAID_LIMIT) || 0;
  if (most > 0) {
    ways.push({
      client: makeClient({ vertexai: true, project: env.GOOGLE_CLOUD_PROJECT, location: 'global' }),
      model: env.SCAN_MODEL || 'gemini-3.8-flash',
      async allow(n) {
        const key = `paid/${new Date(now()).toISOString().slice(0, 10)}`;
        for (let i = 0; i < 8; i++) {
          const hit = await store.get(key);
          const used = hit ? hit.value.n : 0;
          if (used + n > most) return false;
          if (await store.put(key, { n: used + n }, hit ? { etag: hit.etag } : { isNew: true })) return true;
        }
        return false;
      }
    });
  }
  return ways;
}

/** Everything the server needs, from the settings that google/setup.sh gives to Cloud Run. */
export function googleParts(env = process.env, { ask = fetch, token = serviceToken(ask) } = {}) {
  const books = bucketStore({ bucket: env.BOOKS_BUCKET, token, ask });
  const scans = bucketStore({ bucket: env.SCANS_BUCKET, token, ask });
  const accounts = createAccounts({ store: books });
  const ways = googleWays({ store: books, env });
  const jobs = createJobs({
    accounts,
    read: (input, options) => readPhotos(input, { ...options, ways }),
    store: {
      get: async k => { const hit = await scans.get(k); return hit && hit.value; },
      set: (k, v) => scans.put(k, v),
      delete: scans.delete,
      list: () => scans.list()
    },
    launch: taskLauncher({ queue: env.TASKS_QUEUE, url: env.SERVICE_URL, token, ask })
  });
  return { accounts, jobs };
}
