import test from 'node:test';
import assert from 'node:assert/strict';
import { minuteFull, routes, readPhotos, ScanError } from '../agent/read-photos.mjs';
import { createJobs } from '../agent/jobs.mjs';
import ScanPlace from '../public/scan-place.js';
import { april } from './fixtures.mjs';

const { findProblems } = ScanPlace;

const input = {
  images: [{ type: 'image/jpeg', data: 'AAAA' }],
  context: { shg: '', ym: '2026-04', today: '2026-04-30', members: [{ id: 1, name: 'Rekha Das', name_as: '' }] }
};
const misread = () => { const r = april(); r.months[0].loans[0].amount = 300; return r; };

function fakeClient(...answers) {
  const sent = [];
  return { sent, models: { generateContent: async p => {
    sent.push(JSON.parse(JSON.stringify(p)));
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return a.candidates ? a : { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [
      { text: 'thinking', thought: true }, { text: JSON.stringify(a), thoughtSignature: 'x' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } };
  } } };
}

test('a page that adds up has no problems', () => assert.deepEqual(findProblems(april()), []));

test('misread amounts, wrong dates and unknown names are found', () => {
  assert.match(findProblems(misread()).join(), /cash balance.*1350\.00.*closes at ₹850\.00/);
  const r = april();
  r.months[0].savings[0].members[0].amount = 700;
  r.months[0].repayments[0].date = '2026-04-31';
  r.months[0].loans[0].member = 'Someone Else';
  const p = findProblems(r).join('\n');
  assert.match(p, /members add up to ₹750\.00 but the written total is ₹150\.00/);
  assert.match(p, /not a real date/);
  assert.match(p, /"Someone Else" is used/);
});

test('a reading that adds up is accepted after one look', async () => {
  const c = fakeClient(april());
  const out = await readPhotos(input, { client: c });
  assert.equal(c.sent.length, 1);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.tokens, { in: 10, out: 5 });
  assert.equal(c.sent[0].contents[0].parts[1].inlineData.data, 'AAAA');
  assert.match(c.sent[0].contents[0].parts[2].text, /id 1: Rekha Das/);
});

test('when totals disagree the reader is told where and looks again, once', async () => {
  const c = fakeClient(misread(), april());
  const out = await readPhotos(input, { client: c });
  assert.equal(out.reading.months[0].loans[0].amount, 800);
  assert.equal(c.sent[1].contents[1].parts[1].thoughtSignature, 'x'); // the earlier answer goes back unchanged
  assert.match(c.sent[1].contents[2].parts[0].text, /cash balance/);
  const d = fakeClient(misread(), misread());
  assert.equal((await readPhotos(input, { client: d })).problems.length, 1);
  assert.equal(d.sent.length, 2);
});

test('a failed second look keeps the first reading', async () => {
  const out = await readPhotos(input, { client: fakeClient(misread(), new Error('network')) });
  assert.equal(out.reading.months[0].loans[0].amount, 300);
});

