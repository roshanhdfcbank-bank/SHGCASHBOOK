import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { reply, withAndroid } from './http.mjs';
import { readPhotos, ScanError } from './read-photos.mjs';

const DAY = 24 * 60 * 60 * 1000;
export const MAX_PHOTOS = 20;

const Request = z.object({
  kind: z.enum(['records', 'members']).default('records'), // versions before 1.8 send no kind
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

/**
 * Reading can take minutes, longer than a web request may last. So a photo upload starts a job,
 * the job runs in the background, and the page asks for the result.
 *
 * store: { get(key), set(key, value), delete(key), list() } holding JSON values
 * launch(id): starts run(id) without waiting for it
 * accounts: { whose(req), countReading(mobile, photos) }: only people with a login can have records read
 */
export function createJobs({ store, launch, accounts, read = readPhotos }) {
  async function removeOld() {
    const old = (await store.list()).filter(k => Date.now() - Number(k.replace(/^\w+-/, '').split('-')[0]) > DAY);
    await Promise.all(old.map(k => store.delete(k)));
  }

  const handle = req => withAndroid(req, answer);

  async function answer(req) {
    const me = await accounts.whose(req);
    if (!me) return reply(401, { error: 'Please log in again.', reason: 'signin' });
    const id = new URL(req.url).searchParams.get('id') || '';

    if (req.method === 'POST') {
      const parsed = Request.safeParse(await req.json().catch(() => null));
      if (!parsed.success) return reply(400, { error: `Please send up to ${MAX_PHOTOS} photos.` });
      const full = await accounts.countReading(me.m, parsed.data.images.length);
      if (full) return reply(429, { error: full, reason: 'limit' });
      await removeOld().catch(e => console.error('Cleaning old jobs failed:', e));
      const jobId = `${Date.now()}-${randomUUID()}`;
      await store.set(`photos-${jobId}`, { ...parsed.data, owner: me.m });
      await store.set(`job-${jobId}`, { owner: me.m, state: 'waiting', step: 'Photos received' });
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
    const job = await store.get(`job-${id}`);
    const mine = job && job.owner === me.m;
    if (req.method === 'GET') {
      return mine ? reply(200, job) : reply(404, { error: 'This reading is no longer available. Please send the photos again.' });
    }
    if (req.method === 'DELETE') {
      if (mine) await Promise.all([store.delete(`photos-${id}`), store.delete(`job-${id}`)]);
      return reply(200, { ok: true });
    }
    return reply(405, { error: 'Not allowed.' });
  }

  /** Only a job created by handle() has photos stored, so an unknown or repeated id does nothing. */
  async function run(id) {
    const input = await store.get(`photos-${id}`);
    if (!input) return;
    await store.delete(`photos-${id}`);
    const update = v => store.set(`job-${id}`, { owner: input.owner, ...v });
    try {
      const result = await read(input, { onStep: step => update({ state: 'working', step }) });
      await update({ state: 'done', reading: result.reading, problems: result.problems, tokens: result.tokens });
    } catch (e) {
      if (!(e instanceof ScanError)) console.error('Reading failed:', e);
      await update({ state: 'failed', error: e instanceof ScanError ? e.message : 'Photo reading failed. Please try again.' });
    }
  }

  return { handle, run };
}
