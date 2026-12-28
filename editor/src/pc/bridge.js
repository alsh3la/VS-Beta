/**
 * The Windows app (VideoStudio.exe) serves this page and a small API on this
 * PC: a normal folder for projects and media, watched folders, downloads
 * from links and an exports folder. On the web none of this exists and
 * detectPC() resolves null.
 */
const HEADERS = { 'X-Video-Studio': '1' };

/** The app's state ({ version, folder, exports, watch, grim, tools }) once detected, or null. */
export let pc = null;

async function ask(path, { method = 'GET', body, json, signal } = {}) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      signal,
      headers: json === undefined ? HEADERS : { ...HEADERS, 'Content-Type': 'application/json' },
      body: json === undefined ? body : JSON.stringify(json),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('Video Studio on this PC is not answering. Close every Video Studio window and open it again.');
  }
  if (res.ok) return res;
  const text = await res.json().then((x) => x.error, () => '');
  throw Object.assign(new Error(text || `The request failed (${res.status}).`), { status: res.status, ...(res.status === 507 ? { code: 'storage_limit' } : {}) });
}

const answer = async (path, opts) => (await ask(path, opts)).json();
const enc = (path) => path.split('/').map(encodeURIComponent).join('/');

export async function detectPC() {
  try {
    if (location.hostname !== '127.0.0.1') return null;
    const res = await fetch('/api/state', { headers: HEADERS });
    if (!res.ok || !(res.headers.get('Content-Type') || '').includes('json')) return null;
    const state = await res.json();
    pc = state?.version && state.folder ? state : null;
  } catch {
    pc = null;
  }
  return pc;
}

export async function refreshPC() {
  pc = await answer('state');
  return pc;
}

/* Storage ---------------------------------------------------------------------- */

/** Blobs that came from a file the app can reach itself: Blob -> 'inbox:<id>' or 'link:<id>'. */
const origins = new WeakMap();

/** Storage backend (see storage/backends.js) for the projects folder on this PC. */
export function pcBackend() {
  const missing = (err) => {
    if (err.status === 404) return null;
    throw err;
  };
  const backend = {
    kind: 'pc',
    readBlob: (path) => ask(`files/${enc(path)}`).then((r) => r.blob(), missing),
    async readJSON(path) {
      const res = await ask(`files/${enc(path)}`).catch(missing);
      const text = await res?.text();
      return text ? JSON.parse(text) : null;
    },
    async writeBlob(path, blob) {
      const source = origins.get(blob);
      if (source && path.startsWith('media/')) {
        // The app puts the file in place itself: no trip through the browser, and no extra space on the same drive.
        const done = await ask('take', { method: 'POST', json: { source, to: path } }).then(() => true, () => false);
        if (done) return;
      }
      await ask(`files/${enc(path)}`, { method: 'PUT', body: blob });
    },
    writeJSON: (path, value) => backend.writeBlob(path, new Blob([JSON.stringify(value)], { type: 'application/json' })),
    remove: (path) => ask(`files/${enc(path)}`, { method: 'DELETE' }).then(() => {}),
    list: (dir) => answer(`list/${enc(dir)}`),
  };
  return backend;
}

/**
 * Projects made before they were kept in a folder (version 1 kept them in
 * the browser's own storage) are copied over once. Nothing is deleted.
 * Resolves how many projects came along.
 */
export async function bringBrowserProjects(from, to, { flag = localStorage } = {}) {
  const KEY = 'video-studio:moved-to-pc';
  if (flag.getItem(KEY)) return 0;
  const projects = (await from.list('projects')).filter((f) => !f.isDir && f.name.endsWith('.json'));
  let n = 0;
  if (projects.length) {
    for (const dir of ['media', 'covers', 'fonts', 'projects', 'luts']) {
      const have = new Map((await to.list(dir)).map((f) => [f.name, f.size]));
      for (const f of await from.list(dir)) {
        // What is in the folder already is newer. An empty file is a write that never finished.
        if (f.isDir || !f.size || have.has(f.name)) continue;
        const blob = await from.readBlob(`${dir}/${f.name}`);
        if (!blob) continue;
        await to.writeBlob(`${dir}/${f.name}`, blob);
        if (dir === 'projects') n++;
      }
    }
    // The list is made again from the project files (Library._rebuildIndex).
    if (n) await to.remove('index.json');
  }
  flag.setItem(KEY, String(Date.now()));
  return n;
}