test('an unusable answer is asked for again, credits that ran out are explained', async () => {
  const broken = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{' }] } }] };
  assert.deepEqual((await readPhotos(input, { client: fakeClient(broken, april()) })).problems, []);
  await assert.rejects(readPhotos(input, { client: fakeClient(broken, broken) }), ScanError);
  await assert.rejects(readPhotos(input, { client: fakeClient(Object.assign(new Error('x'), { status: 402 })) }), /credits/);
  await assert.rejects(readPhotos(input, { client: fakeClient(Object.assign(new Error('API key not valid'), { status: 400 })) }), /Google key/);
});

test('large phone photos are made small enough, and smaller again when they are refused', async () => {
  const { default: jpeg } = await import('jpeg-js');
  const w = 2600, ht = 1900, px = Buffer.alloc(w * ht * 4);
  for (let i = 0, r = 1; i < px.length; i++) { r = (r * 16807) % 2147483647; px[i] = 120 + r % 110; }
  const data = jpeg.encode({ data: px, width: w, height: ht }, 88).data.toString('base64');
  assert.ok(data.length > 2000000);
  const big = { ...input, images: [{ type: 'image/jpeg', data }] };
  const refused = Object.assign(new Error('{"code":"input_tokens_exceeded"}'), { status: 400 });
  const c = fakeClient(refused, april());
  await readPhotos(big, { client: c });
  const sizes = c.sent.map(p => p.contents[0].parts[1].inlineData.data.length);
  assert.ok(sizes[0] <= 700000 && sizes[1] <= 350000, String(sizes));
});

test('many pages are read in groups and joined, a payment on two pages counts once', async () => {
  const second = april();
  second.months[0].loans.push({ date: '2026-04-26', member: 'Rekha Das', amount: 10, unsure: '' });
  const c = fakeClient(april(), second, second);
  const out = await readPhotos({ ...input, images: [1, 2, 3].map(() => input.images[0]) }, { client: c });
  assert.equal(out.reading.months.length, 1);
  assert.equal(out.reading.months[0].loans.length, 2);
  assert.equal(out.reading.months[0].repayments.length, 1);
  assert.equal(out.reading.members.length, 2);
});

function setup(read) {
  const data = new Map();
  const started = [];
  const counted = [];
  const jobs = createJobs({
    read,
    accounts: {
      whose: async req => ({ 'Bearer a': { m: 'a' }, 'Bearer b': { m: 'b' } })[req.headers.get('authorization')] || null,
      countReading: async m => (counted.push(m) > 2 ? 'Enough for today.' : '')
    },
    launch: async id => { started.push(id); },
    store: {
      get: async k => data.get(k) ?? null, set: async (k, v) => { data.set(k, v); },
      delete: async k => { data.delete(k); }, list: async () => [...data.keys()]
    }
  });
  const call = (method, query = '', body, who = 'a') => jobs.handle(new Request('http://x/api/scan' + query, {
    method, headers: { authorization: `Bearer ${who}` }, body: body && JSON.stringify(body)
  }));
  return { data, started, jobs, call };
}

test('only people with a login can have records read, within the daily limit', async () => {
  const { call, started } = setup();
  assert.equal((await call('POST', '', input, 'nobody')).status, 401);
  assert.equal((await call('POST', '', { images: [] })).status, 400);
  assert.equal(started.length, 0);
  const { id } = await (await call('POST', '', input)).json();
  assert.equal((await call('GET', `?id=${id}`, undefined, 'b')).status, 404, 'a reading belongs to its login');
  await call('DELETE', `?id=${id}`, undefined, 'b');
  assert.equal((await call('GET', `?id=${id}`)).status, 200);
  await call('POST', '', input);
  assert.equal((await call('POST', '', input)).status, 429);
  assert.equal(started.length, 2);
});

test('a job runs once, removes the photos, gives the result and can be deleted', async () => {
  let reads = 0;
  const { data, jobs, call } = setup(async () => { reads++; return { reading: april(), problems: [] }; });
  data.set('job-1000-old', {});
  const { id } = await (await call('POST', '', input)).json();
  assert.equal(data.has('job-1000-old'), false);
  assert.equal((await (await call('GET', `?id=${id}`)).json()).state, 'waiting');
  await Promise.all([jobs.run('not-a-job'), jobs.run(id)]);
  await jobs.run(id);
  assert.equal(reads, 1);
  assert.deepEqual([...data.keys()], [`job-${id}`]);
  assert.equal((await (await call('GET', `?id=${id}`)).json()).state, 'done');
  await call('DELETE', `?id=${id}`);
  assert.equal(data.size, 0);
});

test('the Android app may call the agent, other sites may not', async () => {
  const { jobs } = setup();
  const ask = origin => jobs.handle(new Request('http://x/api/scan', { method: 'OPTIONS', headers: { origin } }));
  const app = await ask('https://appassets.androidplatform.net');
  assert.equal(app.status, 204);
  assert.match(app.headers.get('access-control-allow-headers'), /authorization/);
  assert.equal((await ask('https://roshanhdfcbank-bank.github.io')).headers.get('access-control-allow-origin'), 'https://roshanhdfcbank-bank.github.io');
  assert.equal((await ask('https://other.github.io')).headers.get('access-control-allow-origin'), null);
  assert.equal((await ask('https://evil.example')).headers.get('access-control-allow-origin'), null);
});

test('internal error text does not reach the user', async () => {
  const { jobs, call } = setup(async () => { throw new Error('secret detail'); });
  const { id } = await (await call('POST', '', input)).json();
  await jobs.run(id);
  const job = await (await call('GET', `?id=${id}`)).json();
  assert.equal(job.state, 'failed');
  assert.doesNotMatch(job.error, /secret/);
});

test('the check screen takes over corrections and cleared values', async () => {
  globalThis.ScanPlace = ScanPlace;
  globalThis.s = { mem: [{ id: 7, n: 'Rekha Das', as: 'ৰেখা দাস' }] };
  const { readFileSync } = await import('node:fs');
  const check = new Function(`${readFileSync(new URL('../public/reading-check.js', import.meta.url), 'utf8')}; return readingCheck;`)();
  const r = april();
  r.members[0].name = 'Rekha Dus';
  r.months[0].repayments[0].member = 'Rekha Dus';
  const set = (dataset, value) => check.change(r, { dataset, value, style: {} });
  assert.equal(set({ rdName: '0' }, 'Rekha Das'), true);
  assert.equal(r.months[0].repayments[0].member, 'Rekha Das');
  assert.equal(r.members[0].known_id, 7);
  set({ rd: 'months.0.repayments.0.principal' }, '1,500');
  set({ rd: 'months.0.loans.0.amount' }, '');
  set({ rd: 'months.0.figures.0.amount' }, '0');
  const out = check.finish(r).months[0];
  assert.equal(out.repayments[0].principal, 1500);
  assert.equal(out.loans.length, 0);
  assert.equal(out.figures[0].amount, 0);
  set({ rd: 'months.0.loans.0.date' }, '6/4/26');
  assert.equal(r.months[0].loans[0].date, '2026-04-06');
  set({ rdMonth: '0' }, '2026-02');
  assert.equal(r.months[0].entries[0].date, '2026-02-20');
  assert.equal(r.months[0].entries[1].date, '', '30 February does not exist');
  set({ rd: 'months.0.repayments.0.principal' }, '5o0');
  assert.throws(() => check.finish(r), /5o0/);
});

test('a member list is read with its own instructions, and a wrong total is looked at again', async () => {
  const m = (name, opening) => ({ name, name_as: '', opening, known_id: 0, unsure: '' });
  const list = opening => ({ shg_name: '', members: [m('Rekha Das', opening), m('Mina Bora', null)], written_total: 500 });
  const c = fakeClient(list(300), list(500));
  const out = await readPhotos({ ...input, kind: 'members' }, { client: c });
  assert.deepEqual(out.reading.members.map(x => x.opening), [500, null]);
  assert.deepEqual(out.problems, []);
});

test('the free allowance is used first, and the usual way takes over', async () => {
  const full = Object.assign(new Error('quota'), { status: 429 });
  const [a, b, c] = [fakeClient(full, full), fakeClient(misread(), april()), fakeClient(april(), april())];
  const ways = [{ client: a, model: 'good', free: true }, { client: b, model: 'light', free: true, light: true }, { client: c, model: 'good' }];
  const out = await readPhotos(input, { ways });
  assert.deepEqual(out.problems, []);
  assert.deepEqual([a, b, c].map(x => x.sent.length), [2, 1, 1], 'the better model looks again at what the lighter one misread');
  assert.equal(c.sent[0].contents.length, 3);
  assert.doesNotMatch(JSON.stringify(c.sent[0].contents[1]), /thoughtSignature/);
  const d = fakeClient(april());
  await readPhotos(input, { ways: [{ client: fakeClient(full), free: true }, { client: fakeClient(full), free: true, light: true }, { client: d }] });
  assert.equal(d.sent.length, 1);
  assert.equal(routes({}).length, 1);
  assert.deepEqual(routes({ GOOGLE_FREE_KEY: 'x' }).map(w => [w.model, !!w.free]), [['gemini-3.8-flash', true], ['gemini-3.5-flash-lite', true], ['gemini-3.8-flash', false]]);
});

test('a full minute is waited for, a full day is not', async () => {
  const quota = (id, delay) => Object.assign(new Error(JSON.stringify({ error: { code: 429, details: [{ quotaId: `GenerateRequests${id}PerProjectPerModel-FreeTier` }, { retryDelay: delay }] } })), { status: 429 });
  assert.equal(minuteFull({ detail: quota('PerMinute', '34.2s').message }), 35200);
  assert.equal(minuteFull({ detail: quota('PerDay', '34s').message }), 0);
  const [light, usual] = [fakeClient(quota('PerMinute', '0s'), april()), fakeClient()];
  await readPhotos(input, { ways: [{ client: light, free: true, light: true }, { client: usual }] });
  assert.deepEqual([light.sent.length, usual.sent.length], [2, 0], 'no credits are spent');
  const after = fakeClient(april());
  await readPhotos(input, { ways: [{ client: fakeClient(quota('PerDay', '9s')), free: true, light: true }, { client: after }] });
  assert.equal(after.sent.length, 1);
});
