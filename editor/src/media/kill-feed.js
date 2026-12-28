/**
 * Kills in Call of Duty recordings, read from the kill feed: the player's own
 * name is gold there, and at the left end of a line it is the killer (killed,
 * it stands to the right of the weapon). Lines stay about five seconds and
 * move up one step for each new one.
 *
 * Positions are in a frame 1440 high; other sizes are scaled to it.
 */
import { abortable } from '../lib/abort.js';
import { FRAME_SLACK } from '../lib/time.js';

export const FRAME_H = 1440;
/** How far above and below the known line the feed is searched. */
const REACH = 170;
const SLACK_X = 3;
/** Match needed to call it the name (1 is identical). Real lines score 0.8 and up, the rest under 0.6. */
const MATCH = 0.7;
/** Lines are this many name heights apart. */
const LINE = 32 / 26;
const STAY = 5; // seconds a line is surely there
const GONE = 7; // and surely not any more
const STEP = 0.25;

/** The name as gold strength per pixel; x is its left edge, y the middle of a feed line. */
export const DEFAULT_NAME = { label: 'Grim', w: 66, h: 26, x: 54, y: 886, data: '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' };

export function unpackName(name) {
  const bytes = Uint8Array.from(atob(name.data), (c) => c.charCodeAt(0));
  return bytes.length === name.w * name.h ? { ...name, px: Float32Array.from(bytes) } : null;
}

/** Gold strength of RGBA pixels, 0 for every other color (white, the teams' blue and red, wood and lamps mostly). */
export function gold(rgba, out = new Float32Array(rgba.length / 4)) {
  for (let i = 0, k = 0; i < out.length; i++, k += 4) {
    const r = rgba[k];
    const g = rgba[k + 1];
    const v = Math.min(r, g * 1.35) - rgba[k + 2] - 3 * Math.max(0, r - g - 90) - 3 * Math.max(0, g - r);
    out[i] = v > 0 ? Math.min(200, v) : 0;
  }
  return out;
}

/** A name from the pixels the person drew a box around. Null when there is no gold text in it. */
export function nameFrom(rgba, w, h, x, y) {
  const px = gold(rgba);
  const max = px.reduce((a, b) => Math.max(a, b), 0);
  let lit = 0;
  for (const v of px) if (v > 80) lit++; // red and blue names leave only traces under this
  if (lit < w * h * 0.03 || lit > w * h * 0.7) return null;
  let s = '';
  for (const v of px) s += String.fromCharCode(Math.round((v / max) * 255));
  return { label: 'Your name', w, h, x, y: y + h / 2, data: btoa(s) };
}

/** The part of the frame to look at for a name. */
export function feedArea(name) {
  const top = Math.max(0, Math.round(name.y - REACH));
  return { x: Math.max(0, name.x - SLACK_X), y: top, w: name.w + 2 * SLACK_X, h: Math.min(FRAME_H, Math.round(name.y + REACH)) - top };
}

/** Lines (their middle, in frame pixels, top to bottom) where the name is the killer. px: gold strength of the area. */
export function findLines(px, area, name) {
  const { w, h } = name;
  const n = w * h;
  let mean = 0;
  for (const v of name.px) mean += v / n;
  let norm = 0;
  const t = name.px.map((v) => v - mean);
  for (const v of t) norm += v * v;
  const scores = [];
  for (let y = 0; y + h <= area.h; y++) {
    let best = 0;
    for (let x = 0; x + w <= area.w; x++) {
      let sum = 0;
      let sq = 0;
      let dot = 0;
      for (let j = 0; j < h; j++) {
        const row = (y + j) * area.w + x;
        for (let i = 0; i < w; i++) {
          const v = px[row + i];
          sum += v;
          sq += v * v;
          dot += v * t[j * w + i];
        }
      }
      // A nearly even patch (a wall, a lamp's glow) matches anything by chance: it needs some contrast.
      const spread = Math.max(sq - (sum * sum) / n, n * 64);
      best = Math.max(best, dot / Math.sqrt(spread * norm));
    }
    scores.push(best);
  }
  const lines = [];
  for (;;) {
    let at = -1;
    for (let i = 0; i < scores.length; i++) if (scores[i] >= MATCH && (at < 0 || scores[i] > scores[at])) at = i;
    if (at < 0) break;
    lines.push(area.y + at + h / 2);
    for (let i = Math.max(0, at - Math.round(h * 0.6)); i < Math.min(scores.length, at + h * 0.6); i++) scores[i] = 0;
  }
  return lines.sort((a, b) => a - b);
}

/**
 * Turns the lines seen over time into kills. A new line comes in at the bottom
 * and moves all others up, so the lines are told apart by that. One seen only
 * once (caught while it slides, or by chance) is not counted.
 */
export class KillCounter {
  constructor(name) {
    this.line = name.h * LINE;
    this.open = []; // { y, since, seen, sure }
    this.last = -Infinity;
  }

  /** The times counted so far. */
  kills = [];

