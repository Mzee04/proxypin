import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { json, safeError } from '../agent/src/report.ts';
import { status } from '../agent/src/state.ts';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/status.js', ['status.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
]);

createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' }).end('GET only');
    return;
  }
  try {
    if (request.url === '/api/status') {
      const body = json(await status());
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(body);
      return;
    }
    const asset = assets.get(request.url ?? '');
    if (!asset) {
      response.writeHead(404).end('Page unavailable');
      return;
    }
    const [path, type] = asset;
    const body = await readFile(new URL(path, import.meta.url));
    response.writeHead(200, { 'Content-Type': type }).end(body);
  } catch (error) {
    if (!response.headersSent) response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(json({ error: safeError(error) }));
  }
}).listen(4318, '127.0.0.1', () => console.log('ProxyPin status is listening on http://127.0.0.1:4318'));
