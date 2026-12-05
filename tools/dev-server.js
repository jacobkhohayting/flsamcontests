// Runs the site on your own computer, for trying out changes before deploying:
//
//   DATABASE_URL=postgres://user:pass@localhost:5432/contest ADMIN_PASSWORD=secret node tools/dev-server.js
//
// It serves /public and sends /api/contest to the same code Vercel runs, applying the headers and rewrites from
// vercel.json. Not used in production.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import api from '../api/contest.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');
const config = JSON.parse(readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const PORT = Number(process.env.PORT || 3000);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

function configuredHeaders(pathname) {
  const out = {};
  (config.headers || []).forEach((rule) => {
    const re = new RegExp('^' + rule.source + '$');
    if (re.test(pathname)) rule.headers.forEach((h) => { out[h.key] = h.value; });
  });
  return out;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    const extra = configuredHeaders(url.pathname);

    if (url.pathname === '/api/contest') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = new Headers();
      Object.entries(req.headers).forEach(([k, v]) => { if (typeof v === 'string') headers.set(k, v); });
      if (!headers.has('x-forwarded-for')) headers.set('x-forwarded-for', req.socket.remoteAddress || '');
      const request = new Request(url, {
        method: req.method, headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
      });
      const response = await api.fetch(request);
      const outHeaders = Object.assign({}, extra);
      response.headers.forEach((v, k) => { outHeaders[k] = v; });
      res.writeHead(response.status, outHeaders);
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }

    let pathname = url.pathname;
    const rewrite = (config.rewrites || []).find((r) => r.source === pathname);
    if (rewrite) pathname = rewrite.destination;
    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.normalize(path.join(pub, decodeURIComponent(pathname)));
    if (!file.startsWith(pub) || !existsSync(file)) {
      res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, extra));
      res.end('Not found');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, Object.assign({ 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }, extra));
    res.end(body);
  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Server error');
  }
});

server.listen(PORT, () => { console.log('Contest site running at http://localhost:' + PORT); });
