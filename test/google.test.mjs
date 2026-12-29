import test from 'node:test';
import assert from 'node:assert/strict';
import { googleParts, googleWays, bucketStore, serviceToken } from '../agent/google.mjs';
import { memoryStore } from '../agent/accounts.mjs';
import { readPhotos } from '../agent/read-photos.mjs';
import { startServer } from '../server.mjs';

/** Cloud Storage, Cloud Tasks and the token address, as their documentation describes them. */
function fakeGoogle() {
  const objects = new Map();
  const tasks = [];
  const state = { gen: 1, busy: 0, tokens: 0 };
  const ask = async (url, { method = 'GET', headers = {}, body } = {}) => {
    const u = new URL(url);
    if (u.hostname === 'metadata.google.internal') {
      assert.equal(headers['metadata-flavor'], 'Google');
      state.tokens++;
      return Response.json({ access_token: 'tok', expires_in: 3600 });
    }
    assert.equal(headers.authorization, 'Bearer tok');
    if (u.hostname === 'cloudtasks.googleapis.com') { tasks.push({ path: u.pathname, ...JSON.parse(body).task }); return Response.json({}); }
    if (state.busy > 0) { state.busy--; return new Response('slow down', { status: 429 }); }
    const [, bucket, rest] = /\/b\/([^/]+)\/o\/?(.*)$/.exec(u.pathname);
    if (method === 'POST') {
      const [, about, content] = /\r\n\r\n(\{.*?\})\r\n--.*?\r\n\r\n(.*)\r\n--[\w-]+--$/s.exec(body);
      const o = JSON.parse(about);
      const id = `${bucket}/${o.name}`;
      const want = u.searchParams.get('ifGenerationMatch');
      if (want !== null && want !== (objects.get(id)?.generation || '0')) return new Response('', { status: 412 });
      objects.set(id, { ...o, content, generation: String(++state.gen) });
      return Response.json({});
    }
    if (!rest) {
      const all = [...objects.keys()].filter(k => k.startsWith(`${bucket}/${u.searchParams.get('prefix')}`)).map(k => k.slice(bucket.length + 1)).sort();
      const from = Number(u.searchParams.get('pageToken') || 0);
      return Response.json({ items: all.slice(from, from + 2).map(name => ({ name })), ...(all.length > from + 2 ? { nextPageToken: String(from + 2) } : {}) });
    }
    const id = `${bucket}/${decodeURIComponent(rest)}`;
    const o = objects.get(id);
    if (!o) return new Response('', { status: 404 });
    if (method === 'DELETE') { objects.delete(id); return new Response(null, { status: 204 }); }
    return u.searchParams.get('alt') === 'media' ? new Response(o.content, { headers: { 'x-goog-generation': o.generation } }) : Response.json({ metadata: o.metadata, generation: o.generation });
  };
  return { objects, tasks, state, ask };
}

test('the bucket behaves like the other stores', async () => {
  const g = fakeGoogle();
  const s = bucketStore({ bucket: 'b', token: serviceToken(g.ask), ask: g.ask });
  assert.equal(await s.get('user/1'), null);
  assert.equal(await s.info('user/1'), null);
  assert.equal(await s.put('user/1', { n: 'ৰেখা' }, { isNew: true, meta: { rev: 1, at: 5 } }), true);
  assert.equal(await s.put('user/1', { n: 'x' }, { isNew: true }), false);
  const hit = await s.get('user/1');
  assert.equal(hit.value.n, 'ৰেখা');
  assert.deepEqual((await s.info('user/1')), { meta: { rev: 1, at: 5 }, etag: hit.etag });
  const both = await Promise.all([1, 2].map(n => s.put('user/1', { n }, { etag: hit.etag })));
  assert.deepEqual(both.sort(), [false, true], 'only one of two writers wins');
  for (let i = 0; i < 5; i++) await s.put(`old/${i}`, i);
  assert.equal((await s.list('old/')).length, 5, 'all pages of the list');
  g.state.busy = 2;
  await s.delete('old/0');
  await s.delete('old/0');
  assert.equal((await s.list('old/')).length, 4);
  assert.equal(g.state.tokens, 1, 'the token is kept');
});

