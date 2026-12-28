/**
 * Color presets for game recordings. They only use color and light: sharpening, clarity and grain
 * make detail that TikTok and the like can't keep at their bitrates, and that comes back as blocks.
 */
import { DEFAULT_ADJUST } from './project.js';
import { GAME_SHARP } from './game-look.js';
import { ADJUST_PREFIX, normalizeGrade } from './color.js';

/** A color wheel puck: hue in degrees, distance from the center 0..1, light -1..1. */
const puck = (hue, far, l = 0) => ({ x: Math.cos((hue * Math.PI) / 180) * far, y: Math.sin((hue * Math.PI) / 180) * far, l });

export const GAME_PRESETS = [
  { id: 'tiktok', name: 'TikTok', adjust: { exposure: 6, shadows: 14, contrast: 12, vibrance: 34, saturation: 4, blacks: -4 } },
  { id: 'clean', name: 'Clean', adjust: { contrast: 12, vibrance: 24, blacks: -5 } },
  { id: 'vivid', name: 'Vivid', adjust: { contrast: 18, vibrance: 48, saturation: 10, blacks: -6 } },
  { id: 'snow', name: 'Snow maps', adjust: { temperature: 18, contrast: 20, vibrance: 34, highlights: -14, blacks: -8 } },
  { id: 'dark', name: 'Dark maps', adjust: { exposure: 14, shadows: 26, contrast: 10, vibrance: 26, blacks: -6 } },
  { id: 'cinema', name: 'Teal and orange', adjust: { contrast: 16, vibrance: 20, blacks: -4 }, wheels: { shadows: puck(190, 0.32), highlights: puck(32, 0.26) } },
  { id: 'cold', name: 'Cold steel', adjust: { temperature: -20, contrast: 20, saturation: -10, highlights: 6, blacks: -8 } },
  { id: 'warm', name: 'Golden', adjust: { temperature: 26, contrast: 12, vibrance: 24, tint: 4 } },
  { id: 'neon', name: 'Neon', adjust: { contrast: 22, vibrance: 50, tint: 10, blacks: -10 }, wheels: { shadows: puck(262, 0.34), highlights: puck(320, 0.16) } },
  { id: 'moody', name: 'Moody', adjust: { saturation: -28, contrast: 26, vignette: 24, blacks: -8 } },
  { id: 'mono', name: 'Black and white', adjust: { saturation: -100, contrast: 26, blacks: -6 } },
];

/** The preset as clip color, at a strength of 0..100: { adjust, grade }. */
export function presetSetup(preset, strength = 100) {
  const k = Math.max(0, Math.min(100, strength)) / 100;
  const adjust = Object.fromEntries(Object.entries(preset.adjust).map(([key, v]) => [key, Math.round(v * k)]));
  return { adjust, grade: preset.wheels ? normalizeGrade({ wheels: { intensity: Math.round(100 * k), ...preset.wheels } }) : null };
}

const targets = (project, ids) => project.tracks.filter((t) => !t.locked)
  .flatMap((t) => t.clips.filter((c) => (ids ? ids.has(c.id) : c.type === 'video') && (c.type === 'video' || c.type === 'image' || c.type === 'adjust')));

/**
 * Puts a preset on every video, or only on the clips with these ids; null takes the color off.
 * Replaces the color that was there. Returns how many clips have it.
 */
export function putPreset(project, preset, strength, ids = null) {
  const list = targets(project, ids);
  for (const c of list) {
    const { adjust, grade } = preset ? presetSetup(preset, strength) : { adjust: {}, grade: null };
    c.adjust = { ...DEFAULT_ADJUST, ...adjust };
    if (grade) c.grade = grade;
    else delete c.grade;
    if (c.enhance?.strength === GAME_SHARP) delete c.enhance; // Edit, Game look's sharpening
    for (const p of Object.keys(c.keyframes || {})) if (p.startsWith(ADJUST_PREFIX)) delete c.keyframes[p];
  }
  return list.length;
}
