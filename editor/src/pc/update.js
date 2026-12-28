/** Updates of the Windows app: found on GitHub, installed from Home. */
import { h } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { toast } from '../ui/dialog.js';
import * as bridge from './bridge.js';

const EVERY = 30 * 60_000;
const AGAIN = 5 * 60_000; // coming back to the window looks again, not more often than this
export const EXPORT_LOCK = 'video-studio:exporting';
let state = null;
const slots = new Set();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const paintAll = () => {
  for (const el of slots) el.isConnected || !el.dataset.shown ? paint(el) : slots.delete(el);
};

let looked = 0;
let hooks = {};

async function look() {
  looked = Date.now();
  try {
    const before = state?.next;
    state = await bridge.updateState();
    if (state.next && state.next !== before) toast(`Video Studio ${state.next} is out.`, { kind: 'info', duration: 15_000, action: { label: 'Update', onClick: install } });
  } catch {
    /* offline, or the app is closing */
  }
  paintAll();
}

/** beforeRestart saves the open project (false: stay); stay is called when the restart didn't happen. */
export function watchUpdates(opts = {}) {
  hooks = opts;
  look();
  setInterval(look, EVERY);
  addEventListener('focus', () => {
    if (Date.now() - looked > AGAIN) look();
  });
}

/** Looks now and says what it found. */
export async function checkNow() {
  try {
    state = await bridge.updateState(true);
  } catch (err) {
    toast(err.message, { kind: 'error' });
    return;
  }
  paintAll();
  if (state.state === 'ready') toast(`Video Studio ${state.next} is ready.`, { kind: 'success', duration: 15_000, action: { label: 'Restart', onClick: restart } });
  else if (state.next) toast(`Video Studio ${state.next} is out. You have ${state.version}.`, { kind: 'info', duration: 15_000, action: { label: 'Update', onClick: install } });
  else if (state.offline) toast("Couldn't reach GitHub to look for updates. Try again later.", { kind: 'error' });
  else toast(`You have the newest version (${state.version}).`, { kind: 'success' });
}

export function versionButton() {
  return h('button.btn.small.pc-version', { type: 'button', 'data-tip': 'Check for updates', onclick: checkNow }, `Version ${bridge.pc?.version || ''}`);
}

async function install() {
  if (state?.state === 'ready') return void restart();
  try {
    await bridge.startUpdate();
    do {
      state = await bridge.updateState();
      paintAll();
      if (state.state === 'downloading') await wait(500);
    } while (state.state === 'downloading');
    if (state.state === 'ready') toast(`Video Studio ${state.next} is ready.`, { kind: 'success', duration: 30_000, action: { label: 'Restart', onClick: restart } });
    if (state.state === 'error') toast(state.error, { kind: 'error', duration: 15_000 });
  } catch (err) {
    toast(err.message, { kind: 'error' });
  }
}

async function restart() {
  const locks = await navigator.locks?.query?.().catch(() => null);
  if (locks?.held?.some((l) => l.name === EXPORT_LOCK)) {
    toast('A background export is still running. Restart when it is done.', { kind: 'info' });
    return;
  }
  if (hooks.beforeRestart && !(await hooks.beforeRestart())) return;
  try {
    await bridge.restartApp();
    // The new version answers at the same address a moment later.
    await wait(800);
    for (let i = 0; i < 60; i++) {
      if (await bridge.updateState().then((s) => s.version !== state.version, () => false)) {
        location.reload();
        return;
      }
      await wait(500);
    }
    hooks.stay?.();
    toast('The new version is installed. Close Video Studio and open it again.', { kind: 'info', duration: 60_000 });
  } catch (err) {
    hooks.stay?.();
    toast(err.message, { kind: 'error', duration: 12_000 });
  }
}

function paint(el) {
  el.dataset.shown = '1';
  el.hidden = !state?.next;
  if (el.hidden) return;
  const button = (label, onclick, off = false) => h('button.btn.small.primary.block', { type: 'button', disabled: off, onclick }, icon('refresh', 14), label);
  el.replaceChildren(state.state === 'ready' ? button(`Restart to finish ${state.next}`, restart)
    : state.state === 'downloading' ? button(`Downloading... ${Math.round(state.progress * 100)}%`, null, true)
      : button(`Update to ${state.next}`, install));
}

/** The update button (Home and the editor's top bar); hidden while there is nothing new. */
export function updateSlot() {
  const el = h('div.pc-update', { hidden: true });
  slots.add(el);
  paint(el);
  delete el.dataset.shown;
  return el;
}