test('the whole app on Google Cloud: login, saving, and a photo read by a task', async () => {
  const g = fakeGoogle();
  const env = { BOOKS_BUCKET: 'books', SCANS_BUCKET: 'scans', TASKS_QUEUE: 'projects/p/locations/l/queues/q', SERVICE_URL: 'https://x.run.app' };
  const server = await startServer({ port: 0, cloud: googleParts(env, { ask: g.ask }) });
  const at = `http://127.0.0.1:${server.address().port}`;
  try {
    const call = async (method, path, body, who) => {
      const r = await fetch(at + path, { method, headers: who ? { authorization: `Bearer ${who}` } : {}, body: body && JSON.stringify(body) });
      return { status: r.status, ...await r.json() };
    };
    const me = `9000000001.${(await call('POST', '/api/login', { do: 'register', mobile: '9000000001', pin: '4829', backup: '7305' })).token}`;
    assert.equal((await call('POST', '/api/login', { do: 'login', mobile: '9000000001', pin: '4829' })).status, 200);
    assert.equal((await call('PUT', '/api/books?id=book00000001', { base: 0, data: { shg: 'Jonaki', mem: [], months: {} } }, me)).rev, 1);
    assert.deepEqual((await call('GET', '/api/books', undefined, me)).books.map(b => [b.id, b.rev]), [['book00000001', 1]]);

    const photo = { type: 'image/jpeg', data: 'AAAA' };
    const context = { shg: '', ym: '2026-04', today: '2026-04-30', members: [] };
    assert.equal((await call('POST', '/api/scan', { images: Array(21).fill(photo), context }, me)).status, 400);
    const { id } = await call('POST', '/api/scan', { images: Array(20).fill(photo), context }, me);
    assert.equal(g.tasks.length, 1);
    assert.equal(g.tasks[0].path, '/v2/projects/p/locations/l/queues/q/tasks');
    assert.equal(g.tasks[0].httpRequest.url, 'https://x.run.app/api/scan-worker');
    assert.equal((await call('GET', `/api/scan?id=${id}`, undefined, me)).state, 'waiting');
    await fetch(`${at}/api/scan-worker`, { method: 'POST', body: Buffer.from(g.tasks[0].httpRequest.body, 'base64') });
    const done = await call('GET', `/api/scan?id=${id}`, undefined, me);
    assert.equal(done.state, 'failed'); // no key in this test
    assert.match(done.error, /not set up/);
    assert.ok(![...g.objects.keys()].some(k => k.startsWith('scans/photos-')), 'the photos are deleted');

    const page = await fetch(at);
    assert.equal(page.headers.get('content-encoding'), 'gzip');
    assert.match(await page.text(), /SHG Cash Book/);
    assert.equal((await fetch(at, { headers: { 'if-none-match': page.headers.get('etag') } })).status, 304);
    for (const bad of ['/../package.json', '/%2e%2e/package.json', '/%00', '/%ff', '/lib', '/toString']) assert.equal((await fetch(at + bad)).status, 404, bad);

    const guesses = await Promise.all(Array.from({ length: 30 }, () => fetch(`${at}/api/login`, { method: 'POST', body: '{}' }).then(r => r.status)));
    assert.ok(guesses.includes(429));
  } finally { server.close(); server.closeAllConnections(); }
});

test('photos never cost money unless it is allowed, and then only up to the limit', async () => {
  const store = memoryStore();
  assert.deepEqual(googleWays({ store, env: {} }), []);
  assert.ok(googleWays({ store, env: { GOOGLE_FREE_KEY: 'k' } }).every(w => w.free));
  const page = { shg_name: '', members: [], months: [], not_placed: [] };
  let paid = 0;
  const makeClient = o => {
    assert.deepEqual(o, { vertexai: true, project: 'p', location: 'global' });
    return { models: { generateContent: async () => { paid++; return { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(page) }] } }] }; } } };
  };
  const ways = googleWays({ store, env: { SCAN_PAID_LIMIT: '3', GOOGLE_CLOUD_PROJECT: 'p' }, makeClient });
  const input = n => ({ images: Array(n).fill({ type: 'image/jpeg', data: 'AAAA' }), context: { shg: '', ym: '2026-04', today: '2026-04-30', members: [] } });
  await readPhotos(input(2), { ways });
  await assert.rejects(readPhotos(input(2), { ways }), /used up for today/);
  await readPhotos(input(1), { ways });
  assert.equal(paid, 2);
});
