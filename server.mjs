// Runs the app and the agent on one computer: npm start, then open http://localhost:8080
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAccounts, memoryStore } from './agent/accounts.mjs';
import { createJobs } from './agent/jobs.mjs';

const ROOT = fileURLToPath(new URL('./public', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
const MAX_BODY = 8 * 1024 * 1024;

export function startServer({ port = 8080, read } = {}) {
  const data = new Map();
  const accounts = createAccounts({ store: memoryStore() }); // gone when this program stops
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

  const api = { '/api/scan': jobs.handle, '/api/login': accounts.login, '/api/books': accounts.books };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (api[url.pathname]) {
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
      const file = normalize(join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
      if (!file.startsWith(ROOT + sep)) { res.writeHead(404).end(); return; }
      const content = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
      res.end(content);
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'EISDIR') console.error(e);
      if (!res.headersSent) res.writeHead(e.code === 'ENOENT' || e.code === 'EISDIR' ? 404 : 500);
      res.end();
    }
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startServer({ port: Number(process.env.PORT) || 8080 });
  console.log(`SHG Cash Book: http://localhost:${server.address().port}`);
}
