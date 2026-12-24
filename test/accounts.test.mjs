import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccounts, memoryStore } from '../agent/accounts.mjs';

function setup() {
  const clock = { t: Date.UTC(2026, 4, 1) };
  const store = memoryStore();
  const a = createAccounts({ store, now: () => clock.t });
  const login = async body => {
    const res = await a.login(new Request('http://x/api/login', { method: 'POST', body: JSON.stringify(body) }));
    return { status: res.status, ...(await res.json()) };
  };
  const books = async (method, query, who, body) => {
    const res = await a.books(new Request('http://x/api/books' + query, {
      method, headers: who ? { authorization: `Bearer ${who}` } : {}, body: body && JSON.stringify(body)
    }));
    return { status: res.status, ...(await res.json()) };
  };
  return { clock, store, login, books, count: a.countReading };
}
const A = '9000000001';
const B = '9000000002';
const ID = 'book00000001';
const data = shg => ({ shg, mem: [], months: { '2026-04': {} } });

test('each login reaches only its own cash books', async () => {
  const { login, books } = setup();
  const a = `${A}.${(await login({ do: 'register', mobile: A, pin: '123456' })).token}`;
  const b = `${B}.${(await login({ do: 'register', mobile: B, pin: '123456' })).token}`;
  assert.equal((await books('PUT', `?id=${ID}`, a, { base: 0, data: data('Jonaki') })).rev, 1);
  assert.deepEqual((await books('GET', '', a)).books.map(x => x.id), [ID]);
  assert.deepEqual((await books('GET', '', b)).books, []);
  assert.equal((await books('GET', `?id=${ID}`, b)).status, 404);
  await books('PUT', `?id=${ID}`, b, { base: 0, data: data('Other') });
  await books('DELETE', `?id=${ID}`, b);
  assert.equal((await books('GET', `?id=${ID}`, a)).data.shg, 'Jonaki');
  const stolen = `${A}.${b.split('.')[1]}`;
  for (const who of [undefined, stolen, `${A}.${'x'.repeat(43)}`, 'nonsense']) assert.equal((await books('GET', '', who)).status, 401);
  for (const id of ['../user/9000000001', 'a/b', 'x', '']) assert.notEqual((await books('PUT', `?id=${encodeURIComponent(id)}`, a, { base: 0, data: data('') })).status, 200);
});

test('PIN and recovery code are not stored readable, and a number registers once', async () => {
  const { login, store } = setup();
  const { code } = await login({ do: 'register', mobile: A, pin: '482913' });
  const saved = JSON.stringify((await store.get(`user/${A}`)).value);
  assert.ok(!saved.includes('482913') && !saved.includes(code) && !saved.includes(code.replace(/-/g, '')));
  assert.equal((await login({ do: 'register', mobile: A, pin: '111111' })).status, 409);
  assert.equal((await login({ do: 'login', mobile: B, pin: '111111' })).status, 404);
  assert.equal((await login({ do: 'register', mobile: B, pin: '1234' })).status, 400);
});

test('wrong PINs lock the login, also when sent at the same time', async () => {
  const { login, clock } = setup();
  await login({ do: 'register', mobile: A, pin: '123456' });
  const tries = await Promise.all(Array.from({ length: 8 }, () => login({ do: 'login', mobile: A, pin: '000000' })));
  assert.equal(tries.filter(t => t.status === 401).length, 5);
  assert.equal((await login({ do: 'login', mobile: A, pin: '123456' })).status, 423);
  clock.t += 15 * 60 * 1000 + 1;
  assert.equal((await login({ do: 'login', mobile: A, pin: '000000' })).status, 401);
  clock.t += 16 * 60 * 1000;
  assert.equal((await login({ do: 'login', mobile: A, pin: '123456' })).status, 423, 'the second lock is longer');
  clock.t += 15 * 60 * 1000;
  assert.equal((await login({ do: 'login', mobile: A, pin: '123456' })).status, 200);
});

test('the recovery code sets a new PIN, works once and signs out other devices', async () => {
  const { login, books } = setup();
  const reg = await login({ do: 'register', mobile: A, pin: '123456' });
  assert.equal((await login({ do: 'recover', mobile: A, code: 'AAAA-AAAA-AAAA-AAAA', pin: '654321' })).status, 401);
  const rec = await login({ do: 'recover', mobile: A, code: reg.code.toLowerCase().replace(/-/g, ' '), pin: '654321' });
  assert.equal(rec.status, 200);
  assert.equal((await books('GET', '', `${A}.${reg.token}`)).status, 401);
  assert.equal((await books('GET', '', `${A}.${rec.token}`)).status, 200);
  assert.equal((await login({ do: 'login', mobile: A, pin: '123456' })).status, 401);
  assert.equal((await login({ do: 'recover', mobile: A, code: reg.code, pin: '777777' })).status, 401);
});

test('changes on two devices do not overwrite each other, and earlier copies are kept', async () => {
  const { login, books, clock } = setup();
  const a = `${A}.${(await login({ do: 'register', mobile: A, pin: '123456' })).token}`;
  await books('PUT', `?id=${ID}`, a, { base: 0, data: data('one') });
  const both = await Promise.all(['two', 'three'].map(n => books('PUT', `?id=${ID}`, a, { base: 1, data: data(n) })));
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  await books('PUT', `?id=${ID}`, a, { base: 2, data: data('four') });
  clock.t += 24 * 60 * 60 * 1000;
  await books('PUT', `?id=${ID}`, a, { base: 3, data: data('five') });
  const { versions } = await books('GET', `?id=${ID}&old=`, a);
  assert.deepEqual(versions, ['2026-05-02', '2026-05-01']);
  assert.equal((await books('GET', `?id=${ID}&old=2026-05-01`, a)).data.shg, 'one');
  await books('DELETE', `?id=${ID}`, a);
  assert.deepEqual((await books('GET', `?id=${ID}&old=`, a)).versions, []);
  const left = (await books('GET', '', a)).books[0];
  assert.equal(left.gone, true);
  assert.equal((await books('GET', `?id=${ID}`, a)).data, undefined);
});

test('logout ends the login on that device only', async () => {
  const { login, books } = setup();
  const one = `${A}.${(await login({ do: 'register', mobile: A, pin: '123456' })).token}`;
  const two = `${A}.${(await login({ do: 'login', mobile: A, pin: '123456' })).token}`;
  await books('POST', '?logout', one);
  assert.equal((await books('GET', '', one)).status, 401);
  assert.equal((await books('GET', '', two)).status, 200);
});

test('readings are limited for each login and for the whole site, and start again the next day', async () => {
  const { count, clock, store } = setup();
  const mine = await Promise.all(Array.from({ length: 6 }, () => count(A)));
  assert.deepEqual(mine, Array(6).fill(''));
  for (let i = 0; i < 4; i++) assert.equal(await count(A), '');
  assert.match(await count(A), /10 times a day/);
  for (let i = 0; i < 20; i++) assert.equal(await count(`800000000${Math.floor(i / 10)}`), '');
  assert.match(await count(B), /limit of this site/);
  clock.t += 24 * 60 * 60 * 1000;
  assert.equal(await count(A), '');
  assert.equal((await store.list('readings/')).length, 1);
});
