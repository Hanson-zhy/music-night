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

function fileInData(rel) {
  if (!rel) return null;
  const abs = path.resolve(DATA_DIR, rel);
  if (!abs.startsWith(DATA_DIR + path.sep) || !fs.existsSync(abs)) return null;
  return { rel, abs };
}

function findMp3File(s) {
  if (!s || !s.file) return null;
  const mainExt = String((s.selected && s.selected.ext) || path.extname(s.file).slice(1)).toLowerCase();
  if (mainExt === 'mp3') return s.file;

  // Primary: state's explicit mp3 record (matched by mixsongid).
  if (s.mp3 && s.mp3.file && fileInData(s.mp3.file)) return s.mp3.file;

  // Fallback: match by the same base name in the same directory, or in an
  // optional MP3/ folder. This supports manually moved files / folder layout.
  const base = path.basename(s.file, path.extname(s.file));
  for (const dir of [path.dirname(s.file), '.', 'MP3', 'mp3']) {
    const rel = path.join(dir, base + '.mp3');
    if (fileInData(rel)) return rel;
  }
  return null;
}

function mp3Asset(s) {
  if (!s) return null;
  const mainExt = String((s.selected && s.selected.ext) || path.extname(s.file || '').slice(1)).toLowerCase();
  const file = findMp3File(s);
  if (!file) return null;
  const fromMain = mainExt === 'mp3';
  const matched = !fromMain && s.mp3 && s.mp3.file === file ? s.mp3 : null;
  const size = (matched && matched.fileSize) || (fileInData(file) && fs.statSync(fileInData(file).abs).size);
  return {
    file,
    selected: (matched && matched.selected) || (fromMain ? s.selected : { ext: 'mp3' }),
    size,
    fromMain,
  };
}

function playlistResponse() {
  const state = loadState();
  const songs = [];
  for (const id of orderedIds(state)) {
    const s = state.songs[id];
    if (!s || !s.file) continue;
    const file = path.resolve(DATA_DIR, s.file);
    if (!file.startsWith(DATA_DIR + path.sep) || !fs.existsSync(file)) continue;
    const mainExt = String((s.selected && s.selected.ext) || path.extname(s.file).slice(1)).toLowerCase();
    const mainQuality = (s.selected && s.selected.quality) || '';
    const mp3 = mp3Asset(s);
    let mp3Ok = false;
    if (mp3 && mp3.file) {
      const f = path.resolve(DATA_DIR, mp3.file);
      mp3Ok = f.startsWith(DATA_DIR + path.sep) && fs.existsSync(f);
    }
    const mp3Ext = mp3Ok ? String((mp3.selected && mp3.selected.ext) || 'mp3').toLowerCase() : '';
    const mp3Quality = mp3Ok ? ((mp3.selected && mp3.selected.quality) || '') : '';
    const mp3Bitrate = mp3Ok && mp3.selected ? mp3.selected.bitrate : null;
    const mp3Size = mp3Ok ? (mp3.size || null) : null;
    songs.push({
      id,
      order: songs.length + 1,
      playlistOrder: s.playlistOrder || null,
      name: s.name || '',
      artists: s.artists || '',
      album: s.album || '',
      ext: mp3Ok ? mp3Ext : mainExt,
      quality: mp3Ok ? mp3Quality : mainQuality,
      bitrate: mp3Ok ? mp3Bitrate : (s.selected && s.selected.bitrate),
      size: mp3Ok ? mp3Size : (s.fileSize || null),
      url: `/audio/${encodeURIComponent(id)}?q=${mp3Ok ? 'mp3' : 'hq'}`,
      hqUrl: `/audio/${encodeURIComponent(id)}?q=hq`,
      hqExt: mainExt,
      hqQuality: mainQuality,
      hqBitrate: s.selected && s.selected.bitrate,
      hqSize: s.fileSize || null,
      mp3Url: mp3Ok ? `/audio/${encodeURIComponent(id)}?q=mp3` : null,
      mp3Ext: mp3Ok ? mp3Ext : null,
      mp3Quality: mp3Ok ? mp3Quality : null,
      mp3Bitrate: mp3Ok ? mp3Bitrate : null,
      mp3Size: mp3Ok ? mp3Size : null,
      hasMp3: mp3Ok,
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

async function serveAudio(req, res, id, quality) {
  const state = loadState();
  const s = state.songs[id];
  if (!s || !s.file) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  let fileRel = s.file;
  let ext = String((s.selected && s.selected.ext) || path.extname(s.file).slice(1)).toLowerCase();
  if (String(quality || '').toLowerCase() === 'mp3') {
    const matched = mp3Asset(s);
    if (ext !== 'mp3' && matched && matched.file) {
      fileRel = matched.file;
      ext = String((matched.selected && matched.selected.ext) || 'mp3').toLowerCase();
    }
  }
  const file = path.resolve(DATA_DIR, fileRel);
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
      await serveAudio(req, res, id, u.searchParams.get('q'));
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
