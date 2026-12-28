/** Plays only the highlights: the playhead jumps from one to the next, and nothing on the timeline changes. */
import { h, announce } from '../lib/dom.js';
import { icon } from '../lib/icons.js';

/** In order, and overlapping ones joined: [{ start, end, label }]. */
export function joinSpans(spans) {
  const out = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
      last.kills += s.kills;
    } else out.push({ ...s });
  }
  return out;
}

/** Which highlight a time belongs to: the one it is in, else the next one. -1 after the last. */
export const spanAt = (spans, t) => spans.findIndex((s) => t < s.end - 1000);

let stop = null;

export function playHighlights(ctx, list) {
  stop?.();
  const { store, player } = ctx;
  const spans = joinSpans(list);
  const stage = ctx.root?.querySelector('.player-stage') || document.querySelector('.player-stage');
  if (!spans.length || !player || !stage) return null;
  let at = 0;
  let over = false;
  const text = h('span', { role: 'status' });
  const button = (name, label, onclick) => h('button.icon-btn.small', { type: 'button', 'aria-label': label, 'data-tip': label, onclick }, icon(name, 16));
  const bar = h('div.highlights-bar', button('chevronLeft', 'Previous highlight', () => go(at - 1)), text, button('chevronRight', 'Next highlight', () => go(at + 1)), button('close', 'Stop playing highlights', () => end()));
  for (const type of ['pointerdown', 'click', 'dblclick']) bar.addEventListener(type, (e) => e.stopPropagation());

  const paint = () => {
    const n = spans[at].kills;
    text.textContent = `${at + 1} of ${spans.length}, ${n} kill${n === 1 ? '' : 's'}`;
  };
  function go(i) {
    at = Math.max(0, Math.min(spans.length - 1, i));
    over = false;
    paint();
    store.seek(spans[at].start);
    if (!player.playing) player.play({ loop: false });
  }
  const offs = [
    player.on('frame', () => {
      if (!player.playing) return;
      const t = store.time;
      const i = spanAt(spans, t);
      if (i < 0) {
        over = true;
        player.pause();
        return;
      }
      if (i !== at) {
        at = i;
        paint();
      }
      if (t < spans[i].start) store.seek(spans[i].start);
    }),
    // Play after the last one starts over.
    player.on('play', ({ playing }) => playing && over && go(0)),
    // Cuts and other timelines move everything.
    store.on('change', ({ structural }) => structural && end()),
    store.on('timeline', () => end()),
  ];
  function end() {
    stop = null;
    for (const off of offs) off?.();
    bar.remove();
    player.pause();
  }
  stop = end;
  stage.append(bar);
  player.pause();
  go(0);
  announce(`Playing ${spans.length} highlights`);
  return { end };
}
