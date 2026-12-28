/**
 * Background exports (Windows app): the export runs in a small window of its
 * own, from a copy of the project, so the editor stays quick and the project
 * can be changed or closed meanwhile. The file goes to the exports folder.
 */
import '../styles/tokens.css';
import '../styles/pc.css';
import { h } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { uid } from '../lib/ids.js';
import { US, clock } from '../lib/time.js';
import { toast } from '../ui/dialog.js';
import { saveExport, showExport } from './bridge.js';
import { EXPORT_LOCK } from './update.js';

const CHANNEL = 'video-studio-exports';
const START_WAIT = 10_000;
const jobPath = (id) => `exports/${id}.json`;
export const exportHash = (hash) => /^#export=([\w-]{1,40})$/.exec(hash)?.[1] || null;

export async function startBackgroundExport(ctx, { project, settings, kinds }, { open = (url) => window.open(url, '_blank', 'popup,noopener,width=480,height=300'), wait = START_WAIT } = {}) {
  const { library } = ctx;
  const id = uid('x');
  // The other window reads the media from the folder, so all of it has to be there.
  if (library.unsavedMedia && !(await library.flushUploads())) throw new Error("Some media isn't saved yet. Try again in a moment.");
  await library.backend.writeJSON(jobPath(id), { project, settings, kinds });
  const channel = new BroadcastChannel(CHANNEL);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("The export window didn't open. Use Export instead.")), wait);
      channel.onmessage = ({ data }) => {
        if (data?.id !== id) return;
        clearTimeout(timer);
        resolve();
      };
      open(`${location.pathname}${location.search}#export=${id}`);
    });
  } catch (err) {
    await library.backend.remove(jobPath(id)).catch(() => {});
    throw err;
  } finally {
    channel.close();
  }
  return id;
}

/** Other windows say when an export finished. */
export function watchExports() {
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = ({ data }) => {
    if (data?.state === 'done') {
      channel.postMessage({ id: data.id, state: 'told' });
      toast(data.names.length === 1 ? `${data.names[0]} is ready.` : `${data.names.length} exported files are ready.`, {
        kind: 'success',
        duration: 15_000,
        action: { label: 'Show in folder', onClick: () => showExport(data.names[0]).catch((err) => toast(err.message, { kind: 'error' })) },
      });
    } else if (data?.state === 'error') toast(`${data.name}: ${data.message}`, { kind: 'error', duration: 15_000 });
  };
  return () => channel.close();
}

/** The lock tells other windows an export is running (an update waits for it). */
export function runExportWindow(root, library, id, opts) {
  const run = () => exportWindow(root, library, id, opts);
  return navigator.locks?.request ? navigator.locks.request(EXPORT_LOCK, { mode: 'shared' }, run) : run();
}

async function exportWindow(root, library, id, { close = () => window.close() } = {}) {
  const channel = new BroadcastChannel(CHANNEL);
  const title = h('h1', 'Exporting');
  const bar = h('span');
  const track = h('div.progress', { role: 'progressbar', 'aria-label': 'Export progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar);
  const line = h('p', { role: 'status' }, 'Starting...');
  const buttons = h('div.export-window-buttons');
  root.replaceChildren(h('main#main.export-window', title, track, line, buttons));
  root.removeAttribute('aria-busy');
  const button = (label, onclick, kind = '') => h(`button.btn${kind}`, { type: 'button', onclick }, label);
  const ac = new AbortController();
  buttons.replaceChildren(button('Cancel', () => ac.abort()));
  let running = true;
  window.addEventListener('beforeunload', (e) => {
    if (!running) return;
    e.preventDefault();
    e.returnValue = '';
  });

  let name = 'Export';
  try {
    const job = await library.backend.readJSON(jobPath(id));
    // Read once: a reload doesn't start a second one, and nothing is left behind.
    await library.backend.remove(jobPath(id));
    channel.postMessage({ id, state: 'started' });
    if (!job) throw new Error('This export is over. Start it again from the project.');
    const { project, settings, kinds } = job;
    name = settings.name || project.name;
    title.textContent = name;
    const { exportKind } = await import('../ui/export-dialog.js');
    const names = [];
    for (let j = 0; j < kinds.length; j++) {
      const r = await exportKind(kinds[j], project, library, settings, {
        signal: ac.signal,
        onProgress: (p) => {
          p.preview?.close?.();
          const pct = Math.min(100, Math.floor(((j + p.fraction) / kinds.length) * 100));
          bar.style.width = `${pct}%`;
          track.setAttribute('aria-valuenow', String(pct));
          document.title = `${pct}% ${name}`;
          line.textContent = p.note ? `${pct}%, ${p.note.toLowerCase()}` : p.phase === 'finalizing' ? 'Finishing...' : [`${pct}%`, p.done && Number.isFinite(p.remaining) ? `${clock(p.remaining * US)} left` : null, p.fps ? `${Math.round(p.fps)} fps` : null, p.attempt > 1 ? `making it smaller, try ${p.attempt}` : null].filter(Boolean).join(', ');
        },
      });
      ac.signal.throwIfAborted();
      line.textContent = 'Saving...';
      names.push(r.saved?.name || (await saveExport(r.fileName, r.blob)).name);
      r.release?.();
    }
    running = false;
    bar.style.width = '100%';
    document.title = `Ready: ${name}`;
    line.textContent = 'Your export is ready.';
    buttons.replaceChildren(button('Close', close), h('button.btn.primary', { type: 'button', onclick: () => showExport(names[0]).catch(() => {}) }, icon('folderOpen', 16), 'Show in folder'));
    // Another window tells the person, so this one can go; alone, it stays.
    channel.onmessage = ({ data }) => {
      if (data?.id === id && data.state === 'told') close();
    };
    channel.postMessage({ id, state: 'done', names });
    return names;
  } catch (err) {
    running = false;
    if (ac.signal.aborted) {
      close();
      line.textContent = 'Export canceled.';
      buttons.replaceChildren(button('Close', close));
      return null;
    }
    console.error(err);
    const { describeError } = await import('../engine/exporter.js').catch(() => ({ describeError: (e) => e?.message }));
    const message = describeError(err);
    line.textContent = message;
    document.title = `Not exported: ${name}`;
    buttons.replaceChildren(button('Close', close));
    channel.postMessage({ id, state: 'error', name, message });
    return null;
  }
}
