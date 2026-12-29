#!/usr/bin/env node
'use strict';

/*
 * Kugou playlist sync.
 *
 * Flow:
 *   music-night.hanson.dpdns.org share URL -> collection id
 *   -> local KuGouMusicApi (/playlist/track/all) -> track list
 *   -> choose best relate_goods entry
 *   -> server egress /resolve -> phone egress (local Kugou app credentials + phone network)
 *   -> download CDN file to /root/Music -> verify MD5/size -> update state
 *
 * The Kugou hash is the MD5 of the audio file. A track (version) is identified by
 * mixsongid; one mixsongid can have several hash entries (128 / 320 / FLAC / hi-res).
 * Different versions of the same song have different mixsongids.
 */

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');

const CONFIG_PATH = path.join(__dirname, 'config.json');
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

function loadDotEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
loadDotEnv();
const SHARE_URL = process.env.PLAYLIST_SHARE_URL || cfg.playlistShareUrl;

const valueAfter = (flag) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const OPT_LIMIT = valueAfter('--limit') ? Number(valueAfter('--limit')) : null;
const OPT_ONLY = valueAfter('--only') ? String(valueAfter('--only')) : null;
const OPT_FORCE = process.argv.includes('--force');
const OPT_DRY = process.argv.includes('--dry-run');

const DATA_DIR = cfg.dataDir;
const STATE_FILE = cfg.stateFile || path.join(DATA_DIR, '.kugou-sync-state.json');
const PROGRESS_FILE = path.join(DATA_DIR, '.kugou-sync-progress.json');
const PLAYLIST_API = String(cfg.playlistApiUrl || 'http://127.0.0.1:3123').replace(/\/$/, '');
const EGRESS_URL = `http://${cfg.listenHost}:${cfg.port}`;

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function numeric(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) return { version: 1, playlistId: null, songs: {} };
  const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  if (!state.songs || typeof state.songs !== 'object') state.songs = {};
  return state;
}

async function saveState(state) {
  state.updatedAt = new Date().toISOString();
  const tmp = `${STATE_FILE}.tmp`;
  await fsp.writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await fsp.chmod(tmp, 0o600).catch(() => {});
  await fsp.rename(tmp, STATE_FILE);
}

let progressWriteChain = Promise.resolve();