  see(time, lines) {
    // The ones seen a moment ago are matched first, then the youngest: older ones have most likely left.
    this.open = this.open.filter((o) => time - o.since < GONE && (o.sure || o.seen === this.last))
      .sort((a, b) => b.sure - a.sure || (b.seen === this.last) - (a.seen === this.last) || b.since - a.since);
    const near = (from, to, step) => Math.abs(from - step * this.line - to) < this.line * 0.35;
    let best = null;
    for (let up = 0; up <= 4; up++) {
      const free = new Set(this.open);
      const fresh = [];
      const kept = [];
      for (const y of lines) {
        const o = [...free].find((x) => (x.seen === this.last ? near(x.y, y, up) : [0, 1, 2, 3, 4].some((k) => near(x.y, y, k))));
        if (o) {
          free.delete(o);
          kept.push([o, y]);
        } else fresh.push(y);
      }
      const lost = [...free].filter((o) => o.sure && o.seen === this.last && time - o.since < STAY - 0.5).length;
      const lowest = Math.max(-Infinity, ...kept.map(([, y]) => y));
      // Not possible: new lines above older ones, or more of them than the others moved up.
      const wrong = fresh.filter((y) => y < lowest).length + (kept.length ? Math.max(0, fresh.length - up) : 0);
      const cost = fresh.length * 2 + wrong * 3 + lost * 2 + up * 0.1;
      if (!best || cost < best.cost) best = { cost, fresh, kept };
    }
    for (const [o, y] of best.kept) {
      o.y = y;
      o.seen = time;
      if (!o.sure) {
        o.sure = true;
        this.kills.push(o.since);
      }
    }
    for (const y of best.fresh) this.open.push({ y, since: time, seen: time, sure: false });
    this.last = time;
  }
}

/** Kills no more than gap seconds apart, together: [{ start, end, kills }]. */
export function groupKills(times, gap) {
  const out = [];
  for (const t of [...times].sort((a, b) => a - b)) {
    const g = out.at(-1);
    if (g && t - g.end <= gap) {
      g.end = t;
      g.kills++;
    } else out.push({ start: t, end: t, kills: 1 });
  }
  return out;
}

/**
 * Times (seconds) of the player's kills in from..to of a video. Full pictures
 * (key frames) are looked at first: they decode by themselves, and a line
 * lasts from one to the next. Only the stretches before a picture with the
 * name are then decoded in full, for the count and the exact time.
 */
export async function findKills(blob, from, to, name, { signal, onProgress } = {}) {
  const known = unpackName(name);
  if (!known) throw new Error('The saved name is damaged. Draw the box around it again.');
  const { Input, BlobSource, ALL_FORMATS, EncodedPacketSink, VideoSampleSink } = await abortable(() => import('mediabunny'), signal);
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const area = feedArea(known);
  const canvas = new OffscreenCanvas(area.w, area.h);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const px = new Float32Array(area.w * area.h);
  let samples = null;
  const look = async (sink, times, each) => {
    samples = sink.samplesAtTimestamps(times)[Symbol.asyncIterator]();
    for (let i = 0; ; i++) {
      const { value, done } = await abortable(() => samples.next(), signal);
      if (done) break;
      if (!value) continue;
      try {
        const k = value.displayHeight / FRAME_H;
        value.draw(g, area.x * k, area.y * k, area.w * k, area.h * k, 0, 0, area.w, area.h);
      } finally {
        value.close();
      }
      each(times[i], findLines(gold(g.getImageData(0, 0, area.w, area.h).data, px), area, known), i);
    }
    samples = null;
  };
  try {
    const track = await abortable(() => input.getPrimaryVideoTrack(), signal);
    if (!track || !(await abortable(() => track.canDecode(), signal))) throw new Error('This video can not be decoded here.');
    const packets = new EncodedPacketSink(track);
    const keys = [];
    for (let p = (await packets.getKeyPacket(from)) || (await packets.getFirstPacket()); p && p.timestamp < to; p = await packets.getNextKeyPacket(p)) {
      signal?.throwIfAborted();
      keys.push(p.timestamp);
    }
    // Pictures too far apart could miss a line that came and went: then every quarter second is looked at.
    const apart = keys.map((t, i) => (keys[i + 1] ?? to) - t);
    const dense = !keys.length || Math.max(...apart) > STAY - 0.5;
    const sink = new VideoSampleSink(track);
    let spans = [[from, to]];
    if (!dense) {
      const has = [];
      await look(sink, keys.map((t) => t + FRAME_SLACK), (t, lines, i) => {
        has[i] = lines.length > 0;
        onProgress?.((i / keys.length) * 0.3);
      });
      spans = [];
      for (let i = 0; i < keys.length; i++) {
        // The end has no picture after it, so it is looked at as well.
        if (!has[i] && !has[i + 1] && i + 1 < keys.length) continue;
        const a = Math.max(from, keys[i]);
        const b = Math.min(to, keys[i + 1] ?? to);
        if (spans.length && a - spans.at(-1)[1] < 1e-3) spans.at(-1)[1] = b;
        else spans.push([a, b]);
      }
    }
    const total = spans.reduce((n, [a, b]) => n + b - a, 0);
    const base = dense ? 0 : 0.3;
    const kills = [];
    let before = 0;
    for (const [a, b] of spans) {
      const times = [];
      for (let t = a; t < b; t += STEP) times.push(t + FRAME_SLACK);
      const counter = new KillCounter(known);
      await look(sink, times, (t, lines, i) => {
        counter.see(t, lines);
        if (i % 4 === 0) onProgress?.(base + (1 - base) * ((before + t - a) / total));
      });
      before += b - a;
      kills.push(...counter.kills);
    }
    signal?.throwIfAborted();
    return kills;
  } finally {
    input.dispose();
    const closed = samples?.return?.();
    if (signal?.aborted) Promise.resolve(closed).catch(() => {});
    else await closed;
  }
}
