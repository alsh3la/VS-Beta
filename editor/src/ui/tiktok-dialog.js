/** File › TikTok version: a vertical copy of the open timeline; the original stays as it is. */
import { h } from '../lib/dom.js';
import { TIKTOK_LAYOUTS, makeVertical } from '../model/tiktok.js';
import { renameTimeline, listTimelines } from '../model/timelines.js';
import { mainTrack } from '../model/timeline.js';
import { openDialog, toast } from './dialog.js';
import { segmented } from './controls.js';
import { prefs, setPref } from './prefs.js';
import { hudFor } from './kills-dialog.js';

export async function openTikTok(ctx) {
  const { store } = ctx;
  if (!mainTrack(store.project)?.clips.length) {
    toast('Add a video to the timeline first.', { kind: 'info' });
    return;
  }
  let layout = TIKTOK_LAYOUTS.some((l) => l.id === prefs().tiktokLayout) ? prefs().tiktokLayout : 'hud';
  const hint = h('p.asset-hint', { role: 'status' });
  const say = () => (hint.textContent = TIKTOK_LAYOUTS.find((l) => l.id === layout).hint);
  say();
  const seg = segmented({ label: 'Layout', options: TIKTOK_LAYOUTS.map((l) => ({ value: l.id, label: l.label })), value: layout, onChange: (v) => {
    layout = v;
    say();
  } });
  const ok = h('button.btn.primary', { type: 'button' }, 'Create');
  const no = h('button.btn', { type: 'button' }, 'Cancel');
  const d = openDialog({
    title: 'TikTok version',
    body: h('div.prefs', h('p.dialog-text', 'Makes a vertical copy of this timeline (1080 x 1920). The one you have stays as it is.'), seg.el, hint),
    actions: [no, ok],
    className: 'small',
  });
  no.addEventListener('click', () => d.close(null));
  ok.addEventListener('click', () => d.close(true));
  if (!(await d.result)) return;
  setPref('tiktokLayout', layout);
  const from = listTimelines(store.project).find((t) => t.id === store.project.timelineId)?.name;
  const id = ctx.timelines.duplicate();
  if (!id) return;
  store.update('TikTok version', (p) => {
    renameTimeline(p, id, `${from || 'Timeline'} TikTok`);
    makeVertical(p, layout, hudFor());
  });
  toast('The vertical copy is open. The first one is under File, Timelines.', { kind: 'success', duration: 12_000, action: { label: 'Export', onClick: () => ctx.openExport({ preset: store.project.settings.fps > 30 ? 'tiktok60' : 'tiktok30' }) } });
}
