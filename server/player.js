#!/usr/bin/env node
'use strict';

/*
 * Minimal ordered music player.
 *
 * The sync state has a top-level `order` array (playlist sort order). The API
 * returns songs in that exact order; the page never sorts or shuffles them.
 * Audio files stay in /root/Music; the page streams them with HTTP Range.
 */

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileP = promisify(execFile);

const CONFIG_PATH = path.join(__dirname, 'config.json');
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const DATA_DIR = path.resolve(cfg.dataDir);
const STATE_FILE = cfg.stateFile || path.join(DATA_DIR, '.kugou-sync-state.json');
const PROGRESS_FILE = path.join(DATA_DIR, '.kugou-sync-progress.json');
const PAGE_FILE = path.join(__dirname, 'player.html');
const PORT = Number(cfg.playerPort || process.env.PORT || 8791);

const MIME = {
  flac: 'audio/flac',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ape: 'audio/x-ape',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
};

function loadState() {
  const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (!state.songs || typeof state.songs !== 'object') state.songs = {};
  return state;
}

function orderedIds(state) {
  if (Array.isArray(state.order) && state.order.length) return state.order.map(String);
  // Older state files may not have `order`: fall back to playlistOrder.
  return Object.values(state.songs)
    .slice()
    .sort((a, b) => Number(a.playlistOrder || 0) - Number(b.playlistOrder || 0))
    .map((s) => String(s.mixsongid));
}

function playlistResponse() {
  const state = loadState();
  const songs = [];
  for (const id of orderedIds(state)) {
    const s = state.songs[id];
    if (!s || !s.file) continue;
    const file = path.resolve(DATA_DIR, s.file);
    if (!file.startsWith(DATA_DIR + path.sep) || !fs.existsSync(file)) continue;
    songs.push({
      id,
      order: songs.length + 1,
      playlistOrder: s.playlistOrder || null,
      name: s.name || '',
      artists: s.artists || '',
      album: s.album || '',
      ext: (s.selected && s.selected.ext) || '',
      quality: (s.selected && s.selected.quality) || '',
      bitrate: s.selected && s.selected.bitrate,
      size: s.fileSize || null,
      url: `/audio/${encodeURIComponent(id)}`,
    });
  }
  return {
    playlistId: state.playlistId || null,
    updatedAt: state.updatedAt || null,
    count: songs.length,
    songs,
  };
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function serveAudio(req, res, id) {
  const state = loadState();
  const s = state.songs[id];
  if (!s || !s.file) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  const file = path.resolve(DATA_DIR, s.file);
  if (!file.startsWith(DATA_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('forbidden');
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(file);
  } catch (_) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('file missing');
    return;
  }

  const size = stat.size;
  const ext = String((s.selected && s.selected.ext) || path.extname(s.file).slice(1)).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const range = req.headers.range;
  let start = 0;
  let end = size - 1;
  let status = 200;
  let contentRange = null;

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    if (m[1] === '') {
      const suffix = Number(m[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      start = Math.max(0, size - suffix);
    } else {
      start = Number(m[1]);
    }
    if (m[2]) end = Number(m[2]);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    end = Math.min(end, size - 1);
    status = 206;
    contentRange = `bytes ${start}-${end}/${size}`;
  }

  const headers = {
    'Content-Type': type,
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
  };
  if (contentRange) headers['Content-Range'] = contentRange;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

async function syncStatus() {
  const { stdout } = await execFileP(
    'systemctl',
    [
      'show',
      'kugou-sync.service',
      '--property=ActiveState,SubState,Result,ExecMainStatus,ExecMainStartTimestamp,ExecMainExitTimestamp',
    ],
    { timeout: 5000 }
  );
  const p = {};
  for (const line of String(stdout).trim().split('\n')) {
    const i = line.indexOf('=');
    if (i >= 0) p[line.slice(0, i)] = line.slice(i + 1);
  }
  let progress = null;
  try {
    progress = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
  } catch (_) {
    // no progress file yet
  }
  return {
    running: ['active', 'activating', 'deactivating'].includes(p.ActiveState),
    activeState: p.ActiveState || '',
    subState: p.SubState || '',
    result: p.Result || '',
    exitCode: p.ExecMainStatus || '',
    start: p.ExecMainStartTimestamp || '',
    finish: p.ExecMainExitTimestamp || '',
    progress,
  };
}

async function startSync() {
  const st = await syncStatus();
  if (st.running) return { ...st, alreadyRunning: true };
  await execFileP('systemctl', ['start', '--no-block', 'kugou-sync.service'], { timeout: 5000 });
  return { started: true };
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(u.pathname);
    const method = req.method || 'GET';

    if (pathname === '/api/sync') {
      if (method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' });
        res.end();
        return;
      }
      const started = await startSync();
      sendJson(res, started.alreadyRunning ? 200 : 202, started);
      return;
    }
    if (pathname === '/api/sync/status') {
      sendJson(res, 200, await syncStatus());
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end();
      return;
    }

    if (pathname === '/api/playlist') {
      sendJson(res, 200, playlistResponse());
      return;
    }
    if (pathname === '/api/health') {
      sendJson(res, 200, { ok: true, service: 'kugou-player' });
      return;
    }
    if (pathname.startsWith('/audio/')) {
      const id = pathname.slice('/audio/'.length);
      await serveAudio(req, res, id);
      return;
    }
    if (pathname === '/' || pathname === '/index.html') {
      const html = await fsp.readFile(PAGE_FILE);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': html.length,
        'Cache-Control': 'no-store',
      });
      if (method === 'HEAD') res.end();
      else res.end(html);
      return;
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  } catch (e) {
    console.error(new Date().toISOString(), e);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('internal error');
    } else {
      res.destroy();
    }
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(new Date().toISOString(), `player listening on 127.0.0.1:${PORT}`);
});
