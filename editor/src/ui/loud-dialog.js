/**
 * Find loud moments: listens through a long clip, lists where it suddenly
 * gets loud, and marks those places or keeps only them.
 */
import { h, announce } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { US, clock } from '../lib/time.js';
import { uid } from '../lib/ids.js';
import { abortable } from '../lib/abort.js';
import * as T from '../model/timeline.js';
import { sourceSpan, localAtSource } from '../model/speed-curve.js';
import { mediabunnyOpener } from '../engine/audio-mix.js';
import { readLevels, loudMoments, rangesToCut } from '../media/loud-moments.js';
import { frameDialogSignal, openFrameDialog } from './frame-dialog.js';
import { removeRanges } from './panels/transcript.js';
import { toast } from './dialog.js';
import { prefs, setPref } from './prefs.js';
import '../styles/pc.css';

const COLOR = '#f05d5e';

/** The clip to listen to: the selected one, or the longest one with sound on the base track. */
export function clipToHear(store) {
  const hears = (c) => (c.type === 'video' || c.type === 'audio') && !c.freeze && store.project.assets[c.assetId]?.hasAudio !== false;
  const sel = store.selected?.clip;
  if (sel) return hears(sel) ? sel : null;
  return (T.mainTrack(store.project)?.clips || []).filter(hears).sort((a, b) => b.duration - a.duration)[0] || null;
}

export function openLoudDialog(ctx, { open } = {}) {
  const { store } = ctx;
  const lifetime = frameDialogSignal(ctx);
  if (lifetime.aborted) return null;
  const clip = clipToHear(store);
  if (!clip) {
    toast('Select a video or audio clip with sound first.', { kind: 'info' });
    return null;
  }
  const asset = store.project.assets[clip.assetId];
  const opts = { count: 10, before: 8, after: 4, ...(prefs().loudOpts || {}) };
  const number = (key, min, max) => {
    const el = h('input.input.pref-num', { type: 'number', min, max, step: 1, value: String(opts[key]), id: `loud-${key}` });
    el.addEventListener('change', () => {
      opts[key] = Math.min(max, Math.max(min, Math.round(Number(el.value)) || min));
      el.value = String(opts[key]);
      setPref('loudOpts', { ...opts });
      choose();
    });
    return el;
  };
  const row = (label, key, el, unit) => h('div.pref-row', h('label.pref-label', { for: `loud-${key}` }, label), h('span.pref-ctl', el, unit ? h('span.pref-unit', unit) : null));
  const status = h('p.asset-hint', { role: 'status' }, 'Listening...');
  const bar = h('span');
  const track = h('div.progress', { role: 'progressbar', 'aria-label': 'Listening', 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar);
  const list = h('ul.loud-list', { 'aria-label': 'Loud moments' });
  const mark = h('button.btn.primary', { type: 'button', disabled: true }, icon('flag', 16), 'Add markers');
  const keep = h('button.btn', { type: 'button', disabled: true }, icon('scissors', 16), 'Keep only these');
  const close = h('button.btn', { type: 'button' }, 'Close');
  const ac = new AbortController();
  const d = openFrameDialog({
    title: 'Find loud moments',
    body: h('div.prefs', h('p.dialog-text', `Looks for shouting, laughing and other sudden sounds in ${asset?.name || 'the clip'}.`),
      row('Moments, at most', 'count', number('count', 1, 100)), row('Keep before each', 'before', number('before', 0, 60), 's'), row('Keep after each', 'after', number('after', 1, 60), 's'),
      status, track, list),
    actions: [close, h('span.spacer'), keep, mark],
    className: 'prefs-dialog',
    onClose: () => ac.abort(),
  }, lifetime);
  close.addEventListener('click', () => d.close());

  let levels = null;
  let moments = [];
  const from = clip.in;
  const to = clip.in + sourceSpan(clip);
  const stamp = () => JSON.stringify([store.project.id, store.project.timelineId, (store.nest || []).map((f) => f.id), clip.assetId, clip.in, clip.speed, clip.speedCurve, clip.duration]);
  const made = stamp();
  /** The clip as it is now, when what was heard still fits it. */
  const current = () => {
    const f = T.findClip(store.project, clip.id);
    return f && f.clip === clip && stamp() === made ? f : null;
  };
  /** Timeline time of a moment. */
  const at = (m) => Math.round(clip.start + localAtSource(clip, m.time * US));

  function choose() {
    if (!levels) return;
    moments = loudMoments(levels, { count: opts.count, gap: Math.max(5, opts.before + opts.after) })
      .filter((m) => at(m) >= clip.start && at(m) < T.clipEnd(clip));
    mark.disabled = keep.disabled = !moments.length;
    status.textContent = moments.length ? `${moments.length} moment${moments.length === 1 ? '' : 's'}. Press a time to see it.` : 'Nothing stands out: the sound stays at about the same level.';
    list.replaceChildren(...moments.map((m) => h('li', h('button.btn.small', {
      type: 'button',
      'aria-label': `Go to ${clock(at(m))}, ${Math.round(m.rise)} dB louder than usual`,
      onclick: () => store.seek(Math.max(clip.start, at(m) - 2 * US)),
    }, clock(at(m))))));
  }

  (async () => {
    let source = null;
    try {
      source = await abortable(() => (open || mediabunnyOpener(ctx.library, { signal: ac.signal }))(asset), ac.signal);
      if (!source) throw new Error("This clip's sound can't be read.");
      levels = await readLevels(source, from / US, to / US, {
        signal: ac.signal,
        onProgress: (f) => {
          const pct = Math.round(f * 100);
          bar.style.width = `${pct}%`;
          track.setAttribute('aria-valuenow', String(pct));
          status.textContent = `Listening... ${pct}%`;
        },
      });
      track.remove();
      choose();
    } catch (err) {
      if (ac.signal.aborted) return;
      console.error(err);
      track.remove();
      status.textContent = err?.message || 'Could not analyze the sound.';
    } finally {
      source?.close?.();
    }
  })();

  const changed = () => {
    mark.disabled = keep.disabled = true;
    status.textContent = 'The clip changed. Open this window again to listen to it as it is now.';
  };
  mark.addEventListener('click', () => {
    if (!current()) return changed();
    const times = moments.map(at);
    const n = moments.length;
    store.update('Mark loud moments', (p) => {
      // Run again (with another number): the earlier marks of this tool in this clip are replaced.
      p.markers = p.markers.filter((m) => !(/^Loud \d+$/.test(m.label) && m.time >= clip.start && m.time < T.clipEnd(clip)));
      times.forEach((time, i) => p.markers.push({ id: uid('m'), time, color: COLOR, label: `Loud ${i + 1}` }));
      p.markers.sort((a, b) => a.time - b.time);
    }, { structural: false });
    toast(`${n} marker${n === 1 ? '' : 's'} added. Shift+Down goes to the next one.`, { kind: 'success' });
    d.close();
    return undefined;
  });
  keep.addEventListener('click', () => {
    if (!current()) return changed();
    const cuts = rangesToCut(moments.map(at), clip.start, T.clipEnd(clip), opts.before * US, opts.after * US);
    const n = moments.length;
    if (cuts.length && removeRanges(store, cuts, 'Keep loud moments') === false) {
      status.textContent = 'Nothing was cut. Unlock the track and try again.';
      return undefined;
    }
    announce(`Kept ${n} moments`);
    toast(`Kept ${n} moment${n === 1 ? '' : 's'}. Undo brings the rest back.`, { kind: 'success' });
    d.close();
    return undefined;
  });
  return d;
}
