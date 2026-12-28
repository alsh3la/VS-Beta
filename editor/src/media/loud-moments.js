/**
 * Loud moments: where a long recording suddenly gets louder than it was
 * around that time (shouting, laughing, an explosion). Works on short
 * levels, so hours of sound never sit in memory.
 */
import { abortable } from '../lib/abort.js';

export const HOP = 0.1; // seconds per level
const QUIET = -80; // dB given to silence

/** Levels (dB, one per HOP) of a source's sound from..to seconds. source: see audio-mix mediabunnyOpener. */
export async function readLevels(source, from, to, { signal, onProgress } = {}) {
  const n = Math.max(0, Math.ceil((to - from) / HOP - 1e-9));
  const sum = new Float64Array(n);
  const count = new Float64Array(n);
  const chunks = source.read(from)[Symbol.asyncIterator]();
  let told = 0;
  try {
    for (;;) {
      const next = await abortable(() => chunks.next(), signal);
      if (next.done) break;
      const { channels, sampleRate, timestamp } = next.value;
      const length = channels[0]?.length || 0;
      for (let i = 0; i < length; i++) {
        const k = Math.floor((timestamp + i / sampleRate - from) / HOP);
        if (k < 0) continue;
        if (k >= n) break;
        for (const ch of channels) sum[k] += ch[i] * ch[i];
        count[k] += channels.length;
      }
      const end = timestamp + length / sampleRate;
      if (end - told > 5) {
        told = end;
        onProgress?.(Math.min(1, (end - from) / Math.max(HOP, to - from)));
        await new Promise((r) => setTimeout(r, 0)); // let Cancel and the bar through
      }
      if (end >= to) break;
    }
  } finally {
    const closed = chunks.return?.();
    if (signal?.aborted) Promise.resolve(closed).catch(() => {});
    else await closed;
  }
  signal?.throwIfAborted();
  return Float32Array.from(sum, (s, i) => (count[i] && s > 0 ? Math.max(QUIET, 10 * Math.log10(s / count[i])) : QUIET));
}

const median = (values) => {
  const a = Float32Array.from(values).sort();
  return a.length ? a[a.length >> 1] : QUIET;
};

/**
 * The loudest moments, at most count, in time order: [{ time, rise }] with
 * time in seconds from the start of the levels and rise in dB over what was
 * normal in the minutes around it.
 */
export function loudMoments(levels, { hop = HOP, count = 10, gap = 10, minRise = 6 } = {}) {
  const n = levels.length;
  if (!n) return [];
  // Half a second at a time, so one click or a key press is not a moment.
  const half = Math.max(1, Math.round(0.25 / hop));
  const power = Float64Array.from(levels, (v) => 10 ** (v / 10));
  const smooth = new Float32Array(n);
  let run = 0;
  for (let i = -half; i < n; i++) {
    if (i + half < n) run += power[i + half];
    if (i - half - 1 >= 0) run -= power[i - half - 1];
    if (i >= 0) smooth[i] = 10 * Math.log10(Math.max(1e-8, run / (Math.min(n - 1, i + half) - Math.max(0, i - half) + 1)));
  }
  // What is normal there: the middle level of the minute before and after, silence left out.
  const step = Math.max(1, Math.round(5 / hop));
  const reach = Math.round(60 / hop);
  const base = [];
  for (let i = 0; i < n + step; i += step) {
    const around = [];
    for (let k = Math.max(0, i - reach); k < Math.min(n, i + reach); k += 3) if (smooth[k] > -60) around.push(smooth[k]);
    base.push(median(around));
  }
  const usual = median(smooth.filter((v) => v > -60));
  const rise = (i) => {
    const x = i / step;
    const a = Math.floor(x);
    const here = base[a] + (base[Math.min(base.length - 1, a + 1)] - base[a]) * (x - a);
    // Mostly against its surroundings, partly against the whole recording: a whisper in a quiet part is no highlight.
    return Math.min(smooth[i] - here, 0.7 * (smooth[i] - here) + 0.3 * (smooth[i] - usual));
  };
  const peaks = [];
  for (let i = 0; i < n; i++) {
    if (smooth[i] < (smooth[i - 1] ?? -Infinity) || smooth[i] <= (smooth[i + 1] ?? -Infinity)) continue;
    const r = rise(i);
    if (r >= minRise) peaks.push({ time: i * hop, rise: r });
  }
  peaks.sort((a, b) => b.rise - a.rise);
  const out = [];
  for (const p of peaks) {
    if (out.length >= count) break;
    if (out.every((o) => Math.abs(o.time - p.time) >= gap)) out.push(p);
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Everything in [start, end) farther than before/after from every time, as ranges to cut (same unit as given). */
export function rangesToCut(times, start, end, before, after) {
  const cut = [];
  let at = start;
  for (const t of [...times].sort((a, b) => a - b)) {
    const from = Math.max(start, t - before);
    if (from > at) cut.push({ start: at, end: from });
    at = Math.max(at, Math.min(end, t + after));
  }
  if (at < end) cut.push({ start: at, end });
  return cut;
}
