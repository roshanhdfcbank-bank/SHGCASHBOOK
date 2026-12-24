import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { reply, withAndroid } from './http.mjs';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const TOKEN_LIFE = 365 * DAY;
const MAX_DEVICES = 10;
const FREE_TRIES = 5;
export const MAX_BOOKS = 20;
const MAX_VERSIONS = 30;
const MAX_BOOK_BYTES = 2 * 1024 * 1024;

const mobile = z.string().regex(/^\d{10}$/);
const pin = z.string().regex(/^\d{6}$/);
const Login = z.discriminatedUnion('do', [
  z.object({ do: z.literal('register'), mobile, pin }),
  z.object({ do: z.literal('login'), mobile, pin: z.string().max(20) }),
  z.object({ do: z.literal('recover'), mobile, code: z.string().max(60), pin })
]);
const Book = z.object({
  base: z.number().int().min(0),
  data: z.looseObject({ shg: z.string().max(200), mem: z.array(z.unknown()).max(500), months: z.record(z.string(), z.unknown()) })
});
const ID = /^[a-z0-9]{8,40}$/;

const scryptAsync = promisify(scrypt);
const sha = s => createHash('sha256').update(s).digest('hex');
async function seal(secret) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: (await scryptAsync(secret, salt, 32)).toString('hex') };
}
async function opens(sealed, secret) {
  return timingSafeEqual(Buffer.from(sealed.hash, 'hex'), await scryptAsync(secret, sealed.salt, 32));
}

// No letters or digits that look alike on paper.
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 16 }, () => LETTERS[randomInt(LETTERS.length)]).join('').replace(/(.{4})(?=.)/g, '$1-');
const plainCode = c => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * One login per person, and each login's cash books. Every key contains the mobile number of the
 * login that was checked, so a login can only ever reach its own books.
 *
 * store: { get(key) -> { value, etag } | null, info(key) -> { meta, etag } | null,
 *          put(key, value, { meta, etag, isNew }) -> false if someone else wrote first,
 *          delete(key), list(prefix) -> keys }
 */
