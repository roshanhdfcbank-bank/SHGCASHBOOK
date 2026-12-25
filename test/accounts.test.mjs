import test from 'node:test';
import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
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
  return { clock, store, login, books };
}
const A = '9000000001';
const B = '9000000002';
const ID = 'book00000001';
const data = shg => ({ shg, mem: [], months: { '2026-04': {} } });

test('each login reaches only its own cash books', async () => {
  const { login, books } = setup();
  const a = `${A}.${(await login({ do: 'register', mobile: A, pin: '4829', backup: '7305' })).token}`;
  const b = `${B}.${(await login({ do: 'register', mobile: B, pin: '4829', backup: '7305' })).token}`;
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

test('PINs are not stored readable, easy ones are refused, and a number registers once', async () => {
  const { login, store } = setup();
  assert.equal((await login({ do: 'register', mobile: A, pin: '4829', backup: '7305' })).status, 200);
  const { pin, code } = (await store.get(`user/${A}`)).value;
  assert.ok(!JSON.stringify(pin).includes('4829') && !JSON.stringify(code).includes('7305'));
  assert.equal((await login({ do: 'register', mobile: A, pin: '6194', backup: '7305' })).status, 409);
  assert.equal((await login({ do: 'login', mobile: B, pin: '6194' })).status, 404);
  for (const [p, b] of [['1234', '7305'], ['7777', '7305'], ['4829', '4321'], ['4829', '4829'], ['48291', '7305'], ['482', '7305']]) {
    assert.equal((await login({ do: 'register', mobile: B, pin: p, backup: b })).status, 400, `${p} ${b}`);
  }
});

test('wrong PINs lock the login, also when sent at the same time', async () => {
  const { login, clock } = setup();
  await login({ do: 'register', mobile: A, pin: '4829', backup: '7305' });
  const tries = await Promise.all(Array.from({ length: 8 }, () => login({ do: 'login', mobile: A, pin: '0000' })));
  assert.equal(tries.filter(t => t.status === 401).length, 5);
  assert.equal((await login({ do: 'login', mobile: A, pin: '4829' })).status, 423);
  clock.t += 15 * 60 * 1000 + 1;
  assert.equal((await login({ do: 'login', mobile: A, pin: '0000' })).status, 401);
  clock.t += 16 * 60 * 1000;
  assert.equal((await login({ do: 'login', mobile: A, pin: '4829' })).status, 423, 'the second lock is longer');
  clock.t += 15 * 60 * 1000;
  assert.equal((await login({ do: 'login', mobile: A, pin: '4829' })).status, 200);
});

test('the backup PIN sets a new PIN and signs out other devices, and has its own lock', async () => {
  const { login, books, clock } = setup();
  const reg = await login({ do: 'register', mobile: A, pin: '4829', backup: '7305' });
  assert.equal((await login({ do: 'recover', mobile: A, code: '0000', pin: '6194' })).status, 401);
  assert.equal((await login({ do: 'recover', mobile: A, code: '7305', pin: '7305' })).status, 400);
  const rec = await login({ do: 'recover', mobile: A, code: '7305', pin: '6194' });
  assert.equal(rec.status, 200);
  assert.equal((await books('GET', '', `${A}.${reg.token}`)).status, 401);
  assert.equal((await books('GET', '', `${A}.${rec.token}`)).status, 200);
  assert.equal((await login({ do: 'login', mobile: A, pin: '4829' })).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await login({ do: 'recover', mobile: A, code: '0000', pin: '5150' })).status, 401);
  assert.equal((await login({ do: 'recover', mobile: A, code: '7305', pin: '5150' })).status, 423);
  clock.t += 59 * 60 * 1000;
  assert.equal((await login({ do: 'recover', mobile: A, code: '7305', pin: '5150' })).status, 423, 'one hour');
  assert.equal((await login({ do: 'login', mobile: A, pin: '6194' })).status, 200, 'the login PIN is not locked by it');
});

test('PINs can be changed with the present PIN only', async () => {
  const { login } = setup();
  assert.equal((await login({ do: 'register', mobile: A, pin: '482913' })).backup, false);
  assert.equal((await login({ do: 'change', mobile: A, pin: '0000', backup: '7305' })).status, 401);
  assert.equal((await login({ do: 'change', mobile: A, pin: '482913', backup: '7305' })).backup, true);
  assert.equal((await login({ do: 'change', mobile: A, pin: '482913', newPin: '7305' })).status, 400);
  assert.equal((await login({ do: 'change', mobile: A, pin: '482913', newPin: '6194' })).status, 200);
  assert.equal((await login({ do: 'login', mobile: A, pin: '482913' })).status, 401);
  assert.equal((await login({ do: 'login', mobile: A, pin: '6194' })).backup, true);
  assert.equal((await login({ do: 'recover', mobile: A, code: '7305', pin: '5150' })).status, 200);
});

test('a login of the earlier version keeps its 6-digit PIN and its recovery code', async () => {
  const { login, store } = setup();
  const sealed = t => ({ salt: 'ab', hash: scryptSync(t, 'ab', 32).toString('hex') });
  await store.put(`user/${A}`, { pin: sealed('482913'), code: sealed('ABCDEFGHJKLMNPQR'), devices: [], fails: 0, until: 0, at: 0 }, { isNew: true });
  assert.equal((await login({ do: 'login', mobile: A, pin: '482913' })).backup, false);
  assert.equal((await login({ do: 'recover', mobile: A, code: 'abcd efgh-jklm-npqr', pin: '6194' })).status, 200);
  assert.equal((await login({ do: 'login', mobile: A, pin: '6194' })).status, 200);
});

test('changes on two devices do not overwrite each other, and earlier copies are kept', async () => {
  const { login, books, clock } = setup();
  const a = `${A}.${(await login({ do: 'register', mobile: A, pin: '4829', backup: '7305' })).token}`;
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
  const one = `${A}.${(await login({ do: 'register', mobile: A, pin: '4829', backup: '7305' })).token}`;
  const two = `${A}.${(await login({ do: 'login', mobile: A, pin: '4829' })).token}`;
  await books('POST', '?logout', one);
  assert.equal((await books('GET', '', one)).status, 401);
  assert.equal((await books('GET', '', two)).status, 200);
});

test('photos of handwriting are counted one by one, up to the limits of the day', async () => {
  const a = createAccounts({ store: memoryStore() });
  for (let i = 0; i < 5; i++) {
    for (let n = 0; n < 33; n++) assert.equal(await a.countReading(`900000000${i}`, 6), '');
    assert.match(await a.countReading(`900000000${i}`, 6), /200 photos/);
  }
  assert.equal(await a.countReading('9000000009', 6), '');
  assert.equal(await a.countReading('9000000009', 4), '');
  assert.match(await a.countReading('9000000008', 1), /limit of this site/);
});
