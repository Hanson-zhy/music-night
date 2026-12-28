'use strict';

/*
 * 酷狗出口协调服务（服务器侧）。
 *
 * 架构（对之前“服务器签名再发手机”的简化）：
 *   服务器只 POST 歌曲参数 -> 手机上的 Go 服务
 *   手机用自己 App 里的 token / mid / dfid 在本地构造签名请求、用手机网络请求，
 *   然后只把酷狗返回的 JSON（含 url）带回服务器。
 *   服务器不再持有酷狗凭据，也不再构造签名请求。
 *
 * 对外：
 *   POST /resolve?key=... {hash, album_id, album_audio_id, quality}
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const HOST = cfg.listenHost;
const PORT = Number(cfg.port);
const AUTH = String(cfg.authKey);
const PHONE = `http://${cfg.phoneHost}:${cfg.phonePort}`;
const MAX_BODY = 1 << 20;

function now() { return new Date().toISOString(); }
function log(...parts) { console.log(`[${now()}]`, ...parts); }
function safeEqual(a, b) {
  const aa = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (aa.length !== bb.length) return false;
  return crypto.timingSafeEqual(aa, bb);
}
function authOk(reqUrl) {
  try {
    return safeEqual(new URL(reqUrl, 'http://x').searchParams.get('key'), AUTH);
  } catch { return false; }
}
function json(res, status, obj) {
  const body = JSON.stringify(obj);
  if (res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (!authOk(req.url)) return json(res, 403, { error: 'forbidden' });

    if (req.method === 'GET' && u.pathname === '/health') {
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && u.pathname === '/resolve') {
      const raw = await readBody(req);
      let opts;
      try { opts = JSON.parse(raw.toString('utf8')); } catch { return json(res, 400, { error: 'bad json' }); }
      if (!opts.hash) return json(res, 400, { error: 'hash required' });

      let r;
      try {
        r = await fetch(`${PHONE}/resolve?key=${encodeURIComponent(AUTH)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hash: opts.hash,
            album_id: Number(opts.album_id ?? 0),
            album_audio_id: Number(opts.album_audio_id ?? 0),
            quality: opts.quality || 'flac',
          }),
          signal: AbortSignal.timeout(45000),
        });
      } catch (e) {
        log('phone unavailable', e.message);
        return json(res, 504, { error: 'phone unavailable: ' + e.message });
      }

      const text = await r.text();
      if (!r.ok) {
        log('phone resolve error', r.status, text.slice(0, 200));
        return json(res, r.status === 502 ? 502 : 504, { error: 'phone resolve failed', status: r.status, body: text.slice(0, 500) });
      }
      let body;
      try { body = JSON.parse(text); } catch {
        return json(res, 502, { error: 'phone response non-json', body: text.slice(0, 1000) });
      }
      log('resolve done', opts.hash, opts.quality || 'flac', 'status', body.status, 'errcode', body.errcode || '');
      return json(res, 200, body);
    }

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    log('error', e.message);
    if (!res.writableEnded) json(res, 500, { error: 'internal' });
  }
});

server.listen(PORT, HOST, () => {
  log(`listening on http://${HOST}:${PORT}`);
});

process.on('SIGTERM', () => { server.close(() => process.exit(0)); });
process.on('SIGINT', () => { server.close(() => process.exit(0)); });
