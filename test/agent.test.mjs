import test from 'node:test';
import assert from 'node:assert/strict';
import { findProblems } from '../agent/checks.mjs';
import { readPhotos, ScanError } from '../agent/read-photos.mjs';
import { createJobs } from '../agent/jobs.mjs';
import { april } from './fixtures.mjs';

const input = {
  images: [{ type: 'image/jpeg', data: 'AAAA' }],
  context: { shg: '', ym: '2026-04', today: '2026-04-30', members: [{ id: 1, name: 'Rekha Das', name_as: '' }] }
};
const misread = () => { const r = april(); r.months[0].loans[0].amount = 300; return r; };

function fakeClient(...answers) {
  const sent = [];
  const stream = p => {
    sent.push(JSON.parse(JSON.stringify(p)));
    const a = answers.shift();
    return { finalMessage: async () => {
      if (a instanceof Error) throw a;
      return a.stop_reason ? a : {
        stop_reason: 'end_turn',
        content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: JSON.stringify(a) }]
      };
    } };
  };
  return { sent, messages: { stream }, beta: { messages: { stream } } };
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
  assert.equal(c.sent[0].messages[0].content[1].source.data, 'AAAA');
});

test('when totals disagree the agent is told where and looks again', async () => {
  const c = fakeClient(misread(), april());
  const out = await readPhotos(input, { client: c });
  assert.equal(out.reading.months[0].loans[0].amount, 800);
  const [, answer, recheck] = c.sent[1].messages;
  assert.equal(answer.content[0].signature, 'x'); // earlier turn is sent back unchanged
  assert.match(recheck.content, /cash balance/);
});

test('it stops after three looks and reports what still disagrees', async () => {
  const c = fakeClient(misread(), misread(), misread());
  const out = await readPhotos(input, { client: c });
  assert.equal(c.sent.length, 3);
  assert.equal(out.problems.length, 1);
});

test('a failed second look keeps the first reading', async () => {
  const out = await readPhotos(input, { client: fakeClient(misread(), new Error('network')) });
  assert.equal(out.reading.months[0].loans[0].amount, 300);
});

test('an answer that breaks the format is asked for again, a refusal is not', async () => {
  const ok = await readPhotos(input, { client: fakeClient({ stop_reason: 'schema_enforcement_failed', content: [] }, april()) });
  assert.deepEqual(ok.problems, []);
  await assert.rejects(readPhotos(input, { client: fakeClient({ stop_reason: 'refusal', content: [] }) }), ScanError);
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
