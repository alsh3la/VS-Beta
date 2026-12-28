/**
 * New files on this PC: recordings that appear in watched folders and files
 * Grim received from the iPhone. While a project is open they go into its
 * media by themselves (one folder per place); files that arrived earlier
 * wait in the New files window.
 */
import { h, announce } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { Emitter } from '../lib/emitter.js';
import { formatBytes, binsOf, createBin } from '../model/bins.js';
import { openDialog, toast } from '../ui/dialog.js';
import { prefs, setPref } from '../ui/prefs.js';
import * as bridge from './bridge.js';
import '../styles/pc.css';

const EVERY = 3000;
const autoOn = () => prefs().pcAutoAdd !== false;
const baseName = (path) => String(path || '').split(/[\\/]/).filter(Boolean).at(-1) || 'Recordings';
export const placeName = (item) => (item.source === 'grim' ? 'From iPhone' : item.source === 'nvidia' ? 'NVIDIA clips' : baseName(item.folder));

export class NewFiles extends Emitter {
  constructor(ctx, { api = bridge, every = EVERY } = {}) {
    super();
    this.ctx = ctx;
    this.api = api;
    this.items = [];
    this.opened = null; // the app's clock when this project was opened
    this.tried = new Set(); // files that couldn't be added by themselves: left for the person
    this.adding = new Set();
    this.stopped = new AbortController();
    this.every = every;
    this._tick();
  }

  async _tick() {
    if (this.stopped.signal.aborted) return;
    try {
      await this.check();
    } catch {
      /* the app is closing, or busy: ask again */
    }
    if (!this.stopped.signal.aborted) this.timer = setTimeout(() => this._tick(), this.every);
  }

  async check() {
    const { now, items } = await this.api.inbox();
    if (this.stopped.signal.aborted) return;
    this.opened ??= now;
    this._set(items);
    if (!autoOn()) return;
    const fresh = items.filter((x) => x.found >= this.opened && !this.tried.has(x.id) && !this.adding.has(x.id));
    if (fresh.length) await this.add(fresh, { byItself: true });
  }

  _set(items) {
    const key = (list) => list.map((x) => x.id).join();
    if (key(items) === key(this.items)) return;
    this.items = items;
    this.emit('change');
  }

  /** Add files to the project's media, each into the folder of the place it came from. */
  async add(list, { byItself = false } = {}) {
    const { store, actions } = this.ctx;
    const signal = this.stopped.signal;
    const added = [];
    for (const item of list) {
      if (this.adding.has(item.id)) continue;
      this.adding.add(item.id);
      this.emit('change');
      try {
        const file = await this.api.inboxFile(item, signal);
        if (signal.aborted) return added;
        const [asset] = await actions.importFiles([file], { folder: folderFor(store, placeName(item)), signal });
        if (!asset) {
          this.tried.add(item.id);
          continue;
        }
        added.push(asset);
        // The app reads the file while storing it, so it is let go only after that.
        await this.ctx.library.uploads.get(asset.hash)?.catch(() => {});
        await this.api.inboxDone([item.id]).catch(() => {});
        this._set(this.items.filter((x) => x.id !== item.id));
      } catch (err) {
        if (signal.aborted) return added;
        this.tried.add(item.id);
        toast(`${item.name}: ${err?.message || "couldn't be added."}`, { kind: 'error' });
      } finally {
        this.adding.delete(item.id);
        this.emit('change');
      }
    }
    if (added.length) {
      const what = added.length === 1 ? added[0].name : `${added.length} files`;
      const where = new Set(list.map(placeName));
      toast(`${what} added to media${where.size === 1 ? ` in ${[...where][0]}` : ''}.`, {
        kind: 'success',
        ...(byItself ? { action: { label: 'Add to timeline', onClick: () => actions.addAssets(added, { start: store.duration }) } } : {}),
      });
    }
    return added;
  }

  async dismiss(list) {
    await this.api.inboxDone(list.map((x) => x.id));
    const ids = new Set(list.map((x) => x.id));
    this._set(this.items.filter((x) => !ids.has(x.id)));
  }

  dispose() {
    this.stopped.abort();
    clearTimeout(this.timer);
  }
}

/** The media folder with this name at the top level, made when it isn't there. */
function folderFor(store, name) {
  const have = () => binsOf(store.project).find((b) => !b.parent && b.name === name);
  if (!have()) store.update('New folder', (p) => void createBin(p, name, null), { structural: false });
  return have()?.id || null;
}