/* Folders ---------------------------------------------------------------------- */

export const chooseFolder = () => answer('folder', { method: 'POST' });
export const openProjectsFolder = () => ask('reveal', { method: 'POST', json: { what: 'folder' } });
export const showExport = (name) => ask('reveal', { method: 'POST', json: { what: 'export', name } });
export const addWatch = () => answer('watch', { method: 'POST' });
export const removeWatch = (path) => ask('watch', { method: 'DELETE', json: { path } });
export const setGrim = (on) => ask('grim', { method: 'POST', json: { on } });

export const setNvidia = (on) => ask('nvidia', { method: 'POST', json: { on } });
export const updateState = (now = false) => answer(now ? 'update?now=1' : 'update');
export const startUpdate = () => ask('update', { method: 'POST' });
export const restartApp = () => ask('update/restart', { method: 'POST' });

/** Save an exported file into the exports folder: { name, path }. */
export const saveExport = (name, blob) => answer(`exports/${encodeURIComponent(name)}`, { method: 'PUT', body: blob });

/* New files and links ------------------------------------------------------------ */

const MIME = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', ts: 'video/mp2t', mts: 'video/mp2t', m2ts: 'video/mp2t',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif',
};

async function fileFrom(path, name, source, signal) {
  const blob = await (await ask(path, { signal })).blob();
  const file = new File([blob], name, { type: MIME[/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()] || '' });
  origins.set(file, source);
  return file;
}

export const inbox = () => answer('inbox');
export const inboxFile = (item, signal) => fileFrom(`inbox/${item.id}`, item.name, `inbox:${item.id}`, signal);
export const inboxDone = (ids) => ask('inbox/done', { method: 'POST', json: { ids } });

/** Follow a job of the app until it is done. A failed or stopped one is cleared. */
async function follow({ id }, { signal, onProgress } = {}) {
  const clear = () => ask(`links/${id}`, { method: 'DELETE' }).catch(() => {});
  try {
    for (;;) {
      signal?.throwIfAborted();
      const job = await answer(`links/${id}`, { signal });
      if (job.state === 'error') throw new Error(job.error);
      if (job.state === 'done') return { job, clear };
      onProgress?.(job);
      await new Promise((r) => setTimeout(r, 400));
    }
  } catch (err) {
    clear();
    throw err;
  }
}

/** Copy part of a media file into the exports folder: { media, name, from, to, mix } (seconds) => { name, early }. */
export async function cutClip(what, opts) {
  const { job, clear } = await follow(await answer('cut', { method: 'POST', json: what }), opts);
  clear();
  return job;
}

/** Give a finished video a look, or make one of each ('all'): { name, size, text }. name is a file or a folder of the exports. */
export async function finishVideo(blob, { name, look, codec, mbps, seconds }, opts = {}) {
  try {
    const q = new URLSearchParams({ name, look, codec, mbps, seconds });
    const { job, clear } = await follow(await answer(`finish?${q}`, { method: 'PUT', body: blob, signal: opts.signal }), opts);
    clear();
    return job;
  } catch (err) {
    throw err?.name === 'AbortError' ? err : Object.assign(err, { shown: true });
  }
}

/**
 * Download the video behind a link and return it as a File. onProgress gets
 * { state: 'tools' | 'reading' | 'downloading', progress, text }.
 */
export async function downloadLink(url, { quality = '1080', signal, onProgress } = {}) {
  const { job, clear } = await follow(await answer('links', { method: 'POST', json: { url, quality } }), { signal, onProgress });
  try {
    return { file: await fileFrom(`links/${job.id}/file`, job.name, `link:${job.id}`, signal), clear };
  } catch (err) {
    clear();
    throw err;
  }
}
