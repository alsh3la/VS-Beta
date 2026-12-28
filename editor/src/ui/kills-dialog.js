/**
 * Find my kills: reads the kill feed of a Call of Duty recording and lists
 * the player's kills, close ones together, to mark them or keep only them.
 */
import { h, announce } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { US, FRAME_SLACK, clock } from '../lib/time.js';
import { uid } from '../lib/ids.js';
import { abortable } from '../lib/abort.js';
import * as T from '../model/timeline.js';
import { sourceSpan, localAtSource, sourceOffset } from '../model/speed-curve.js';
import { findKills, groupKills, nameFrom, DEFAULT_NAME, FRAME_H } from '../media/kill-feed.js';
import { frameDialogSignal, openFrameDialog } from './frame-dialog.js';
import { removeRanges } from './panels/transcript.js';
import { toast } from './dialog.js';
import { joinSpans, playHighlights } from './play-highlights.js';
import { prefs, setPref } from './prefs.js';
import '../styles/pc.css';

const COLOR = '#f5b83d';
const LABEL = /^\d+ kills?$/;
const label = (n) => `${n} kill${n === 1 ? '' : 's'}`;

function videoClip(store) {
  const ok = (c) => c.type === 'video' && !c.freeze && store.project.assets[c.assetId];
  const sel = store.selected?.clip;
  if (sel) return ok(sel) ? sel : null;
  return (T.mainTrack(store.project)?.clips || []).filter(ok).sort((a, b) => b.duration - a.duration)[0] || null;
}

/**
 * What was found lately, so a recording is read only once, also after it was split:
 * [{ asset, name, from, to (µs in the recording), kills (seconds), off (plays taken out) }].
 */
const KEPT = 20;
const assetKey = (asset) => `${asset.id}|${asset.size || 0}`;
const nameKey = (name = prefs().killName || DEFAULT_NAME) => [name.x, name.y, name.w, name.data.slice(0, 60)].join('|');
const within = (sec, a, b) => sec * US >= a && sec * US < b;

/** The kills in from..to of a recording when that part was read before, else null. */
export function recall(asset, from, to) {
  const f = (prefs().killsFound || []).find((x) => x.asset === assetKey(asset) && x.name === nameKey() && x.from <= from && x.to >= to);
  return f ? { kills: f.kills.filter((k) => within(k, from, to)), off: f.off || [] } : null;
}

export function remember(asset, from, to, kills, off) {
  const all = prefs().killsFound || [];
  const mine = (x) => x.asset === assetKey(asset) && x.name === nameKey();
  // A part of something known already: only what was taken out can have changed.
  const whole = all.find((x) => mine(x) && x.from <= from && x.to >= to);
  const next = whole ? { ...whole, off: [...(whole.off || []).filter((k) => !within(k, from, to)), ...off] } : { asset: assetKey(asset), name: nameKey(), from, to, kills, off };
  setPref('killsFound', [next, ...all.filter((x) => x !== whole && !(mine(x) && x.from >= from && x.to <= to))].slice(0, KEPT));
}

const KILL_OPTS = { before: 6, after: 3, gap: 8 };
const onTimeline = (clip, sec) => Math.round(clip.start + localAtSource(clip, sec * US - clip.in));
/** The part to show around a play, inside its clip. */
const partOf = (clip, p, opts) => ({
  start: Math.max(clip.start, onTimeline(clip, p.start) - opts.before * US),
  end: Math.min(T.clipEnd(clip), onTimeline(clip, p.end) + opts.after * US),
  kills: p.kills,
});

/** What a vertical version needs to know about the kill feed (model/tiktok.js). */
export const hudFor = () => ({
  name: prefs().killName || DEFAULT_NAME,
  kills: (asset, clip) => {
    if (!recall(asset, clip.in, clip.in + sourceSpan(clip))) return null;
    // A kill just before the clip is still in the feed when it begins.
    const from = Math.max(0, clip.in - 6 * US);
    const known = recall(asset, from, clip.in + sourceSpan(clip)) || recall(asset, clip.in, clip.in + sourceSpan(clip));
    return known.kills;
  },
});

/** The highlights of every clip on the main track whose recording was read before. */
export function knownHighlights(store) {
  const opts = { ...KILL_OPTS, ...(prefs().killOpts || {}) };
  return (T.mainTrack(store.project)?.clips || []).flatMap((clip) => {
    const asset = clip.type === 'video' && !clip.freeze && store.project.assets[clip.assetId];
    const known = asset && recall(asset, clip.in, clip.in + sourceSpan(clip));
    return known ? groupKills(known.kills, opts.gap).filter((p) => !known.off.includes(p.start)).map((p) => partOf(clip, p, opts)) : [];
  });
}

