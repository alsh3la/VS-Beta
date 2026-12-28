import { describe, it, expect } from 'vitest';
import { joinSpans, spanAt, playHighlights } from '../src/ui/play-highlights.js';

const S = 1_000_000;
const span = (a, b, kills = 1) => ({ start: a * S, end: b * S, kills });

function world() {
  const bus = () => {
    const fns = {};
    return { on: (n, f) => ((fns[n] ||= new Set()).add(f), () => fns[n].delete(f)), emit: (n, d = {}) => [...(fns[n] || [])].forEach((f) => f(d)) };
  };
  const store = { ...bus(), time: 0, seek(t) { this.time = t; } };
  const player = { ...bus(), playing: false,
    play() { if (!this.playing) { this.playing = true; this.emit('play', { playing: true }); } },
    pause() { if (this.playing) { this.playing = false; this.emit('play', { playing: false }); } } };
  document.body.innerHTML = '<div class="player-stage"></div>';
  return { store, player, step(sec) { store.time += sec * S; player.emit('frame'); } };
}

describe('playing only the highlights', () => {
  it('joins overlapping ones and finds the next', () => {
    const spans = joinSpans([span(20, 30, 3), span(2, 8), span(7, 12, 2)]);
    expect(spans).toEqual([span(2, 12, 3), span(20, 30, 3)]);
    expect([0, 5, 12, 25, 30].map((t) => spanAt(spans, t * S))).toEqual([0, 0, 1, 1, -1]);
  });
  it('jumps from one to the next, stops after the last and starts over', () => {
    const w = world();
    playHighlights(w, [span(2, 5), span(20, 23, 3)]);
    expect([w.store.time, w.player.playing]).toEqual([2 * S, true]);
    w.step(2.9);
    expect(w.store.time).toBe(4.9 * S);
    w.step(0.2);
    expect(w.store.time).toBe(20 * S);
    expect(document.querySelector('.highlights-bar').textContent).toContain('2 of 2, 3 kills');
    w.step(3);
    expect(w.player.playing).toBe(false);
    w.player.play();
    expect([w.store.time, w.player.playing]).toEqual([2 * S, true]);
  });
  it('goes away when the timeline is cut', () => {
    const w = world();
    playHighlights(w, [span(2, 5)]);
    w.store.emit('change', { structural: false });
    expect(document.querySelector('.highlights-bar')).toBeTruthy();
    w.store.emit('change', { structural: true });
    expect(document.querySelector('.highlights-bar')).toBe(null);
    expect(w.player.playing).toBe(false);
  });
});
