/** Exports that must fit under a file size (Discord's limit, for example). */
import { exportProject, outputSize, RESOLUTIONS, videoBitrate } from './exporter.js';
import { US } from '../lib/time.js';

const MB = 1_000_000;
const EFFICIENCY = { avc: 1, hevc: 0.6, vp9: 0.65, av1: 0.5 };
/** Below this many H.264 bits per pixel a smaller picture looks better than a blocky big one. */
const ENOUGH = 0.045;
const MIN_VIDEO = 100_000;
const TRIES = 4;

/**
 * Settings for a file of at most s.sizeMB: the bitrate that fills it, and a
 * smaller resolution or frame rate than chosen when the picture needs it.
 */
export function fitSettings(s, durationUs, { projW = 1920, projH = 1080, sound = true } = {}) {
  const seconds = Math.max(0.1, durationUs / US);
  const total = (s.sizeMB * MB * 8 * 0.96) / seconds; // container and rate control need a little room
  const withSound = s.includeAudio && sound;
  // Rates every AAC encoder takes.
  const audioBps = !withSound ? 0 : total > 2_000_000 ? 192_000 : total > 900_000 ? 128_000 : 96_000;
  const video = Math.max(MIN_VIDEO, total - audioBps);
  const sizes = RESOLUTIONS.map((r) => r.value).filter((r) => r <= s.resolution).sort((a, b) => b - a);
  const rates = s.fps > 30 ? [s.fps, 30] : [s.fps];
  const all = sizes.flatMap((resolution) => rates.map((fps) => ({ resolution, fps })));
  const fine = ({ resolution, fps }) => {
    const { width, height } = outputSize(projW, projH, resolution);
    return video / (width * height * 30 * (fps / 30) ** 0.7) >= ENOUGH * (EFFICIENCY[s.codec] ?? 1);
  };
  const pick = all.find(fine) || all.at(-1) || { resolution: s.resolution, fps: s.fps };
  const { width, height } = outputSize(projW, projH, pick.resolution);
  // A short clip doesn't need all of it: past high quality more bits show nothing.
  const most = videoBitrate({ width, height, fps: pick.fps, codec: s.codec, level: 'high' });
  return { ...s, ...pick, bitrate: 'custom', customMbps: Math.min(video, most) / 1e6, ...(audioBps ? { audioBps } : {}) };
}

/** Settings as exportProject takes them. */
export function resolveSettings(s, durationUs, about) {
  return s.bitrate === 'size' ? fitSettings(s, durationUs, about) : s;
}

/**
 * Export a video; with the 'size' quality, again at a lower bitrate while it
 * comes out over the limit (encoders only aim at a bitrate).
 */
export function exportFitted(project, library, s, opts = {}, { run = exportProject, ...about } = {}) {
  if (s.bitrate !== 'size' || (opts.kind || 'video') !== 'video') return run(project, library, s, opts);
  return fitted(project, library, s, opts, run, about);
}

async function fitted(project, library, s, opts, run, { duration, sound = true }) {
  const limit = s.sizeMB * MB;
  let now = fitSettings(s, duration, { projW: project.settings.width, projH: project.settings.height, sound });
  let elapsed = 0;
  for (let i = 1; ; i++) {
    const r = await run(project, library, now, { ...opts, onProgress: (p) => opts.onProgress?.({ ...p, attempt: i }) });
    elapsed += r.elapsed;
    if (r.blob.size <= limit) return { ...r, elapsed };
    const audio = now.audioBps ? (now.audioBps * duration) / US / 8 : 0;
    const next = now.customMbps * Math.min(0.95, ((limit * 0.97 - audio) / Math.max(1, r.blob.size - audio)));
    const at = r.blob.size;
    r.release?.();
    if (i >= TRIES || !(next * 1e6 >= MIN_VIDEO / 2)) {
      throw Object.assign(new Error(`This part is too long for ${s.sizeMB} MB (it came out at ${(at / MB).toFixed(1)} MB). Choose a bigger size, or export a shorter part.`), { shown: true });
    }
    now = { ...now, customMbps: next };
  }
}