function saveProgress(progress) {
  const snapshot = JSON.stringify({ ...progress, updatedAt: new Date().toISOString() }, null, 2);
  progressWriteChain = progressWriteChain
    .then(async () => {
      const tmp = `${PROGRESS_FILE}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, `${snapshot}\n`, { mode: 0o644 });
      await fsp.rename(tmp, PROGRESS_FILE);
    })
    .catch(() => {});
  return progressWriteChain;
}

async function resolvePlaylistId() {
  if (SHARE_URL) {
    try {
      const res = await fetch(SHARE_URL, {
        redirect: 'follow',
        headers: { 'user-agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(30000),
      });
      let id = null;
      try {
        id = new URL(res.url).searchParams.get('global_specialid');
      } catch (_) {
        // ignore
      }
      if (!id) {
        const text = await res.text();
        const m = text.match(/global_specialid=(collection_[0-9_]+)/);
        if (m) id = m[1];
      }
      if (id && /^collection_/.test(id)) {
        log('share ->', id);
        return id;
      }
      log('share page did not expose a collection id; falling back');
    } catch (e) {
      log('share fetch failed:', e.message);
    }
  }
  if (cfg.playlistId) return cfg.playlistId;
  throw new Error('no playlistId / playlistShareUrl configured');
}

async function fetchPlaylist(playlistId) {
  const pageSize = 300;
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const url = `${PLAYLIST_API}/playlist/track/all?id=${encodeURIComponent(playlistId)}&pagesize=${pageSize}&page=${page}`;
    const res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`playlist API HTTP ${res.status}`);
    const d = await res.json();
    const songs = d && d.data && Array.isArray(d.data.songs) ? d.data.songs : [];
    if (!songs.length) {
      if (all.length === 0) throw new Error(`playlist API returned no songs: ${JSON.stringify(d).slice(0, 300)}`);
      break;
    }
    all.push(...songs);
    if (songs.length < pageSize) break;
  }
  return all;
}

function qualityFor(entry) {
  const br = numeric(entry.bitrate);
  if (numeric(entry.level) >= 5 || br >= 700) return 'flac';
  if (br >= 300) return '320';
  return '128';
}

function inferExt(response, entry) {
  let ext = String(response.extName || '').replace(/^\./, '').toLowerCase();
  if (['flac', 'mp3', 'm4a', 'ape', 'wav', 'ogg'].includes(ext)) return ext;
  return numeric(entry.bitrate) >= 700 ? 'flac' : 'mp3';
}

async function egressResolve(track, entry, quality) {
  const body = JSON.stringify({
    hash: entry.hash,
    album_id: numeric(track.album_id),
    album_audio_id: numeric(track.mixsongid),
    quality,
  });
  const res = await fetch(`${EGRESS_URL}/resolve?key=${encodeURIComponent(cfg.authKey)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(120000),
  });
  const text = await res.text();
  let d;
  try {
    d = JSON.parse(text);
  } catch (_) {
    throw new Error(`egress non-JSON HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`egress HTTP ${res.status}: ${text.slice(0, 200)}`);
  return d;
}

async function pickResolve(track) {
  const goods = (track.relate_goods || [])
    .filter((g) => g && g.hash)
    .slice()
    .sort((a, b) => numeric(b.bitrate) - numeric(a.bitrate) || numeric(b.level) - numeric(a.level));
  if (!goods.length) throw new Error('no relate_goods entries');

  const failures = [];
  for (const g of goods) {
    const quality = qualityFor(g);
    let d;
    try {
      d = await egressResolve(track, g, quality);
    } catch (e) {
      failures.push(`${quality}/${g.hash}: ${e.message}`);
      continue;
    }
    if (numeric(d.status) !== 1 || !Array.isArray(d.url) || !d.url.length) {
      failures.push(`${quality}/${g.hash}: status ${d.status}`);
      continue;
    }
    const actualHash = String(d.hash || d.std_hash || g.hash).toUpperCase();
    const actualEntry = goods.find((x) => String(x.hash).toUpperCase() === actualHash) || g;
    return {
      response: d,
      requested: g,
      requestedQuality: quality,
      entry: actualEntry,
      actualHash,
    };
  }
  throw new Error(`all qualities failed: ${failures.slice(-3).join(' | ')}`);
}

function mp3Goods(track) {
  return (track.relate_goods || [])
    .filter((g) => g && g.hash && ['320', '128'].includes(qualityFor(g)))
    .slice()
    .sort((a, b) => numeric(b.bitrate) - numeric(a.bitrate) || numeric(b.level) - numeric(a.level));
}

async function pickMp3Resolve(track) {
  const goods = mp3Goods(track);
  if (!goods.length) return null;
  const failures = [];
  for (const g of goods) {
    const quality = qualityFor(g);
    let d;
    try {
      d = await egressResolve(track, g, quality);
    } catch (e) {
      failures.push(`${quality}/${g.hash}: ${e.message}`);
      continue;
    }
    if (numeric(d.status) !== 1 || !Array.isArray(d.url) || !d.url.length) {
      failures.push(`${quality}/${g.hash}: status ${d.status}`);
      continue;
    }
    const actualHash = String(d.hash || d.std_hash || g.hash).toUpperCase();
    const actualEntry = goods.find((x) => String(x.hash).toUpperCase() === actualHash) || g;
    const ext = inferExt(d, actualEntry);
    if (ext !== 'mp3') {
      failures.push(`${quality}/${g.hash}: returned ${ext}`);
      continue;
    }
    return {
      response: d,
      requested: g,
      requestedQuality: quality,
      entry: actualEntry,
      actualHash,
      ext,
    };
  }
  throw new Error(`all mp3 qualities failed: ${failures.slice(-3).join(' | ')}`);
}

function mp3StateComplete(track, state) {
  const key = String(track.mixsongid ?? track.audio_id);
  const prev = state.songs[key];
  if (!prev) return false;
  const mainExt = String((prev.selected && prev.selected.ext) || '').toLowerCase();
  if (mainExt === 'mp3') return true;
  if (prev.mp3Unavailable) return true;
  const m = prev.mp3;
  if (!m || !m.file || !m.selected || !m.selected.hash) return false;
  const file = path.join(DATA_DIR, m.file);
  if (!fs.existsSync(file)) return false;
  if (m.fileSize && numeric(m.fileSize) !== fs.statSync(file).size) return false;
  return true;
}

async function fillMp3(orderedTracks, state, progress) {
  let tasks = orderedTracks.filter((track) => {
    const key = String(track.mixsongid ?? track.audio_id);
    return state.songs[key] && (OPT_FORCE || !mp3StateComplete(track, state));
  });
  if (OPT_ONLY) tasks = tasks.filter((track) => String(track.mixsongid ?? track.audio_id) === OPT_ONLY);
  if (OPT_LIMIT !== null) tasks = tasks.slice(0, OPT_LIMIT);
  if (!tasks.length) return { failures: [], downloaded: 0 };

  progress.phase = 'downloading';
  progress.running = true;
  const mainPending = numeric(progress.pendingCount);
  progress.mp3PendingCount = tasks.length;
  if (mainPending === 0) {
    progress.pendingCount = tasks.length;
    progress.newCount = 0;
    progress.changedCount = tasks.length;
  } else {
    progress.pendingCount = Math.max(mainPending, tasks.length);
  }
  progress.jobs = tasks.map((track) => {
    const key = String(track.mixsongid ?? track.audio_id);
    const top = mp3Goods(track)[0];
    return {
      id: key,
      name: track.name,
      artists: artistsOf(track),
      status: 'waiting',
      bytes: 0,
      total: numeric(top && top.size),
      ext: null,
      quality: null,
      bitrate: null,
      error: null,
    };
  });
  progress.current = null;
  await saveProgress(progress);

  let downloaded = 0;
  const failures = [];
  for (const track of tasks) {
    const key = String(track.mixsongid ?? track.audio_id);
    const job = progress.jobs.find((j) => j.id === key);
    if (!job) continue;
    job.status = 'downloading';
    progress.current = key;
    await saveProgress(progress);
    try {
      const picked = await pickMp3Resolve(track);
      if (!picked) {
        const st = state.songs[key];
        if (st) st.mp3Unavailable = true;
        job.status = 'done';
        job.error = 'no mp3 source';
        progress.current = null;
        await saveState(state);
        await saveProgress(progress);
        log('mp3 unavailable', key, track.name);
        continue;
      }
      const file = destFor(state, track, picked.ext, 'mp3');
      const finalPath = path.join(DATA_DIR, file);
      const partPath = `${finalPath}.part`;
      const urls = [
        ...(Array.isArray(picked.response.url) ? picked.response.url : []),
        ...(Array.isArray(picked.response.backupUrl) ? picked.response.backupUrl : []),
      ].filter(Boolean);
      job.ext = picked.ext;
      job.quality = qualityFor(picked.entry);
      job.bitrate = numeric(picked.entry.bitrate);
      job.total = numeric(picked.response.fileSize) || job.total;
      await saveProgress(progress);
      log('mp3 download', key, track.name, 'quality', picked.requestedQuality,
        'bytes', picked.response.fileSize);

      let lastProgressAt = 0;
      const onProgress = (received, total) => {
        job.bytes = received;
        if (total) job.total = total;
        const now = Date.now();
        if (now - lastProgressAt >= 250) {
          lastProgressAt = now;
          saveProgress(progress);
        }
      };
      await downloadWithFallback(urls, partPath, onProgress);
      const size = (await fsp.stat(partPath)).size;
      if (picked.response.fileSize && numeric(picked.response.fileSize) !== size) {
        throw new Error(`mp3 size mismatch: got ${size}, expected ${picked.response.fileSize}`);
      }
      const md5 = await md5File(partPath);
      if (picked.actualHash && md5.toLowerCase() !== picked.actualHash.toLowerCase()) {
        throw new Error(`mp3 md5 mismatch: got ${md5}, expected ${picked.actualHash}`);
      }
      await fsp.rename(partPath, finalPath);
      const st = state.songs[key];
      if (!st) throw new Error('missing song state');
      st.mp3 = {
        requestedQuality: picked.requestedQuality,
        requestedHash: String(picked.requested.hash).toUpperCase(),
        selected: {
          hash: picked.actualHash,
          ext: picked.ext,
          bitrate: numeric(picked.entry.bitrate),
          level: numeric(picked.entry.level),
          size,
          quality: qualityFor(picked.entry),
        },
        file,
        fileSize: size,
        md5,
        downloadedAt: new Date().toISOString(),
      };
      delete st.mp3Unavailable;
      downloaded++;
      progress.mp3Downloaded = (numeric(progress.mp3Downloaded) || 0) + 1;
      job.status = 'done';
      job.bytes = size;
      job.total = size;
      progress.current = null;
      await saveState(state);
      await saveProgress(progress);
      log('mp3 done', key, file, `${(size / 1024 / 1024).toFixed(1)}MB`, md5);
    } catch (e) {
      job.status = 'failed';
      job.error = e.message;
      progress.failed = (numeric(progress.failed) || 0) + 1;
      failures.push(`${key} ${track.name} mp3: ${e.message}`);
      progress.current = null;
      await saveProgress(progress);
      log('MP3 FAIL', key, track.name, e.message);
    }
  }
  return { failures, downloaded };
}

async function md5File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function downloadOne(url, part, onProgress) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(15 * 60 * 1000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!res.body) throw new Error('empty response body');

  const total = Number(res.headers.get('content-length') || 0);
  const out = fs.createWriteStream(part);
  const reader = res.body.getReader();
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      received += chunk.length;
      if (!out.write(chunk)) await once(out, 'drain');
      if (onProgress) onProgress(received, total);
    }
    await new Promise((resolve, reject) => {
      out.on('error', reject);
      out.end(resolve);
    });
    return received;
  } catch (e) {
    out.destroy();
    throw e;
  }
}

async function downloadWithFallback(urls, part, onProgress) {
  let lastError;
  for (const url of urls) {
    if (!url) continue;
    try {
      await downloadOne(url, part, onProgress);
      return;
    } catch (e) {
      lastError = e;
      await fsp.unlink(part).catch(() => {});
      if (onProgress) onProgress(0, 0);
    }
  }
  throw lastError || new Error('no download URL');
}

function cleanBase(name) {
  let base = String(name || '')
    .replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  base = Array.from(base).slice(0, 75).join('').trim();
  return base || 'unknown';
}

function destFor(state, track, ext, asset = 'main') {
  const key = String(track.mixsongid ?? track.audio_id);
  const base = cleanBase(track.name);
  let file = `${base}.${ext}`;

  const used = new Map();
  for (const [k, v] of Object.entries(state.songs)) {
    if (!v) continue;
    if (v.file) used.set(String(v.file).toLowerCase(), k);
    if (v.mp3 && v.mp3.file) used.set(String(v.mp3.file).toLowerCase(), k);
  }
  const current = asset === 'mp3'
    ? (state.songs[key] && state.songs[key].mp3 ? state.songs[key].mp3.file : null)
    : (state.songs[key] ? state.songs[key].file : null);
  const collides = used.has(file.toLowerCase()) && used.get(file.toLowerCase()) !== key;
  const existsForOther = fs.existsSync(path.join(DATA_DIR, file)) && current !== file;
  if (collides || existsForOther) {
    file = `${base} [${key}].${ext}`;
  }
  return file;
}

function trackOrderMap(tracks) {
  const map = new Map();
  tracks.forEach((t, i) => map.set(String(t.mixsongid ?? t.audio_id), i + 1));
  return map;
}

function artistsOf(track) {
  return (track.singerinfo || []).map((s) => s && s.name).filter(Boolean).join('、') || '';
}

function normalizeSongText(s) {
  return String(s || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function artistIdentity(artists) {
  return String(artists || '')
    .split('、')
    .map(normalizeSongText)
    .filter(Boolean)
    .sort()
    .join('|');
}

// Conservative identity check for reusing an audio file under a new mixsongid:
// title and artists must match; album is allowed to differ (reissue/compilation).
function sameSong(state, track) {
  return normalizeSongText(state.name) === normalizeSongText(track.name) &&
    artistIdentity(state.artists) === artistIdentity(artistsOf(track));
}

async function deleteRemovedFiles(removed, state) {
  for (const r of removed) {
    for (const file of [r.file, r.mp3File].filter(Boolean)) {
      const used = Object.values(state.songs).some((s) => s && (s.file === file || (s.mp3 && s.mp3.file === file)));
      if (used) continue;
      try {
        await fsp.unlink(path.join(DATA_DIR, file));
        if (file === r.file) r.fileDeleted = true;
      } catch (_) {
        // missing file is fine
      }
    }
  }
}

function trackInfo(track, state) {
  const key = String(track.mixsongid ?? track.audio_id);
  const goods = (track.relate_goods || [])
    .filter((g) => g && g.hash)
    .slice()
    .sort((a, b) => numeric(b.bitrate) - numeric(a.bitrate) || numeric(b.level) - numeric(a.level));
  const top = goods[0] || null;
  const topHash = top ? String(top.hash).toUpperCase() : null;
  const prev = state.songs[key] || null;
  const prevFile = prev && prev.file ? path.join(DATA_DIR, prev.file) : null;
  const fileExists = !!(prevFile && fs.existsSync(prevFile));
  const sizeOk = fileExists && (!prev.fileSize || numeric(prev.fileSize) === fs.statSync(prevFile).size);
  const sameTop = !!(prev && prev.topHash && topHash && String(prev.topHash).toUpperCase() === topHash);
  const complete = !!(prev && fileExists && sizeOk && sameTop && prev.selected && prev.selected.hash);
  return { key, track, prev, top, topHash, complete };
}

async function main() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const state = loadState();
  const progress = {
    running: true,
    phase: 'detecting',
    total: 0,
    pendingCount: 0,
    mainPendingCount: 0,
    mp3PendingCount: 0,
    mp3Downloaded: 0,
    newCount: 0,
    changedCount: 0,
    reusedCount: 0,
    removedCount: 0,
    metadataUpdated: 0,
    modifiedCount: 0,
    orderChanged: false,
    processed: 0,
    downloaded: 0,
    skipped: 0,
    failed: 0,
    jobs: [],
    removed: [],
    current: null,
    startedAt: new Date().toISOString(),
    result: null,
    error: null,
  };
  await saveProgress(progress);

  const playlistId = await resolvePlaylistId();
  const tracks = await fetchPlaylist(playlistId);
  log(`playlist ${playlistId}: ${tracks.length} tracks`);
  state.playlistId = playlistId;

  // The playlist API returns the collection in its sort order. Keep that exact
  // order in a top-level array: the `songs` object uses numeric-string keys, and
  // JavaScript enumerates those by numeric value, not by playlist order.
  const orderedTracks = tracks.slice().sort((a, b) => {
    const sa = Number(a.sort);
    const sb = Number(b.sort);
    if (Number.isFinite(sa) && Number.isFinite(sb)) return sa - sb;
    return 0;
  });
  const order = trackOrderMap(orderedTracks);
  const nextOrder = orderedTracks.map((t) => String(t.mixsongid ?? t.audio_id));
  const currentKeys = new Set(nextOrder);
  const previousOrder = Array.isArray(state.order) ? state.order.map(String) : [];
  progress.total = orderedTracks.length;
  progress.phase = 'checking';
  await saveProgress(progress);

  if (OPT_DRY) {
    const removedKeys = Object.keys(state.songs).filter((k) => !currentKeys.has(k));
    const pending = orderedTracks
      .map((t) => trackInfo(t, state))
      .filter((x) => OPT_FORCE || !x.complete);
    log('dry run:', JSON.stringify({
      removed: removedKeys,
      pending: pending.map((x) => x.key),
      orderChanged: JSON.stringify(previousOrder) !== JSON.stringify(nextOrder),
    }));
    progress.running = false;
    progress.phase = 'complete';
    progress.finishedAt = new Date().toISOString();
    progress.result = 'success';
    await saveProgress(progress);
    return;
  }

  // Songs that no longer exist in the Kugou share. Keep their files for now:
  // a brand-new mixsongid may be the same song with the same audio hash.
  const removed = [];
  const removedStates = new Map();
  for (const key of Object.keys(state.songs)) {
    if (currentKeys.has(key)) continue;
    const prev = state.songs[key];
    removedStates.set(key, prev);
    delete state.songs[key];
    removed.push({
      id: key,
      name: prev ? prev.name : '',
      file: prev ? prev.file : null,
      mp3File: prev && prev.mp3 ? prev.mp3.file : null,
      fileDeleted: false,
      reusedBy: null,
    });
  }

  const orderChanged = JSON.stringify(previousOrder) !== JSON.stringify(nextOrder);
  state.order = nextOrder;
  for (const [key, idx] of order) {
    if (state.songs[key]) state.songs[key].playlistOrder = idx;
  }

  const infos = orderedTracks.map((t) => trackInfo(t, state));

  // Metadata-only changes (name/artist/album) don't need a new download.
  let metadataUpdated = 0;
  for (const info of infos) {
    if (!info.complete || !info.prev) continue;
    const prev = info.prev;
    const t = info.track;
    const wanted = {
      name: t.name,
      artists: artistsOf(t),
      album: (t.albuminfo && t.albuminfo.name) || '',
      album_id: t.album_id,
    };
    let changed = false;
    for (const [k, v] of Object.entries(wanted)) {
      if (String(prev[k] ?? '') !== String(v ?? '')) {
        prev[k] = v;
        changed = true;
      }
    }
    if (changed) metadataUpdated++;
  }

  const skipped = infos.filter((x) => x.complete).length;
  let pendingAll = infos.filter((x) => OPT_FORCE || !x.complete);
  if (OPT_ONLY) pendingAll = pendingAll.filter((x) => x.key === OPT_ONLY);
  let pending = pendingAll;
  if (OPT_LIMIT !== null) pending = pending.slice(0, OPT_LIMIT);

  progress.removed = removed;
  progress.removedCount = removed.length;
  progress.metadataUpdated = metadataUpdated;
  progress.orderChanged = orderChanged;
  progress.pendingCount = pending.length;
  progress.mainPendingCount = pending.length;
  progress.newCount = pending.filter((x) => !x.prev).length;
  progress.changedCount = pending.filter((x) => x.prev).length;
  progress.modifiedCount = progress.changedCount + metadataUpdated;
  progress.skipped = skipped;
  progress.jobs = pending.map((x) => ({
    id: x.key,
    name: x.track.name,
    artists: artistsOf(x.track),
    status: 'waiting',
    bytes: 0,
    total: numeric(x.top && x.top.size),
    ext: null,
    quality: null,
    bitrate: null,
    error: null,
  }));

  // A brand-new mixsongid may be the same recording (same audio hash) plus new
  // album/artist metadata. Reuse only when title + artists are the same.
  const removedByHash = new Map();
  for (const r of removed) {
    const st = removedStates.get(r.id);
    const h = st && st.selected && st.selected.hash ? String(st.selected.hash).toUpperCase() : null;
    if (!h) continue;
    if (!removedByHash.has(h)) removedByHash.set(h, []);
    removedByHash.get(h).push({ removed: r, state: st });
  }
  for (const info of pending) {
    if (info.prev) continue;
    const hashes = (info.track.relate_goods || [])
      .map((g) => String((g && g.hash) || '').toUpperCase())
      .filter(Boolean);
    let found = null;
    for (const h of hashes) {
      for (const cand of removedByHash.get(h) || []) {
        if (cand.removed.reusedBy) continue;
        if (!sameSong(cand.state, info.track)) continue;
        const file = cand.state.file ? path.join(DATA_DIR, cand.state.file) : null;
        if (!file || !fs.existsSync(file)) continue;
        found = { removed: cand.removed, state: cand.state, hash: h };
        break;
      }
      if (found) break;
    }
    if (found) {
      info.reuse = found;
      found.removed.reusedBy = info.key;
    }
  }

  // Save removals / metadata / order even when there is nothing to download.
  await saveState(state);

  progress.phase = pending.length ? 'downloading' : 'checking';
  progress.running = true;
  await saveProgress(progress);
  let downloaded = 0;
  let failed = 0;
  let reused = 0;
  const failures = [];

  for (const info of pending) {
    const { key, track, topHash } = info;
    const job = progress.jobs.find((j) => j.id === key);
    if (!job) continue;

    if (info.reuse) {
      const st = info.reuse.state;
      const reuseHash = String(st.selected.hash).toUpperCase();
      try {
        const ext = String((st.selected && st.selected.ext) || path.extname(st.file || '').slice(1) || 'flac').toLowerCase();
        const file = destFor(state, track, ext);
        const finalPath = path.join(DATA_DIR, file);
        const oldPath = path.join(DATA_DIR, st.file);
        const md5 = await md5File(oldPath);
        if (md5.toLowerCase() !== reuseHash.toLowerCase()) {
          throw new Error(`reuse md5 mismatch: ${md5} != ${reuseHash}`);
        }
        await fsp.rename(oldPath, finalPath);
        const size = (await fsp.stat(finalPath)).size;
        state.songs[key] = {
          mixsongid: key,
          name: track.name,
          artists: artistsOf(track),
          album: (track.albuminfo && track.albuminfo.name) || '',
          album_id: track.album_id,
          playlistOrder: order.get(key) || null,
          topHash,
          requestedQuality: qualityFor(info.top || st.selected),
          requestedHash: info.top ? String(info.top.hash).toUpperCase() : reuseHash,
          selected: st.selected,
          file,
          fileSize: size,
          md5,
          downloadedAt: new Date().toISOString(),
          reusedFrom: st.mixsongid || null,
        };
        reused++;
        job.status = 'reused';
        job.bytes = size;
        job.total = size;
        job.ext = ext;
        job.quality = st.selected.quality || null;
        job.bitrate = numeric(st.selected.bitrate);
        progress.reusedCount = reused;
        progress.processed = downloaded + failed + reused;
        progress.current = null;
        await saveState(state);
        await saveProgress(progress);
        log('reused', key, 'from', st.mixsongid, file, `${(size / 1024 / 1024).toFixed(1)}MB`);
        continue;
      } catch (e) {
        failed++;
        failures.push(`${key} ${track.name}: ${e.message}`);
        job.status = 'failed';
        job.error = e.message;
        progress.failed = failed;
        progress.processed = downloaded + failed + reused;
        progress.current = null;
        await saveProgress(progress);
        log('FAIL', key, track.name, e.message);
        continue;
      }
    }

    job.status = 'downloading';
    progress.current = key;
    progress.phase = 'downloading';
    await saveProgress(progress);

    try {
      const picked = await pickResolve(track);
      const d = picked.response;
      const ext = inferExt(d, picked.entry);
      const file = destFor(state, track, ext);
      const finalPath = path.join(DATA_DIR, file);
      const partPath = `${finalPath}.part`;
      const urls = [
        ...(Array.isArray(d.url) ? d.url : []),
        ...(Array.isArray(d.backupUrl) ? d.backupUrl : []),
      ].filter(Boolean);

      job.ext = ext;
      job.quality = qualityFor(picked.entry);
      job.bitrate = numeric(picked.entry.bitrate);
      job.total = numeric(d.fileSize) || job.total;
      await saveProgress(progress);

      log('download', key, track.name, 'requested', picked.requested.bitrate, 'actual', picked.entry.bitrate,
        'level', picked.entry.level, 'ext', ext, 'bytes', d.fileSize);

      let lastProgressAt = 0;
      const onProgress = (received, total) => {
        job.bytes = received;
        if (total) job.total = total;
        const now = Date.now();
        if (now - lastProgressAt >= 250) {
          lastProgressAt = now;
          saveProgress(progress);
        }
      };
      await downloadWithFallback(urls, partPath, onProgress);
      const size = (await fsp.stat(partPath)).size;
      if (d.fileSize && numeric(d.fileSize) !== size) {
        throw new Error(`size mismatch: got ${size}, expected ${d.fileSize}`);
      }
      const md5 = await md5File(partPath);
      if (picked.actualHash && md5.toLowerCase() !== picked.actualHash.toLowerCase()) {
        throw new Error(`md5 mismatch: got ${md5}, expected ${picked.actualHash}`);
      }
      await fsp.rename(partPath, finalPath);

      const oldFile = state.songs[key] && state.songs[key].file;
      state.songs[key] = {
        mixsongid: key,
        name: track.name,
        artists: artistsOf(track),
        album: (track.albuminfo && track.albuminfo.name) || '',
        album_id: track.album_id,
        playlistOrder: order.get(key) || null,
        topHash,
        requestedQuality: picked.requestedQuality,
        requestedHash: String(picked.requested.hash).toUpperCase(),
        selected: {
          hash: picked.actualHash,
          ext,
          bitrate: numeric(picked.entry.bitrate),
          level: numeric(picked.entry.level),
          size,
          quality: qualityFor(picked.entry),
        },
        file,
        fileSize: size,
        md5,
        downloadedAt: new Date().toISOString(),
      };
      downloaded++;
      job.status = 'done';
      job.bytes = size;
      job.total = size;
      progress.downloaded = downloaded;
      progress.processed = downloaded + failed;
      progress.current = null;
      await saveState(state);
      if (oldFile && oldFile !== file) {
        await fsp.unlink(path.join(DATA_DIR, oldFile)).catch(() => {});
      }
      await saveProgress(progress);
      log('done', key, file, `${(size / 1024 / 1024).toFixed(1)}MB`, md5);
    } catch (e) {
      failed++;
      failures.push(`${key} ${track.name}: ${e.message}`);
      job.status = 'failed';
      job.error = e.message;
      progress.failed = failed;
      progress.processed = downloaded + failed;
      progress.current = null;
      await saveProgress(progress);
      log('FAIL', key, track.name, e.message);
    }
  }

  const mp3Result = await fillMp3(orderedTracks, state, progress);
  const allFailures = failures.concat(mp3Result.failures);
  state.playlistId = playlistId;
  await deleteRemovedFiles(removed, state);
  await saveState(state);
  progress.running = false;
  progress.phase = 'complete';
  progress.finishedAt = new Date().toISOString();
  progress.result = allFailures.length ? 'failed' : 'success';
  progress.current = null;
  progress.reusedCount = reused;
  progress.processed = downloaded + failed + reused + mp3Result.downloaded;
  await saveProgress(progress);
  log(`summary: new=${progress.newCount} reused=${reused} mp3=${mp3Result.downloaded} removed=${removed.length} metadataUpdated=${metadataUpdated} orderChanged=${orderChanged} downloaded=${downloaded} skipped=${skipped} failed=${failed + mp3Result.failures.length}`);
  if (allFailures.length) {
    log('failures:', allFailures.slice(-10).join(' || '));
    process.exitCode = 1;
  }
}

main().catch(async (e) => {
  console.error(e);
  try {
    const p = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
    p.running = false;
    p.phase = 'complete';
    p.result = 'failed';
    p.finishedAt = new Date().toISOString();
    p.error = String(e.message || e);
    p.current = null;
    await saveProgress(p);
  } catch (_) {
    // ignore progress write failure on a fatal error
  }
  process.exit(1);
});