export function createAccounts({ store, now = Date.now }) {
  const userKey = m => `user/${m}`;
  const bookKey = (m, id) => `book/${m}/${id}`;
  const oldKey = (m, id, name) => `old/${m}/${id}/${name}`;

  /** Reads, changes and writes a login so that two requests at once cannot undo each other. */
  async function change(m, edit) {
    for (let i = 0; i < 8; i++) {
      const hit = await store.get(userKey(m));
      if (!hit) return null;
      const next = edit(structuredClone(hit.value));
      if (await store.put(userKey(m), next, { etag: hit.etag })) return next;
    }
    throw new Error('Login record is busy');
  }

  function addDevice(user) {
    const token = randomBytes(32).toString('base64url');
    const devices = [...user.devices.filter(d => now() - d.at < TOKEN_LIFE), { hash: sha(token), at: now() }].slice(-MAX_DEVICES);
    return { token, devices };
  }

  async function login(req) {
    if (req.method !== 'POST') return reply(405, { error: 'Not allowed.' });
    const parsed = Login.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return reply(400, { error: 'Please enter a 10-digit mobile number and a 6-digit PIN.' });
    const q = parsed.data;

    if (q.do === 'register') {
      const code = newCode();
      const made = addDevice({ devices: [] });
      const user = { pin: await seal(q.pin), code: await seal(plainCode(code)), devices: made.devices, fails: 0, until: 0, at: now() };
      if (!await store.put(userKey(q.mobile), user, { isNew: true })) {
        return reply(409, { error: 'This mobile number already has an online account. Please log in with its PIN.', reason: 'exists' });
      }
      return reply(200, { token: made.token, code });
    }

    const hit = await store.get(userKey(q.mobile));
    if (!hit) return reply(404, { error: 'This mobile number has no online account yet.', reason: 'unknown' });

    if (q.do === 'recover') {
      // The code has 80 random bits, so it cannot be guessed and needs no lock.
      if (!await opens(hit.value.code, plainCode(q.code))) return reply(401, { error: 'The recovery code is not correct.', reason: 'code' });
      const code = newCode();
      const [sealedPin, sealedCode] = await Promise.all([seal(q.pin), seal(plainCode(code))]);
      // Every other device is signed out: the old PIN may be known to someone else.
      let token = '';
      await change(q.mobile, u => {
        const made = addDevice({ devices: [] });
        token = made.token;
        return { ...u, pin: sealedPin, code: sealedCode, devices: made.devices, fails: 0, until: 0 };
      });
      return reply(200, { token, code });
    }

    // The try is counted before the PIN is looked at. Otherwise many guesses sent at once would count as one.
    let wait = 0;
    await change(q.mobile, u => {
      wait = Math.max(0, u.until - now());
      if (wait) return u;
      const fails = u.fails + 1;
      return { ...u, fails, until: fails >= FREE_TRIES ? now() + Math.min(DAY, 15 * MINUTE * 2 ** (fails - FREE_TRIES)) : 0 };
    });
    if (wait) {
      const minutes = Math.ceil(wait / MINUTE);
      return reply(423, {
        error: `Too many wrong PINs. Try again in ${minutes > 90 ? `${Math.ceil(minutes / 60)} hours` : `${minutes} minutes`}, or use your recovery code.`,
        reason: 'locked'
      });
    }
    if (!await opens(hit.value.pin, q.pin)) return reply(401, { error: 'The PIN is not correct.', reason: 'pin' });
    let token = '';
    await change(q.mobile, u => {
      const made = addDevice(u);
      token = made.token;
      return { ...u, devices: made.devices, fails: 0, until: 0 };
    });
    return reply(200, { token });
  }

  /** The mobile number this request is signed in as, or null. */
  async function whose(req) {
    const [, m, token] = /^Bearer (\d{10})\.([\w-]{20,100})$/.exec(req.headers.get('authorization') || '') || [];
    if (!m) return null;
    const hit = await store.get(userKey(m));
    const mine = hit && hit.value.devices.some(d => d.hash === sha(token) && now() - d.at < TOKEN_LIFE);
    return mine ? { m, hash: sha(token) } : null;
  }

  async function keepOld(m, id, name, value) {
    await store.put(oldKey(m, id, name), value, { isNew: true });
    const all = (await store.list(`old/${m}/${id}/`)).sort();
    await Promise.all(all.slice(0, -MAX_VERSIONS).map(k => store.delete(k)));
  }

  async function books(req) {
    const me = await whose(req);
    if (!me) return reply(401, { error: 'Please log in again.', reason: 'signin' });
    const { m } = me;
    const url = new URL(req.url);
    const id = url.searchParams.get('id') || '';
    const old = url.searchParams.get('old');

    if (req.method === 'POST' && url.searchParams.has('logout')) {
      await change(m, u => ({ ...u, devices: u.devices.filter(d => d.hash !== me.hash) }));
      return reply(200, { ok: true });
    }
    if (req.method === 'GET' && !id) {
      const keys = await store.list(`book/${m}/`);
      const infos = await Promise.all(keys.map(async k => ({ id: k.split('/')[2], hit: await store.info(k) })));
      return reply(200, { books: infos.filter(x => x.hit).map(x => ({ id: x.id, ...x.hit.meta })) });
    }
    if (!ID.test(id)) return reply(400, { error: 'Unknown cash book.' });
    const key = bookKey(m, id);

    if (req.method === 'GET') {
      if (old === '') {
        return reply(200, { versions: (await store.list(`old/${m}/${id}/`)).map(k => k.split('/')[3]).sort().reverse() });
      }
      if (old && !/^[\w-]{1,60}$/.test(old)) return reply(400, { error: 'Unknown version.' });
      const hit = await store.get(old ? oldKey(m, id, old) : key);
      return hit ? reply(200, hit.value) : reply(404, { error: 'This cash book is not online.' });
    }

    if (req.method === 'PUT') {
      const body = await req.text();
      if (body.length > MAX_BOOK_BYTES) return reply(413, { error: 'This cash book is too large to keep online.' });
      let json = null;
      try { json = JSON.parse(body); } catch { /* refused below */ }
      const parsed = Book.safeParse(json);
      if (!parsed.success) return reply(400, { error: 'This cash book could not be saved online.' });
      const { base, data } = parsed.data;
      const day = new Date(now()).toISOString().slice(0, 10);
      if (old === 'keep') { // the copy the user did not choose after changes on two devices
        await keepOld(m, id, `${day}-${now()}`, { at: now(), data });
        return reply(200, { ok: true });
      }
      const hit = await store.get(key);
      if ((hit ? hit.value.rev : 0) !== base) return reply(409, { error: 'Changed on another device.', reason: 'changed' });
      if (!hit && (await store.list(`book/${m}/`)).length >= MAX_BOOKS) return reply(400, { error: `One login can keep up to ${MAX_BOOKS} SHGs.` });
      const next = { rev: base + 1, at: now(), data };
      const meta = { rev: next.rev, at: next.at };
      if (!await store.put(key, next, hit ? { meta, etag: hit.etag } : { meta, isNew: true })) {
        return reply(409, { error: 'Changed on another device.', reason: 'changed' });
      }
      // Once a day the copy before the first change is kept, so a mistake can be taken back later.
      if (hit && !hit.value.gone) await keepOld(m, id, day, { at: hit.value.at, data: hit.value.data }).catch(e => console.error('Keeping an old copy failed:', e));
      return reply(200, meta);
    }

    if (req.method === 'DELETE') {
      const hit = await store.get(key);
      if (hit) {
        // A small mark stays, so that the user's other devices remove it too instead of sending it back.
        const next = { rev: hit.value.rev + 1, at: now(), gone: true };
        if (!await store.put(key, next, { meta: next, etag: hit.etag })) return reply(409, { error: 'Changed on another device.', reason: 'changed' });
      }
      await Promise.all((await store.list(`old/${m}/${id}/`)).map(k => store.delete(k)));
      return reply(200, { ok: true });
    }
    return reply(405, { error: 'Not allowed.' });
  }

  /**
   * Reading costs the site's owner money and anyone can register, so readings are limited for each
   * login and for the whole site. Counts one and returns '', or says why not.
   */
  async function countReading(m) {
    const perLogin = Number(process.env.SCAN_LOGIN_LIMIT) || 10;
    const perSite = Number(process.env.SCAN_SITE_LIMIT) || 30;
    const key = `readings/${new Date(now()).toISOString().slice(0, 10)}`;
    for (let i = 0; i < 8; i++) {
      const hit = await store.get(key);
      const c = hit ? hit.value : { all: 0, by: {} };
      if ((c.by[m] || 0) >= perLogin) return `You can have records read ${perLogin} times a day. Please go on tomorrow, or use the Excel form, which has no limit.`;
      if (c.all >= perSite) return 'The daily limit of this site for reading records is reached. Please go on tomorrow, or use the Excel form, which has no limit.';
      const next = { all: c.all + 1, by: { ...c.by, [m]: (c.by[m] || 0) + 1 } };
      if (await store.put(key, next, hit ? { etag: hit.etag } : { isNew: true })) {
        if (!hit) await Promise.all((await store.list('readings/')).filter(k => k < key).map(k => store.delete(k)));
        return '';
      }
    }
    return 'The site is busy. Please try again.';
  }

  return { whose, countReading, login: req => withAndroid(req, login), books: req => withAndroid(req, books) };
}

/** The same store in memory, for one computer and for tests. */
export function memoryStore() {
  const all = new Map();
  let n = 0;
  return {
    get: async k => (all.has(k) ? { value: JSON.parse(all.get(k).json), etag: all.get(k).etag } : null),
    info: async k => (all.has(k) ? { meta: all.get(k).meta, etag: all.get(k).etag } : null),
    put: async (k, v, { meta = {}, etag, isNew } = {}) => {
      if (isNew && all.has(k)) return false;
      if (etag && all.get(k)?.etag !== etag) return false;
      all.set(k, { json: JSON.stringify(v), meta, etag: `"${++n}"` });
      return true;
    },
    delete: async k => { all.delete(k); },
    list: async prefix => [...all.keys()].filter(k => k.startsWith(prefix))
  };
}
