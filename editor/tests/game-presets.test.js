import { describe, it, expect } from 'vitest';
import { DEFAULT_ADJUST } from '../src/model/project.js';
import { GAME_PRESETS, presetSetup, putPreset } from '../src/model/game-presets.js';
import { TIKTOK_EXPORTS, exportPresetOf, makeVertical, tiktokExport } from '../src/model/tiktok.js';

const video = (id, more = {}) => ({ id, type: 'video', assetId: 'a', adjust: { ...DEFAULT_ADJUST }, transform: { x: 5, y: 5, scale: 2, rotation: 9 }, keyframes: {}, ...more });
const project = () => ({ settings: { width: 2560, height: 1440, ratio: 'original', fps: 60 }, assets: { a: { width: 2560, height: 1440 } }, tracks: [
  { kind: 'video', main: true, clips: [video('1'), video('2', { keyframes: { 'adjust.contrast': [1], opacity: [2] } })] },
  { kind: 'video', locked: true, clips: [video('3')] },
  { kind: 'text', clips: [{ id: '4', type: 'text' }] },
] });

describe('game presets', () => {
  it('only use color and light that exist', () => {
    for (const p of GAME_PRESETS) {
      for (const [k, v] of Object.entries(p.adjust)) {
        expect(DEFAULT_ADJUST, p.id).toHaveProperty(k);
        expect(Math.abs(v)).toBeLessThanOrEqual(100);
        expect(['sharpen', 'clarity', 'grain']).not.toContain(k);
      }
    }
    expect(new Set(GAME_PRESETS.map((p) => p.id)).size).toBe(GAME_PRESETS.length);
  });
  it('scale with strength', () => {
    const p = GAME_PRESETS.find((x) => x.wheels);
    expect(presetSetup(p, 50).adjust.contrast).toBe(Math.round(p.adjust.contrast / 2));
    expect(presetSetup(p, 50).grade.wheels.intensity).toBe(50);
  });
  it('go on all videos or the chosen ones, replace each other and come off', () => {
    const p = project();
    const [cinema, clean] = ['cinema', 'clean'].map((id) => GAME_PRESETS.find((x) => x.id === id));
    expect(putPreset(p, cinema, 100)).toBe(2);
    const [a, b] = p.tracks[0].clips;
    expect(a.grade.wheels.intensity).toBe(100);
    expect(b.keyframes).toEqual({ opacity: [2] });
    expect(p.tracks[1].clips[0].adjust).toEqual(DEFAULT_ADJUST);
    expect(putPreset(p, clean, 100, new Set(['1', '4']))).toBe(1);
    expect(a.grade).toBeUndefined();
    expect(a.adjust).toEqual({ ...DEFAULT_ADJUST, ...clean.adjust });
    expect(b.grade).toBeDefined();
    putPreset(p, null);
    expect(b.adjust).toEqual(DEFAULT_ADJUST);
    expect(b.grade).toBeUndefined();
  });
});

describe('TikTok version', () => {
  it('fills, squares or shows the whole picture', () => {
    const lay = (id) => {
      const p = project();
      makeVertical(p, id);
      return [p.settings, p.tracks[0].clips[0]];
    };
    const [settings, fill] = lay('fill');
    expect(settings).toMatchObject({ width: 1080, height: 1920, ratio: '9:16', fps: 60 });
    expect(fill.transform).toMatchObject({ x: 0, y: 0, rotation: 0 });
    expect(fill.transform.scale).toBeCloseTo((16 / 9) ** 2);
    expect(fill.canvas).toBeUndefined();
    const [, square] = lay('square');
    expect(2560 * (1 - square.crop.l - square.crop.r)).toBeCloseTo(1440);
    expect(square.canvas.type).toBe('blur');
    const [, whole] = lay('whole');
    expect(whole.crop).toEqual({ l: 0, t: 0, r: 0, b: 0 });
    expect(whole.transform.scale).toBe(1);
  });
  it('knows its own export settings', () => {
    for (const p of TIKTOK_EXPORTS) expect(exportPresetOf(tiktokExport(p))).toBe(p.id);
    expect(exportPresetOf({ ...tiktokExport(TIKTOK_EXPORTS[0]), codec: 'hevc' })).toBe('none');
  });
});
