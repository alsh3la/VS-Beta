/** Updates of the Windows app: found on GitHub, installed from Home. */
import { h } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { toast } from '../ui/dialog.js';
import * as bridge from './bridge.js';

const EVERY = 6 * 3600 * 1000;
export const EXPORT_LOCK = 'video-studio:exporting';
let state = null;
const slots = new Set();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const paintAll = () => {
  for (const el of slots) el.isConnected || !el.dataset.shown ? paint(el) : slots.delete(el);
};

async function look() {
  try {
    const before = state?.next;
    state = await bridge.updateState();
    if (state.next && state.next !== before) toast(`Video Studio ${state.next} is out. Update from Home.`, { kind: 'info', duration: 12_000 });
  } catch {
    /* offline, or the app is closing */
  }
  paintAll();
}

export function watchUpdates() {
  look();
  setInterval(look, EVERY);
}

async function install() {
  try {
    await bridge.startUpdate();
    do {
      state = await bridge.updateState();
      paintAll();
      if (state.state === 'downloading') await wait(500);
    } while (state.state === 'downloading');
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
    toast('The new version is installed. Close Video Studio and open it again.', { kind: 'info', duration: 60_000 });
  } catch (err) {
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

/** Home's update button; hidden while there is nothing new. */
export function updateSlot() {
  const el = h('div.pc-update', { hidden: true });
  slots.add(el);
  paint(el);
  delete el.dataset.shown;
  return el;
}
