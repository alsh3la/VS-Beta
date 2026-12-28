/** Color › Game looks: presets shown on the person's own picture, for all videos or the selected clips. */
import { h, announce } from '../lib/dom.js';
import { clipEnd, sourceTimeAt } from '../model/timeline.js';
import { GAME_PRESETS, presetSetup, putPreset } from '../model/game-presets.js';
import { analysisSize, rgbaFrames } from '../media/frame-sampler.js';
import { gradePreview, setPicture } from './panels/previews.js';
import { tile, tileGrid, emptyState } from './panels/common.js';
import { segmented, sliderField } from './controls.js';
import { prefs, setPref } from './prefs.js';
import { toast } from './dialog.js';

export function gameLooks(ctx) {
  const { store } = ctx;
  const saved = prefs().gameLooks || {};
  let strength = Number.isFinite(saved.strength) ? saved.strength : 100;
  let scope = 'all';
  let last = null; // the look put on last, for the strength slider
  let shown = '';
  let run = 0;
  const grid = h('div');
  const el = h('div.game-looks');

  /** The video under the playhead, else the first one. */
  const subject = () => {
    const all = store.project.tracks.flatMap((t) => t.clips.filter((c) => c.type === 'video' && store.project.assets[c.assetId]));
    return all.find((c) => c.start <= store.time && store.time < clipEnd(c)) || all[0] || null;
  };
  const ids = () => (scope === 'all' ? null : new Set(store.selectedIds));

  const put = (preset, final = true) => {
    let n = 0;
    store.update(preset ? `Look: ${preset.name}` : 'Remove look', (p) => {
      n = putPreset(p, preset, strength, ids());
      return n > 0 ? undefined : false;
    }, { structural: false, coalesce: 'game-look' });
    if (!n) toast(scope === 'all' ? 'Add a video to the timeline first.' : 'Select a video on the timeline first.', { kind: 'info' });
    else last = preset;
    if (n && final) announce(preset ? `${preset.name} on ${n} clip${n === 1 ? '' : 's'}` : 'Look removed');
  };

  function paint() {
    const make = (preset) => {
      const label = preset?.name || 'No look';
      return tile({
        label,
        preview: gradePreview(preset ? { ...presetSetup(preset, strength), own: true } : { own: true }),
        onAdd: () => put(preset),
        addLabel: preset ? `Use the look ${label}` : 'Remove the look',
      });
    };
    const top = grid.scrollTop;
    grid.replaceChildren(tileGrid([make(null), ...GAME_PRESETS.map(make)], { label: 'Game looks' }));
    grid.scrollTop = top;
  }

  const seg = segmented({
    label: 'Put the look on',
    options: [{ value: 'all', label: 'All videos' }, { value: 'selected', label: 'Selected clip' }],
    value: scope,
    onChange: (v) => (scope = v),
  });
  const slider = sliderField({
    label: 'Strength', min: 10, max: 100, value: strength, unit: '%',
    onInput: (v, final) => {
      strength = v;
      if (last) put(last, final);
      if (final) {
        setPref('gameLooks', { strength });
        paint();
      }
    },
  });

  /** Shows the tiles on the current picture; the sample scene until it is read. */
  async function refresh() {
    const clip = subject();
    if (!clip) {
      el.replaceChildren(emptyState('palette', 'Add a video first', 'Then each look is shown on your own picture.'));
      shown = '';
      return;
    }
    el.replaceChildren(seg.el, slider.el, grid);
    const at = Math.max(clip.start, Math.min(clipEnd(clip) - 1, store.time));
    const time = clip.freeze ? sourceTimeAt(clip, clip.start) : sourceTimeAt(clip, at);
    const sig = `${clip.assetId}:${Math.round(time / 1e5)}`;
    if (sig === shown) return;
    shown = sig;
    const id = ++run;
    if (!grid.childElementCount) paint();
    try {
      const asset = store.project.assets[clip.assetId];
      const blob = await ctx.library.mediaBlob(asset);
      for await (const f of rgbaFrames(blob, [time], analysisSize(asset, 384))) {
        if (id !== run) return;
        const c = new OffscreenCanvas(f.width, f.height);
        c.getContext('2d').putImageData(new ImageData(f.data, f.width, f.height), 0, 0);
        setPicture(c);
        paint();
      }
    } catch (err) {
      console.warn('looks: no picture', err);
    }
  }
  return { el, refresh };
}
