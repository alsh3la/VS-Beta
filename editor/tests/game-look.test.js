import { describe, it, expect } from 'vitest';
import { addGameLook, hasGameLook, removeGameLook } from '../src/model/game-look.js';

const project = () => ({ tracks: [
  { clips: [{ type: 'video', adjust: { contrast: 0 } }, { type: 'image', adjust: {} }] },
  { clips: [{ type: 'video', adjust: { saturation: 5 }, enhance: { on: true, strength: 70 } }] },
  { locked: true, clips: [{ type: 'video', adjust: {} }] },
] });

describe('game look', () => {
  it('goes on every unlocked video and comes off again', () => {
    const p = project();
    expect(hasGameLook(p)).toBe(false);
    expect(addGameLook(p)).toBe(2);
    expect(hasGameLook(p)).toBe(true);
    expect(p.tracks[0].clips[0]).toMatchObject({ adjust: { contrast: 12, vibrance: 25, blacks: -5, clarity: 10 }, enhance: { strength: 30 } });
    expect(p.tracks[0].clips[1].adjust).toEqual({});
    expect(p.tracks[1].clips[0]).toMatchObject({ adjust: { saturation: 5 }, enhance: { strength: 70 } });
    expect(p.tracks[2].clips[0].adjust).toEqual({});
    removeGameLook(p);
    expect(p.tracks[0].clips[0].adjust.contrast).toBe(0);
    expect(p.tracks[0].clips[0].enhance).toBeUndefined();
    expect(p.tracks[1].clips[0].enhance.strength).toBe(70);
  });
  it('keeps what was set by hand, and has nothing to do without videos', () => {
    const p = project();
    p.tracks[0].clips[0].adjust.contrast = 30;
    addGameLook(p);
    expect(p.tracks[0].clips[0].adjust.contrast).toBe(30);
    expect(hasGameLook({ tracks: [] })).toBe(false);
  });
});
