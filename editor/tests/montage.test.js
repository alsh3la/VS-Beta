import { describe, it, expect } from 'vitest';
import { arrange, bestStart, cutGrid, planMontage, playPieces } from '../src/model/montage.js';
import { feedTimes, makeVertical } from '../src/model/tiktok.js';
import { createProject, makeClip } from '../src/model/project.js';
import { mainTrack } from '../src/model/timeline.js';
import { DEFAULT_NAME } from '../src/media/kill-feed.js';

const S = 1_000_000;
const grid = Array.from({ length: 61 }, (_, i) => 3 + i * 0.5);

describe('montage', () => {
  it('cuts on every other beat of a fast song', () => {
    expect(cutGrid([0, 0.3, 0.6, 0.9, 1.2])).toEqual([0, 0.6, 1.2]);
    expect(cutGrid(grid)).toEqual(grid);
  });
  it('begins where the song is loudest', () => {
    const levels = Array.from({ length: 330 }, (_, i) => (i > 150 && i < 260 ? -8 : -24));
    const at = grid[bestStart(grid, levels, 0.1, 10)];
    expect(at).toBeGreaterThanOrEqual(15);
    expect(at).toBeLessThanOrEqual(16.1);
    expect(at + 10).toBeLessThanOrEqual(grid.at(-1));
  });
  it('puts every kill on a beat', () => {
    const plays = [{ asset: 'a', length: 60, kills: [21, 22.6, 25] }, { asset: 'b', length: 60, kills: [5] }, { asset: 'a', length: 60, kills: [40, 41] }];
    const { clips, used } = planMontage(plays, grid);
    expect(used.length).toBe(3);
    const heard = clips.filter((c) => c.kill).map((c) => [c.asset, c.from]);
    // The second best opens and the best closes.
    expect(heard).toEqual([['a', 40], ['a', 41], ['b', 5], ['a', 21], ['a', 22.6], ['a', 25]]);
    clips.forEach((c, i) => {
      expect((c.start * 2) % 1).toBeCloseTo(0);
      expect(c.start).toBeCloseTo(i ? clips[i - 1].end : 0);
      const speed = (c.to - c.from) / (c.end - c.start);
      expect(speed).toBeGreaterThan(0.3);
      expect(speed).toBeLessThan(1.6);
    });
  });
  it('cuts out long waits, shares a beat between kills that are too close, and stays inside the recording', () => {
    const wait = playPieces({ kills: [10, 17], length: 60 }, 0.5);
    expect(wait.reduce((a, p) => a + (p.to - p.from), 0)).toBeLessThan(6);
    expect(wait.filter((p) => p.kill).length).toBe(2);
    expect(playPieces({ kills: [10, 10.1, 11], length: 60 }, 0.5).filter((p) => p.kill).length).toBe(2);
    const edge = playPieces({ kills: [0.2], length: 0.9 }, 0.5);
    expect(edge).toEqual([{ from: 0.2, to: 0.7, beats: 1, kill: true }]);
  });
  it('takes the best plays that fit', () => {
    const plays = Array.from({ length: 30 }, (_, i) => ({ asset: `v${i}`, length: 60, kills: i % 7 === 0 ? [10, 11, 12] : [10] }));
    const { clips, used } = planMontage(plays, grid.slice(0, 31));
    expect(used[0].kills.length).toBe(3);
    expect(clips.at(-1).end).toBeLessThanOrEqual(15);
    expect(planMontage([], grid).clips).toEqual([]);
    expect(arrange([1, 2, 3, 4])).toEqual([2, 4, 3, 1]);
  });
});

describe('vertical with the kill feed', () => {
  const make = () => {
    const p = createProject({ name: 'x' });
    p.assets.a = { id: 'a', kind: 'video', duration: 60 * S, width: 2560, height: 1440 };
    mainTrack(p).clips = [makeClip('video', { id: 'v', assetId: 'a', start: 0, in: 10 * S, duration: 10 * S, speed: 2 })];
    return p;
  };
  it('shows the feed only around kills', () => {
    expect(feedTimes({ in: 10 * S, duration: 10 * S, speed: 2 }, [12.1, 14, 28, 50])).toEqual([[S, 4.6 * S], [8.95 * S, 10 * S]]);
    const p = make();
    makeVertical(p, 'hud', { name: DEFAULT_NAME, kills: () => [20.1] });
    const over = p.tracks.filter((t) => t.kind === 'video' && !t.main);
    expect(over.map((t) => t.clips.length)).toEqual([1, 1]);
    const feed = over.flatMap((t) => t.clips).find((c) => c.duration < 10 * S);
    expect(feed).toMatchObject({ start: 5 * S, in: 20 * S, muted: true });
    expect(feed.crop.l).toBeLessThan(DEFAULT_NAME.x / 2560);
    expect(mainTrack(p).clips[0].transform.scale).toBeCloseTo((16 / 9) ** 2);
  });
  it('shows it all the time when the kills are not known', () => {
    const p = make();
    makeVertical(p, 'hud', { name: DEFAULT_NAME, kills: () => null });
    expect(p.tracks.filter((t) => t.kind === 'video' && !t.main).every((t) => t.clips[0].duration === 10 * S)).toBe(true);
  });
});
