/** A vertical version of a timeline for TikTok, and what to export it with. */
import { EXTRA_DEFAULTS } from './clip-extras.js';
import { mainTrack } from './timeline.js';

export const TIKTOK_SIZE = { ratio: '9:16', width: 1080, height: 1920 };

export const TIKTOK_LAYOUTS = [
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

/** Turns the open timeline vertical. Clips on the main track are laid out again; the rest stays where it is. */
export function makeVertical(project, layout) {
  Object.assign(project.settings, TIKTOK_SIZE);
  const { width: W, height: H } = TIKTOK_SIZE;
  for (const c of mainTrack(project)?.clips || []) {
    const a = project.assets[c.assetId];
    if ((c.type !== 'video' && c.type !== 'image') || !a?.width || !a?.height) continue;
    const wide = a.width / a.height;
    c.crop = { l: 0, t: 0, r: 0, b: 0 };
    c.transform = { ...c.transform, x: 0, y: 0, scale: 1, rotation: 0 };
    for (const k of ['x', 'y', 'scale', 'rotation', 'sx', 'sy']) delete c.keyframes?.[k];
    delete c.canvas;
    if (layout === 'fill') c.transform.scale = Math.max(W / a.width, H / a.height) / Math.min(W / a.width, H / a.height);
    else {
      c.canvas = { ...EXTRA_DEFAULTS.canvas };
      if (layout === 'square' && wide > 1) c.crop.l = c.crop.r = (1 - 1 / wide) / 2;
    }
  }
}
