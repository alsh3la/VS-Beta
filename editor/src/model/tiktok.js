/** A vertical version of a timeline for TikTok, and what to export it with. */
import { EXTRA_DEFAULTS } from './clip-extras.js';
import { addTrack, mainTrack } from './timeline.js';
import { uid } from '../lib/ids.js';
import { US } from '../lib/time.js';

export const TIKTOK_SIZE = { ratio: '9:16', width: 1080, height: 1920 };

export const TIKTOK_LAYOUTS = [
  { id: 'hud', label: 'With kill feed', hint: 'Fills the screen, with the minimap on top and the kill feed under it. After Find my kills, the feed shows only when you get one.' },
  { id: 'fill', label: 'Fill the screen', hint: 'The middle of the picture, as big as it gets. The sides are cut off, with the minimap and the kill feed.' },
  { id: 'square', label: 'Square', hint: 'The middle as a square over a blurred background. Bigger than the whole picture, and less is cut off.' },
  { id: 'whole', label: 'Whole picture', hint: 'Everything is seen, small, over a blurred background.' },
];

/**
 * TikTok makes its own copy of every upload at a low bitrate, so more than enough goes in, and 30 fps
 * leaves every picture about twice the bits.
 */
export const TIKTOK_EXPORTS = [
  { id: 'tiktok60', label: 'TikTok, smoother (60 fps)', fps: 60 },
  { id: 'tiktok30', label: 'TikTok, sharper (30 fps)', fps: 30 },
];
export const tiktokExport = ({ fps }) => ({ video: true, format: 'mp4', codec: 'avc', resolution: 1080, fps, bitrate: 'custom', customMbps: 20, includeAudio: true });

export const exportPresetOf = (s) => TIKTOK_EXPORTS.find((p) => Object.entries(tiktokExport(p)).every(([k, v]) => s[k] === v))?.id || 'none';

/**
 * The game's own minimap and kill feed: where they are in a 16:9 picture (as
 * if 2560 x 1440), and where they go in 1080 x 1920, clear of TikTok's
 * buttons. feed is placed by the name it is read from (media/kill-feed.js).
 */
const MAP = { from: [36, 40, 318, 290], to: [36, 200, 300] };
/** Four whole lines, 32 apart. */
const feedFrom = (name) => [Math.max(0, name.x - 18), name.y - 108, 700, 130];
const FEED_TO = [36, 490, 860];
const SHOWN = 5.2; // seconds a line stays

function partClip(clip, [x, y, w, h], [left, top, width]) {
  const { width: W, height: H } = TIKTOK_SIZE;
  const c = structuredClone(clip);
  for (const k of ['canvas', 'sounds', 'follows', 'transition', 'enhance', 'group']) delete c[k];
  Object.assign(c, { id: uid('c'), muted: true, animIn: null, animOut: null, animLoop: null, transition: null, keyframes: {} });
  c.crop = { l: x / 2560, t: y / 1440, r: 1 - (x + w) / 2560, b: 1 - (y + h) / 1440 };
  c.transform = { ...c.transform, scale: width / W, rotation: 0, x: (left + width / 2) / W - 0.5, y: (top + (width * h) / w / 2) / H - 0.5 };
  return c;
}

/** Parts of a clip (µs from its start) where one of these kills (seconds in the recording) is in the feed. */
export function feedTimes(clip, kills) {
  const out = [];
  const speed = clip.speed || 1;
  for (const k of [...kills].sort((a, b) => a - b)) {
    const a = Math.max(0, Math.round((k * US - 0.1 * US - clip.in) / speed));
    const b = Math.min(clip.duration, Math.round((k * US + SHOWN * US - clip.in) / speed));
    if (b - a < 0.2 * US) continue;
    if (out.length && a <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], b);
    else out.push([a, b]);
  }
  return out;
}

function addHud(project, clips, { name, kills }) {
  const map = addTrack(project, 'video');
  const feed = addTrack(project, 'video');
  for (const c of clips) {
    const a = project.assets[c.assetId];
    if (c.type !== 'video' || c.freeze || a.width / a.height < 1.6) continue;
    map.clips.push(partClip(c, MAP.from, MAP.to));
    const known = c.speedCurve || c.reversed ? null : kills?.(a, c);
    for (const [from, to] of known ? feedTimes(c, known) : [[0, c.duration]]) {
      const part = partClip(c, feedFrom(name), FEED_TO);
      part.start = c.start + from;
      part.duration = to - from;
      part.in = c.in + Math.round(from * (c.speed || 1));
      feed.clips.push(part);
    }
  }
  project.tracks = project.tracks.filter((t) => (t !== map && t !== feed) || t.clips.length);
}

/** Turns the open timeline vertical. Clips on the main track are laid out again; the rest stays where it is. */
export function makeVertical(project, layout, hud = {}) {
  Object.assign(project.settings, TIKTOK_SIZE);
  const { width: W, height: H } = TIKTOK_SIZE;
  const done = [];
  for (const c of mainTrack(project)?.clips || []) {
    const a = project.assets[c.assetId];
    if ((c.type !== 'video' && c.type !== 'image') || !a?.width || !a?.height) continue;
    const wide = a.width / a.height;
    c.crop = { l: 0, t: 0, r: 0, b: 0 };
    c.transform = { ...c.transform, x: 0, y: 0, scale: 1, rotation: 0 };
    for (const k of ['x', 'y', 'scale', 'rotation', 'sx', 'sy']) delete c.keyframes?.[k];
    delete c.canvas;
    done.push(c);
    if (layout === 'fill' || layout === 'hud') c.transform.scale = Math.max(W / a.width, H / a.height) / Math.min(W / a.width, H / a.height);
    else {
      c.canvas = { ...EXTRA_DEFAULTS.canvas };
      if (layout === 'square' && wide > 1) c.crop.l = c.crop.r = (1 - 1 / wide) / 2;
    }
  }
  if (layout === 'hud') addHud(project, done, hud);
}
