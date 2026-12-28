/** Where the projects are on this PC, with buttons to open the folder or move to another one. */
import { h } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { confirmDialog, toast } from '../ui/dialog.js';
import * as bridge from './bridge.js';

/** save(): store everything open first; resolves false to stop. */
export async function changeFolder({ save, api = bridge, reload = () => location.reload() } = {}) {
  const ok = await confirmDialog({
    title: 'Keep projects in another folder?',
    message: 'Your projects and media are copied to the folder you choose, and saved there from now on. The old folder stays as it is, so you can delete it yourself later.',
    confirm: 'Choose a folder',
  });
  if (!ok) return;
  if (save && (await save()) === false) {
    toast("Your latest changes aren't saved yet. Try again in a moment.", { kind: 'error' });
    return;
  }
  const note = toast('Copying your projects. Big media takes a while...', { duration: 60 * 60_000 });
  try {
    const { canceled } = await api.chooseFolder();
    if (!canceled) reload();
  } catch (err) {
    toast(err?.message || "The folder couldn't be changed.", { kind: 'error' });
  } finally {
    note?.remove();
  }
}

function buttons(options) {
  return [
    h('button.btn.small', { type: 'button', onclick: () => bridge.openProjectsFolder().catch((err) => toast(err.message, { kind: 'error' })) }, icon('folderOpen', 14), 'Open'),
    h('button.btn.small', { type: 'button', onclick: () => changeFolder(options) }, 'Change...'),
  ];
}

/** Home's sidebar. */
export const folderButtons = () => h('div.pc-folder', { title: bridge.pc?.folder || '' }, buttons());

/** Preferences. */
export function folderRow(options) {
  return h('div.pref-row', h('span.pref-label', 'Projects folder', h('span.pref-hint.pc-path', bridge.pc?.folder || '')), h('span.pref-ctl', buttons(options)));
}