function when(ms) {
  const d = new Date(ms);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], today ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function openNewFiles(ctx) {
  const files = ctx.newFiles;
  const { api } = files;
  const list = h('ul.pc-files', { 'aria-label': 'New files' });
  const places = h('ul.pc-places', { 'aria-label': 'Watched folders' });
  const addAll = h('button.btn.primary', { type: 'button', onclick: () => files.add([...files.items]) }, 'Add all');
  const clear = h('button.btn', { type: 'button', onclick: () => attempt(() => files.dismiss([...files.items])) }, 'Clear list');
  const attempt = async (fn) => {
    try {
      await fn();
    } catch (err) {
      toast(err?.message || "That didn't work.", { kind: 'error' });
    }
  };

  const paint = () => {
    const { items } = files;
    addAll.disabled = clear.disabled = !items.length;
    list.replaceChildren(...(items.length ? items.map((it) => {
      const busy = files.adding.has(it.id);
      const btn = h('button.btn.small', { type: 'button', disabled: busy, 'aria-label': `Add ${it.name}`, onclick: () => files.add([it]) }, busy ? 'Adding...' : 'Add');
      const hide = h('button.icon-btn.small', { type: 'button', disabled: busy, 'aria-label': `Take ${it.name} off the list`, 'data-tip': 'Take off the list', onclick: () => attempt(() => files.dismiss([it])) }, icon('close', 14));
      return h('li', h('span.pc-file-text', h('span.pc-file-name', it.name), h('span.pref-hint', `${placeName(it)}, ${when(it.made)}, ${formatBytes(it.size)}`)), btn, hide);
    }) : [h('li.pc-none', 'No new files are waiting.')]));
  };

  const paintPlaces = async () => {
    const state = await api.refreshPC().catch(() => null);
    if (!state) return;
    const row = (name, detail, control) => h('li', h('span.pc-file-text', h('span.pc-file-name', name), h('span.pref-hint', detail)), control);
    const phone = switchButton('Files from the iPhone', state.grim.on, (on) => attempt(() => api.setGrim(on)));
    places.replaceChildren(...[
      row('From iPhone', state.grim.folder ? `Files you send from Grim on the iPhone (${state.grim.folder})` : 'Install Grim on this PC to send files from the iPhone.', phone),
      state.nvidia?.folder ? row('NVIDIA clips', `Replays and recordings you save with the overlay (${state.nvidia.folder})`, switchButton('NVIDIA clips', state.nvidia.on, (on) => attempt(() => api.setNvidia(on)))) : null,
      ...state.watch.map((path) => row(baseName(path), path, h('button.btn.small', { type: 'button', 'aria-label': `Stop watching ${baseName(path)}`, onclick: () => attempt(async () => {
        await api.removeWatch(path);
        await paintPlaces();
      }) }, 'Stop'))),
    ].filter(Boolean));
  };

  const watch = h('button.btn.small', { type: 'button' }, icon('folderPlus', 14), 'Watch a folder...');
  watch.addEventListener('click', () => attempt(async () => {
    watch.disabled = true;
    try {
      const { path } = await api.addWatch();
      if (path) announce(`Watching ${baseName(path)}`);
      await paintPlaces();
    } finally {
      watch.disabled = false;
    }
  }));
  const auto = switchButton('Add new files by themselves', autoOn(), (on) => setPref('pcAutoAdd', on));

  const body = h('div.prefs.pc-new',
    list,
    h('section.pref-section', h('h3', 'Where they come from'), places, h('div.pc-watch', watch, h('span.pref-hint', 'For example, the folder OBS records to. Games in their own folders are found too.'))),
    h('section.pref-section', h('div.pref-row', h('span.pref-label', 'Add new files by themselves', h('span.pref-hint', 'Files that arrive while a project is open go straight into its media.')), h('span.pref-ctl', auto))),
  );
  const off = files.on('change', paint);
  const d = openDialog({ title: 'New files', body, actions: [clear, h('span.spacer'), addAll], className: 'prefs-dialog', onClose: () => off?.() });
  paint();
  paintPlaces();
  return d;
}

export function switchButton(label, on, change) {
  const sw = h('button.switch', { type: 'button', role: 'switch', 'aria-checked': String(Boolean(on)), 'aria-label': label });
  sw.addEventListener('click', () => {
    const next = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', String(next));
    change(next);
  });
  return sw;
}