/** Plays the highlights known already; the dialog finds them first when there are none. */
export function playOrFind(ctx) {
  const spans = knownHighlights(ctx.store);
  if (spans.length) playHighlights(ctx, spans);
  else openKillsDialog(ctx, { play: true });
}

/** play: starts playing them as soon as they are found. */
export function openKillsDialog(ctx, { find = findKills, play = false } = {}) {
  const { store } = ctx;
  const lifetime = frameDialogSignal(ctx);
  if (lifetime.aborted) return null;
  const clip = videoClip(store);
  if (!clip) {
    toast('Select the recording on the timeline first.', { kind: 'info' });
    return null;
  }
  const asset = store.project.assets[clip.assetId];
  const opts = { ...KILL_OPTS, ...(prefs().killOpts || {}) };
  const number = (key, min, max) => {
    const el = h('input.input.pref-num', { type: 'number', min, max, step: 1, value: String(opts[key]), id: `kills-${key}` });
    el.addEventListener('change', () => {
      const v = Math.round(Number(el.value));
      opts[key] = Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));
      el.value = String(opts[key]);
      setPref('killOpts', { ...opts });
      if (key === 'gap') choose();
    });
    return el;
  };
  const row = (text, key, el) => h('div.pref-row', h('label.pref-label', { for: `kills-${key}` }, text), h('span.pref-ctl', el, h('span.pref-unit', 's')));
  const status = h('p.asset-hint', { role: 'status' }, 'Looking...');
  const bar = h('span');
  const track = h('div.progress', { role: 'progressbar', 'aria-label': 'Looking for kills', 'aria-valuemin': '0', 'aria-valuemax': '100' }, bar);
  const list = h('ul.kill-list', { 'aria-label': 'Kills' });
  const watch = h('button.btn.primary', { type: 'button', disabled: true }, icon('play', 16), 'Play only these');
  const split = h('button.btn', { type: 'button', disabled: true }, icon('split', 16), 'Split');
  const mark = h('button.btn', { type: 'button', disabled: true }, icon('flag', 16), 'Markers');
  const keep = h('button.btn', { type: 'button', disabled: true }, icon('scissors', 16), 'Keep only');
  const rename = h('button.btn.small', { type: 'button' }, 'My name looks different...');
  const ac = new AbortController();
  const d = openFrameDialog({
    title: 'Find my kills',
    body: h('div.prefs', h('p.dialog-text', `Looks for your name in the kill feed of ${asset.name}.`),
      row('Kills this close count as one play', 'gap', number('gap', 0, 60)), row('Keep before', 'before', number('before', 0, 60)), row('Keep after', 'after', number('after', 1, 60)),
      status, track, list, h('div.pc-watch', rename)),
    actions: [mark, split, keep, watch],
    className: 'prefs-dialog',
    onClose: () => ac.abort(),
  }, lifetime);
  rename.addEventListener('click', () => {
    d.close();
    openNameDialog(ctx, clip);
  });

  const from = clip.in;
  const to = clip.in + sourceSpan(clip);
  const stamp = () => JSON.stringify([store.project.id, store.project.timelineId, (store.nest || []).map((f) => f.id), clip.assetId, clip.in, clip.speed, clip.speedCurve, clip.duration]);
  const made = stamp();
  const current = () => {
    const f = T.findClip(store.project, clip.id);
    return f && f.clip === clip && stamp() === made;
  };
  const at = (sec) => onTimeline(clip, sec);
  let kills = null;
  let plays = [];
  const off = new Set(); // plays taken out, by the time of their first kill
  const chosen = () => plays.filter((p) => !off.has(p.start));

  function choose() {
    if (!kills) return;
    plays = groupKills(kills, opts.gap);
    paint();
  }
  function paint() {
    const n = chosen().length;
    watch.disabled = split.disabled = mark.disabled = keep.disabled = !n;
    status.textContent = plays.length ? `${label(kills.length)} in ${plays.length} play${plays.length === 1 ? '' : 's'}. Untick what you don't want.`
      : 'No kills found. If your name or HUD changed, press "My name looks different".';
    list.replaceChildren(...plays.map((p) => {
      const box = h('input', { type: 'checkbox', checked: !off.has(p.start), 'aria-label': `Keep ${label(p.kills)} at ${clock(at(p.start))}` });
      box.addEventListener('change', () => {
        if (box.checked) off.delete(p.start);
        else off.add(p.start);
        remember(asset, from, to, kills, [...off]);
        watch.disabled = split.disabled = mark.disabled = keep.disabled = !chosen().length;
      });
      return h('li', box, h('button.btn.small', { type: 'button', onclick: () => store.seek(Math.max(clip.start, at(p.start) - 2 * US)) }, clock(at(p.start))), h('span', label(p.kills)));
    }));
  }

  (async () => {
    try {
      const name = prefs().killName || DEFAULT_NAME;
      const known = recall(asset, from, to);
      kills = known?.kills;
      for (const k of known?.off || []) off.add(k);
      const blob = kills ? null : await abortable(() => ctx.library.mediaBlob(asset), ac.signal);
      kills ||= await find(blob, from / US, to / US, name, {
        signal: ac.signal,
        onProgress: (f) => {
          const pct = Math.round(Math.min(1, f) * 100);
          bar.style.width = `${pct}%`;
          track.setAttribute('aria-valuenow', String(pct));
          status.textContent = `Looking... ${pct}%`;
        },
      });
      remember(asset, from, to, kills, [...off].filter((k) => within(k, from, to)));
      track.remove();
      choose();
      if (play && plays.length) watch.click();
    } catch (err) {
      if (ac.signal.aborted) return;
      console.error(err);
      track.remove();
      status.textContent = err?.message || 'This video could not be read.';
    }
  })();

  const changed = () => {
    watch.disabled = split.disabled = mark.disabled = keep.disabled = true;
    status.textContent = 'The clip changed. Open this window again to look at it as it is now.';
  };
  /** The kept part around each chosen play, on the timeline. */
  const around = () => chosen().map((p) => partOf(clip, p, opts));
  watch.addEventListener('click', () => {
    if (!current()) return void changed();
    const spans = around();
    d.close();
    playHighlights(ctx, spans);
  });
  split.addEventListener('click', () => {
    if (!current()) return void changed();
    const spans = joinSpans(around());
    let pieces = [];
    const done = store.update('Split highlights', (p) => {
      pieces = splitOut(p, clip.id, spans);
      return pieces.length > 0 ? undefined : false;
    });
    if (done === false || !pieces.length) {
      status.textContent = 'Nothing was split. Unlock the track and try again.';
      return;
    }
    d.close();
    store.select(pieces);
    toast(`${pieces.length} highlight${pieces.length === 1 ? '' : 's'} split and selected. Nothing was removed.`, { kind: 'success' });
  });
  mark.addEventListener('click', () => {
    if (!current()) return void changed();
    const list2 = chosen();
    store.update('Mark kills', (p) => {
      p.markers = p.markers.filter((m) => !(LABEL.test(m.label) && m.time >= clip.start && m.time < T.clipEnd(clip)));
      for (const x of list2) p.markers.push({ id: uid('m'), time: at(x.start), color: COLOR, label: label(x.kills) });
      p.markers.sort((a, b) => a.time - b.time);
    }, { structural: false });
    toast(`${list2.length} marker${list2.length === 1 ? '' : 's'} added. Shift+Down goes to the next one.`, { kind: 'success' });
    d.close();
  });
  keep.addEventListener('click', () => {
    if (!current()) return void changed();
    const list2 = chosen();
    // Every kill of a play counts, so the time between them stays however far apart they are.
    const end = T.clipEnd(clip);
    const spans = around().map((s) => [s.start, s.end]);
    const cuts = keepSpans(spans, clip.start, end);
    if (cuts.length && removeRanges(store, cuts, 'Keep kills') === false) {
      status.textContent = 'Nothing was cut. Unlock the track and try again.';
      return;
    }
    announce(`Kept ${list2.length} plays`);
    toast(`Kept ${list2.length} play${list2.length === 1 ? '' : 's'}. Undo brings the rest back.`, { kind: 'success' });
    d.close();
  });
  return d;
}

