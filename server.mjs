// Runs the app, its logins and the photo reading.
// On one computer: npm start, then open http://localhost:8080. On Google Cloud: see google/setup.sh.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { createAccounts, memoryStore } from './agent/accounts.mjs';
import { googleParts } from './agent/google.mjs';
import { createJobs } from './agent/jobs.mjs';

const ROOT = fileURLToPath(new URL('./public', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
const MAX_BODY = 16 * 1024 * 1024;
// Requests a minute from one address. Several members may share one mobile network, so this only stops mass guessing.
const PER_MINUTE = { '/api/login': 20, '/api/books': 120, '/api/scan': 60 };

/** Everything in memory: gone when this program stops. */
function memoryParts(read) {
  const data = new Map();
  const accounts = createAccounts({ store: memoryStore() });
  const jobs = createJobs({
    accounts,
    read,
    store: {
      get: async k => data.get(k) ?? null,
      set: async (k, v) => { data.set(k, v); },
      delete: async k => { data.delete(k); },
      list: async () => [...data.keys()]
    },
    launch: async id => { jobs.run(id).catch(e => console.error(e)); }
  });
  return { accounts, jobs };
}

function limiter() {
  let minute = 0;
  let seen = new Map();
  return (path, who) => {
    const now = Math.floor(Date.now() / 60000);
    if (now !== minute) { minute = now; seen = new Map(); }
    const n = (seen.get(path + who) || 0) + 1;
    seen.set(path + who, n);
    return n > PER_MINUTE[path];
  };
}

/** cloud: the parts from agent/google.mjs. Without them everything stays in memory on this computer. */
export function startServer({ port = 8080, read, cloud } = {}) {
  const { accounts, jobs } = cloud || memoryParts(read);
  const api = { '/api/scan': jobs.handle, '/api/login': accounts.login, '/api/books': accounts.books };
  if (cloud) {
    // Called by Cloud Tasks. An unknown or repeated id does nothing.
    api['/api/scan-worker'] = async req => {
      const { id } = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
      if (typeof id === 'string' && /^\d+-[0-9a-f-]{36}$/.test(id)) await jobs.run(id);
      return Response.json({ ok: true });
    };
  }
  const tooMany = cloud ? limiter() : () => false;
  const files = new Map(); // path -> { body, zipped, etag }

  async function fileOf(path) {
    if (cloud && files.has(path)) return files.get(path);
    const body = await readFile(path);
    const text = /\.(html|js|mjs|json|wasm)$/.test(path);
    const f = { body, zipped: text ? await promisify(gzip)(body) : null, etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 20)}"` };
    files.set(path, f);
    return f;
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (Object.hasOwn(api, url.pathname)) {
        // Google adds the caller's real address at the end of this list; what stands before it can be made up.
        const who = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
        if (PER_MINUTE[url.pathname] && tooMany(url.pathname, who)) {
          res.writeHead(429, { 'content-type': 'application/json' }).end('{"error":"Too many tries. Please wait a minute."}');
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > MAX_BODY) { res.writeHead(413).end(); return; }
          chunks.push(c);
        }
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const answer = await api[url.pathname](new Request(url, { method: req.method, headers: req.headers, body }));
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        res.end(Buffer.from(await answer.arrayBuffer()));
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
      const path = normalize(join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
      if (!path.startsWith(ROOT + sep)) { res.writeHead(404).end(); return; }
      const f = await fileOf(path);
      const head = { 'content-type': TYPES[extname(path)] || 'application/octet-stream', etag: f.etag, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', vary: 'accept-encoding' };
      if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, head).end(); return; }
      const zip = f.zipped && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      if (zip) head['content-encoding'] = 'gzip';
      const out = zip ? f.zipped : f.body;
      res.writeHead(200, { ...head, 'content-length': out.length });
      res.end(req.method === 'HEAD' ? undefined : out);
    } catch (e) {
      const missing = ['ENOENT', 'EISDIR', 'ERR_INVALID_ARG_VALUE'].includes(e.code) || e instanceof URIError;
      if (!missing) console.error(e);
      if (!res.headersSent) res.writeHead(missing ? 404 : 500);
      res.end();
    }
  });
  return new Promise(resolve => server.listen(port, cloud ? '0.0.0.0' : '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cloud = process.env.BOOKS_BUCKET ? googleParts() : undefined;
  const server = await startServer({ port: Number(process.env.PORT) || 8080, cloud });
  console.log(`SHG Cash Book: http://localhost:${server.address().port}`);
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}
