import { describe, it, expect } from 'vitest';
import { DEFAULT_NAME, FRAME_H, KillCounter, feedArea, findLines, gold, groupKills, nameFrom, unpackName } from '../src/media/kill-feed.js';
import { keepSpans } from '../src/ui/kills-dialog.js';

const name = unpackName(DEFAULT_NAME);
const area = feedArea(name);
/** A feed picture: noise of one color, with the name in gold at the given spots. */
function picture(spots, [r, g, b] = [150, 160, 175], shade = 1) {
  const rgba = new Uint8ClampedArray(area.w * area.h * 4);
  let s = 7;
  for (let i = 0; i < area.w * area.h; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const n = ((s >> 8) % 60) - 30;
    rgba.set([r + n, g + n, b + n, 255], i * 4);
  }
  for (const [x, y] of spots) {
    for (let j = 0; j < name.h; j++) for (let i = 0; i < name.w; i++) {
      const px = x + i - area.x;
      const py = Math.round(y - name.h / 2) + j - area.y;
      if (px < 0 || px >= area.w || py < 0 || py >= area.h) continue;
      const a = (name.px[j * name.w + i] / 255) * shade;
      const k = (py * area.w + px) * 4;
      [235, 185, 45].forEach((c, q) => (rgba[k + q] = rgba[k + q] * (1 - a) + c * a));
    }
  }
  return gold(rgba);
}

describe('reading the feed', () => {
  it('finds the name as the killer on any background', () => {
    for (const color of [[150, 160, 175], [120, 20, 15], [230, 200, 190], [20, 20, 25], [170, 120, 70]]) {
      expect(findLines(picture([[54, 886], [54, 854]], color), area, name).map(Math.round)).toEqual([854, 886]);
    }
  });
  it('does not take a death, an empty feed or a plain gold wall for a kill', () => {
    expect(findLines(picture([[390, 886]]), area, name)).toEqual([]);
    expect(findLines(picture([]), area, name)).toEqual([]);
    expect(findLines(picture([], [220, 170, 40]), area, name)).toEqual([]);
    expect(findLines(new Float32Array(area.w * area.h), area, name)).toEqual([]);
    expect(findLines(new Float32Array(area.w * area.h).fill(150), area, name)).toEqual([]);
  });
  it('learns another name from a box, and refuses one without gold', () => {
    const w = name.w;
    const rgba = new Uint8ClampedArray(w * name.h * 4);
    for (let i = 0; i < w * name.h; i++) {
      const a = name.px[i] / 255;
      rgba.set([90 + 145 * a, 90 + 95 * a, 100 - 55 * a, 255], i * 4);
    }
    const mine = nameFrom(rgba, w, name.h, 54, 873);
    expect(mine).toMatchObject({ w, h: name.h, x: 54, y: 886 });
    expect(findLines(picture([[54, 822]]), area, unpackName(mine)).map(Math.round)).toEqual([822]);
    expect(nameFrom(new Uint8ClampedArray(400).fill(128), 10, 10, 0, 0)).toBe(null);
    const red = rgba.map((v, k) => [90 + 130 * (name.px[k >> 2] / 255), 90 - 20 * (name.px[k >> 2] / 255), 100 - 60 * (name.px[k >> 2] / 255), 255][k % 4]);
    expect(nameFrom(red, w, name.h, 54, 873)).toBe(null);
    expect(FRAME_H).toBe(1440);
  });
});

describe('counting kills', () => {
  /** What the feed shows over time for events [time, mine]. */
  function count(events, { miss = () => false } = {}) {
    const c = new KillCounter(name);
    for (let t = 0; t < 40; t += 0.25) {
      const up = events.filter(([e]) => e <= t && t - e < 5.4);
      const lines = up.map(([e, mine], i) => ({ e, mine, y: 886 - (up.length - 1 - i) * 32 })).filter((x) => x.mine && !miss(t, x.e)).map((x) => x.y).sort((a, b) => a - b);
      c.see(t, lines);
    }
    return c.kills;
  }
  it('counts each once while others push it up', () => {
    // The recording this was made with.
    expect(count([[1, false], [5, true], [8, false], [8.1, false], [11.5, true], [13, false], [21, true], [22.5, true], [25, true], [28, false]])).toEqual([5, 11.5, 21, 22.5, 25]);
  });
  it('counts two at the same moment, and one that flickers once', () => {
    expect(count([[5, true], [5, true]])).toEqual([5, 5]);
    expect(count([[5, true], [6, true], [6.2, true]]).length).toBe(3);
    expect(count([[5, true], [7, false]], { miss: (t) => t === 6 || t === 7 || t === 8.5 })).toEqual([5]);
  });
  it('puts close kills together and keeps the time around them', () => {
    const plays = groupKills([5, 11.5, 21, 22.5, 25], 8);
    expect(plays.map((p) => p.kills)).toEqual([2, 3]);
    expect(groupKills([5, 11.5, 21, 22.5, 25], 5).map((p) => p.kills)).toEqual([1, 1, 3]);
    expect(keepSpans([[15, 28], [2, 8], [7, 10]], 0, 32)).toEqual([{ start: 0, end: 2 }, { start: 10, end: 15 }, { start: 28, end: 32 }]);
    expect(keepSpans([[-3, 40]], 0, 32)).toEqual([]);
  });
});