/** Splits a clip at both ends of every span. Returns the ids of the pieces that are the spans. */
export function splitOut(project, id, spans) {
  const track = T.findClip(project, id)?.track;
  if (!track || track.locked) return [];
  const pieceAt = (t) => track.clips.find((c) => c.start <= t && t < T.clipEnd(c));
  for (const s of spans) for (const t of [s.start, s.end]) {
    const piece = pieceAt(t);
    if (piece) T.splitClip(project, piece.id, t);
  }
  return spans.map((s) => pieceAt((s.start + s.end) / 2)?.id).filter(Boolean);
}

/** What to cut from start..end so only the spans are left. */
export function keepSpans(spans, start, end) {
  const out = [];
  let at = start;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a > at) out.push({ start: at, end: Math.min(a, end) });
    at = Math.max(at, b);
  }
  if (at < end) out.push({ start: at, end });
  return out;
}

/** Draw a box around the name in the kill feed, on the picture at the playhead. */
export async function openNameDialog(ctx, clip) {
  const { store } = ctx;
  const lifetime = frameDialogSignal(ctx);
  const asset = store.project.assets[clip.assetId];
  const inside = store.time >= clip.start && store.time < T.clipEnd(clip);
  const sec = (clip.in + sourceOffset(clip, inside ? store.time - clip.start : 0)) / US;
  const canvas = h('canvas.kill-name', { 'aria-label': 'Drag a box around your name' });
  const status = h('p.asset-hint', { role: 'status' }, 'Loading the picture...');
  const save = h('button.btn.primary', { type: 'button', disabled: true }, 'Save');
  const reset = h('button.btn', { type: 'button' }, 'Use "Grim" again');
  const cancel = h('button.btn', { type: 'button' }, 'Cancel');
  const d = openFrameDialog({
    title: 'Show me your name',
    body: h('div', h('p.dialog-text', 'Drag a tight box around your gold name at the left of a kill. If you don\'t see one, close this, move the playhead just after a kill, and try again.'), h('div.kill-name-scroll', canvas), status),
    actions: [reset, h('span.spacer'), cancel, save],
    className: 'kill-name-dialog',
    closeOnBackdrop: false,
  }, lifetime);
  cancel.addEventListener('click', () => d.close());
  reset.addEventListener('click', () => {
    setPref('killName', null);
    d.close();
    openKillsDialog(ctx);
  });
  // The left half of the picture, where the feed is, at the size names are matched in.
  let picture = null;
  let k = 1;
  const g = canvas.getContext('2d');
  try {
    const { Input, BlobSource, ALL_FORMATS, VideoSampleSink } = await abortable(() => import('mediabunny'), lifetime);
    const input = new Input({ source: new BlobSource(await abortable(() => ctx.library.mediaBlob(asset), lifetime)), formats: ALL_FORMATS });
    try {
      const sample = await new VideoSampleSink(await input.getPrimaryVideoTrack()).getSample(sec + FRAME_SLACK);
      if (!sample) throw new Error('This picture could not be read.');
      k = sample.displayHeight / FRAME_H;
      picture = new OffscreenCanvas(Math.round(sample.displayWidth / k / 2), FRAME_H);
      sample.draw(picture.getContext('2d', { willReadFrequently: true }), 0, 0, sample.displayWidth / 2, sample.displayHeight, 0, 0, picture.width, FRAME_H);
      sample.close();
    } finally {
      input.dispose();
    }
  } catch (err) {
    if (!lifetime.aborted) status.textContent = err?.message || 'This picture could not be read.';
    return d;
  }
  canvas.width = picture.width;
  canvas.height = picture.height;
  status.textContent = 'Drag a box around your name.';
  let box = null;
  let start = null;
  const paint = () => {
    g.drawImage(picture, 0, 0);
    if (!box) return;
    g.strokeStyle = COLOR;
    g.lineWidth = 2;
    g.strokeRect(box.x - 1, box.y - 1, box.w + 2, box.h + 2);
  };
  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) * canvas.width) / r.width, ((e.clientY - r.top) * canvas.height) / r.height];
  };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    start = point(e);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!start) return;
    const [x, y] = point(e);
    box = { x: Math.max(0, Math.round(Math.min(x, start[0]))), y: Math.max(0, Math.round(Math.min(y, start[1]))), w: Math.round(Math.abs(x - start[0])), h: Math.round(Math.abs(y - start[1])) };
    save.disabled = box.w < 12 || box.h < 10 || box.w > 500 || box.h > 80;
    paint();
  });
  canvas.addEventListener('pointerup', () => (start = null));
  save.addEventListener('click', () => {
    const { data } = picture.getContext('2d').getImageData(box.x, box.y, box.w, box.h);
    const name = nameFrom(data, box.w, box.h, box.x, box.y);
    if (!name) {
      status.textContent = 'There is no gold name in that box. Draw it tightly around your name.';
      return;
    }
    setPref('killName', name);
    d.close();
    openKillsDialog(ctx);
  });
  paint();
  // Start where the feed usually is.
  canvas.parentElement.scrollTop = canvas.getBoundingClientRect().height * 0.4;
  return d;
}
