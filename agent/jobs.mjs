import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { readPhotos, ScanError } from './read-photos.mjs';

const DAY = 24 * 60 * 60 * 1000;
export const MAX_PHOTOS = 6;

const Request = z.object({
  images: z.array(z.object({
    type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    data: z.string().min(1).regex(/^[A-Za-z0-9+/]+=*$/)
  })).min(1).max(MAX_PHOTOS),
  context: z.object({
    shg: z.string().max(200),
    ym: z.string().regex(/^\d{4}-\d{2}$/),
    today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    members: z.array(z.object({ id: z.number().int(), name: z.string().max(200), name_as: z.string().max(200) })).max(200)
  })
});

// The Android app's screens live at this fixed address inside the phone, so the browser rules
// need this site to say that it may call. The access code is still required.
const ANDROID_APP = 'https://appassets.androidplatform.net';

const reply = (status, body) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const sha = s => createHash('sha256').update(String(s)).digest();

/**
 * Reading can take minutes, longer than a web request may last. So a photo upload starts a job,
 * the job runs in the background, and the page asks for the result.
 *
 * store: { get(key), set(key, value), delete(key), list() } holding JSON values
 * launch(id): starts run(id) without waiting for it
 */
export function createJobs({ store, launch, read = readPhotos }) {
  function refuse(req) {
    const code = process.env.SCAN_ACCESS_CODE || '';
    if (code.length < 8) {
      return reply(503, { error: 'Photo reading is switched off. The person who runs this site must set SCAN_ACCESS_CODE (8 characters or more).' });
    }
    if (!timingSafeEqual(sha(req.headers.get('x-scan-code') || ''), sha(encodeURIComponent(code)))) {
      return reply(401, { error: 'The access code is not correct.' });
    }
    return null;
  }

  async function removeOld() {
    const old = (await store.list()).filter(k => Date.now() - Number(k.replace(/^\w+-/, '').split('-')[0]) > DAY);
    await Promise.all(old.map(k => store.delete(k)));
  }

  async function handle(req) {
    const res = req.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await answer(req);
    if (req.headers.get('origin') === ANDROID_APP) {
      res.headers.set('access-control-allow-origin', ANDROID_APP);
      res.headers.set('access-control-allow-methods', 'GET, POST, DELETE');
      res.headers.set('access-control-allow-headers', 'content-type, x-scan-code');
      res.headers.set('access-control-max-age', '86400');
    }
    return res;
  }

  async function answer(req) {
    const no = refuse(req);
    if (no) return no;
    const id = new URL(req.url).searchParams.get('id') || '';

    if (req.method === 'POST') {
      const parsed = Request.safeParse(await req.json().catch(() => null));
      if (!parsed.success) return reply(400, { error: `Please send 1 to ${MAX_PHOTOS} photos.` });
      await removeOld().catch(e => console.error('Cleaning old jobs failed:', e));
      const jobId = `${Date.now()}-${randomUUID()}`;
      await store.set(`photos-${jobId}`, parsed.data);
      await store.set(`job-${jobId}`, { state: 'waiting', step: 'Photos received' });
      try {
        await launch(jobId);
      } catch (e) {
        console.error('Starting the job failed:', e);
        await Promise.all([store.delete(`photos-${jobId}`), store.delete(`job-${jobId}`)]);
        return reply(502, { error: 'Photo reading could not start. Please try again.' });
      }
      return reply(202, { id: jobId });
    }

    if (!/^\d+-[0-9a-f-]{36}$/.test(id)) return reply(400, { error: 'Unknown job.' });
    if (req.method === 'GET') {
      const job = await store.get(`job-${id}`);
      return job ? reply(200, job) : reply(404, { error: 'This reading is no longer available. Please send the photos again.' });
    }
    if (req.method === 'DELETE') {
      await Promise.all([store.delete(`photos-${id}`), store.delete(`job-${id}`)]);
      return reply(200, { ok: true });
    }
    return reply(405, { error: 'Not allowed.' });
  }

  /** Only a job created by handle() has photos stored, so an unknown or repeated id does nothing. */
  async function run(id) {
    const input = await store.get(`photos-${id}`);
    if (!input) return;
    await store.delete(`photos-${id}`);
    const update = v => store.set(`job-${id}`, v);
    try {
      const result = await read(input, { onStep: step => update({ state: 'working', step }) });
      await update({ state: 'done', reading: result.reading, problems: result.problems });
    } catch (e) {
      if (!(e instanceof ScanError)) console.error('Reading failed:', e);
      await update({ state: 'failed', error: e instanceof ScanError ? e.message : 'Photo reading failed. Please try again.' });
    }
  }

  return { handle, run };
}
