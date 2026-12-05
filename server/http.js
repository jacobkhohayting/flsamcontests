// Translates between HTTP (a web-standard Request / Response) and the backend in core.js.

import { handle, exportCsv } from './core.js';
import { loadImage } from './play.js';

const MAX_BODY_BYTES = 4 * 1024 * 1024;

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

const json = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200, headers: JSON_HEADERS });
const text = (body, status, extra) => new Response(body, {
  status: status || 200,
  headers: Object.assign({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, extra),
});

function clientIp(request) {
  const fwd = request.headers.get('x-forwarded-for') || '';
  return (fwd.split(',')[0] || request.headers.get('x-real-ip') || '').trim().slice(0, 60);
}

export async function handleRequest(request) {
  const url = new URL(request.url);
  const ctx = { ip: clientIp(request) };
  const method = request.method.toUpperCase();

  if (method === 'GET' || method === 'HEAD') {
    if (url.searchParams.has('img')) {
      let img = null;
      try { img = await loadImage(url.searchParams.get('img')); } catch (err) { console.error('[image]', err && err.message); }
      if (!img) return text('Image not found.', 404);
      return new Response(img.bytes, {
        status: 200,
        headers: {
          'Content-Type': img.type,
          'Cache-Control': 'private, max-age=86400, immutable',
          'X-Content-Type-Options': 'nosniff',
          // An SVG opened on its own could otherwise run script on this site's address. This forbids it.
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        },
      });
    }
    if (url.searchParams.has('export')) {
      const out = await exportCsv(url.searchParams, ctx);
      return new Response(out.text, {
        status: out.status,
        headers: { 'Content-Type': (out.json ? 'application/json' : out.status === 200 ? 'text/csv' : 'text/plain') + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' },
      });
    }
    return text('Contest API is running. The website talks to this address; there is nothing to see here.');
  }

  if (method !== 'POST') return text('Method not allowed.', 405, { Allow: 'GET, POST' });

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) return json({ ok: false, error: 'That request is too large.' }, 413);
  let raw;
  try { raw = await request.text(); } catch (err) { return json({ ok: false, error: 'Could not read the request.' }, 400); }
  if (raw.length > MAX_BODY_BYTES) return json({ ok: false, error: 'That request is too large.' }, 413);
  let payload;
  try { payload = JSON.parse(raw); } catch (err) { return json({ ok: false, error: 'Request body must be JSON.' }, 400); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return json({ ok: false, error: 'Request body must be a JSON object.' }, 400);
  return json(await handle(payload, ctx));
}
