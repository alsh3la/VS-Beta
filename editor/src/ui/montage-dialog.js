/**
 * Montage: finds the kills in the chosen recordings and cuts the best plays
 * to a song, every kill on a beat, as a new timeline to go on editing.
 */
import { h, announce } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { US } from '../lib/time.js';
import { makeClip } from '../model/project.js';
import { addTrack, mainTrack } from '../model/timeline.js';
import { setKey } from '../model/keyframes.js';
import { bestStart, cutGrid, planMontage } from '../model/montage.js';
import { TIKTOK_LAYOUTS, makeVertical } from '../model/tiktok.js';
import { groupKills, findKills, DEFAULT_NAME } from '../media/kill-feed.js';
import { MUSIC, MUSIC_BY_ID, musicDuration } from '../media/music.js';
import { frameDialogSignal, openFrameDialog } from './frame-dialog.js';
import { progressDialog } from './smart-actions.js';
import { hudFor, recall, remember } from './kills-dialog.js';
import { prefs, setPref } from './prefs.js';
import { toast } from './dialog.js';
import '../styles/pc.css';

const LENGTHS = [15, 30, 45, 60, 90];
const PUNCH = 1.13;

/** Beats and loudness of a song: { beats, levels, hop, length }, seconds. */
async function listen(ctx, asset, signal) {
  const kit = await import('../media/audio-analysis.js');
  const { mediabunnyOpener } = await import('../engine/audio-mix.js');
  const { detectBeatsOffThread } = await import('../media/lyrics.js');
  const snd = await kit.decodeClipSound(mediabunnyOpener(ctx.library, { signal }), asset, { in: 0, duration: asset.duration, speed: 1 }, { signal });
  if (!snd) throw new Error('This song could not be read.');
  const mono = kit.downmix(snd.channels);
  const k = Math.max(1, Math.floor(snd.sampleRate / 22050));
  const small = k > 1 ? mono.filter((_, i) => i % k === 0) : mono;
  const levels = Array.from(kit.levelEnvelope(small, snd.sampleRate / k, 0.1));
  const found = await detectBeatsOffThread(small, snd.sampleRate / k, { signal });
  if (!found) throw new Error('No steady beat was found in this song. Try another one.');
  return { beats: found.beats, levels, hop: 0.1, length: asset.duration / US };
}

/** The app's own music: its tempo is known, and it repeats without a seam. */
async function ownMusic(ctx, id) {
  const track = MUSIC_BY_ID.get(id);
  const { musicBlob } = await import('../media/music-render.js');
  const blob = await musicBlob(id);
  const name = `${track.title}.wav`;
  const { assets } = ctx.store.project;
  const asset = Object.values(assets).find((a) => a.kind === 'audio' && a.name === name && a.size === blob.size)
    || (await ctx.actions.importFiles([new File([blob], name, { type: 'audio/wav' })], { origin: 'music' }))[0];
  return { asset, beat: 60 / track.bpm, length: musicDuration(track) };
}

export async function openMontage(ctx) {
  const { store } = ctx;
  const lifetime = frameDialogSignal(ctx);
  if (lifetime.aborted) return;
  const all = Object.values(store.project.assets);
  const videos = all.filter((a) => a.kind === 'video' && a.width > a.height);
  if (!videos.length) {
    toast('Import your recordings first.', { kind: 'info' });
    return;
  }
  const extra = new Set(all.flatMap((a) => a.sounds || []));
  const songs = all.filter((a) => a.kind === 'audio' && !extra.has(a.id) && a.origin !== 'sfx' && a.duration > 8 * US);
  const saved = prefs().montage || {};
  const row = (label, el, hint) => h('label.pref-row', h('span.pref-label', label, hint ? h('span.pref-hint', hint) : null), h('span.pref-ctl', el));
  const pick = new Set(videos.map((v) => v.id));
  const list = h('div.montage-videos', { role: 'group', 'aria-label': 'Recordings' }, videos.map((v) => {
    const box = h('input', { type: 'checkbox', checked: true });
    box.addEventListener('change', () => {
      if (box.checked) pick.add(v.id);
      else pick.delete(v.id);
      go.disabled = !pick.size;
    });
    return h('label', box, h('span', v.name));
  }));
  const song = h('select.select',
    songs.length ? h('optgroup', { label: 'Your songs' }, songs.map((s) => h('option', { value: `a:${s.id}` }, s.name))) : null,
    h('optgroup', { label: 'Made by this app, free to use' }, MUSIC.map((m) => h('option', { value: `m:${m.id}` }, `${m.title} (${m.mood}, ${m.bpm} BPM)`))));
  if (!songs.length) song.value = `m:${MUSIC_BY_ID.has(saved.music) ? saved.music : [...MUSIC].sort((a, b) => b.bpm - a.bpm)[0].id}`;
  const length = h('select.select', LENGTHS.map((n) => h('option', { value: String(n) }, `Up to ${n} s`)));
  length.value = String(LENGTHS.includes(saved.length) ? saved.length : 30);
  const shape = h('select.select', h('option', { value: 'same' }, 'Like the recordings'), h('optgroup', { label: 'TikTok' }, TIKTOK_LAYOUTS.map((l) => h('option', { value: l.id }, l.label))));
  shape.value = ['same', ...TIKTOK_LAYOUTS.map((l) => l.id)].includes(saved.shape) ? saved.shape : 'hud';
  const game = h('select.select', [[0, 'Off'], [0.25, 'Quiet'], [0.5, 'Half'], [1, 'Full']].map(([v, l]) => h('option', { value: String(v) }, l)));
  game.value = String([0, 0.25, 0.5, 1].includes(saved.game) ? saved.game : 0.5);
  const punch = h('input', { type: 'checkbox', checked: saved.punch !== false });
  const go = h('button.btn.primary', { type: 'button' }, icon('music', 16), 'Make montage');
  const cancel = h('button.btn', { type: 'button' }, 'Cancel');
  const d = openFrameDialog({
    title: 'Montage to a song',
    body: h('div.prefs', h('p.dialog-text', 'Finds your kills and cuts the best plays so every kill lands on a beat. It becomes a new timeline.'),
      list,
      row('Song', song, songs.length ? null : 'Import a song to see it here.'), row('Length', length), row('Shape', shape), row('Game sound', game), row('Zoom on every kill', punch)),
    actions: [cancel, go],
    className: 'prefs-dialog',
  }, lifetime);
  cancel.addEventListener('click', () => d.close());
  go.addEventListener('click', async () => {
    const want = { videos: videos.filter((v) => pick.has(v.id)), song: song.value, length: Number(length.value), shape: shape.value, game: Number(game.value), punch: punch.checked };
    setPref('montage', { music: want.song.startsWith('m:') ? want.song.slice(2) : saved.music, length: want.length, shape: want.shape, game: want.game, punch: want.punch });
    d.close();
    const project = store.project;
    const p = progressDialog('Making the montage', 'Looking for your kills...', lifetime);
    try {
      const plays = await collect(ctx, want.videos, p);
      if (!plays.length) throw new Error('No kills were found. Try Find my kills on one recording first; there you can show it your name.');
      p.set(0.95, 'Listening to the song...');
      const plan = await fitToSong(ctx, want, plays, p.signal);
      p.signal.throwIfAborted();
      if (store.project !== project) throw new Error('The project changed. Try again.');
      p.close();
      build(ctx, want, plan);
    } catch (err) {
      const stopped = p.signal.aborted;
      p.close();
      if (!stopped && err?.name !== 'AbortError') {
        console.error(err);
        toast(err?.message || "The montage couldn't be made.", { kind: 'error', duration: 10_000 });
      }
    }
  });
}

/** The plays of all recordings, reading those that weren't read before. */
async function collect(ctx, videos, p) {
  const gap = prefs().killOpts?.gap ?? 8;
  const plays = [];
  for (const [i, asset] of videos.entries()) {
    let known = recall(asset, 0, asset.duration);
    if (!known) {
      const blob = await ctx.library.mediaBlob(asset);
      const kills = await findKills(blob, 0, asset.duration / US, prefs().killName || DEFAULT_NAME, {
        signal: p.signal,
        onProgress: (f) => p.set(((i + Math.min(1, f)) / videos.length) * 0.95, `Looking for your kills in ${asset.name}...`),
      });
      remember(asset, 0, asset.duration, kills, []);
      known = { kills, off: [] };
    }
    p.signal.throwIfAborted();
    for (const g of groupKills(known.kills, gap)) {
      if (!known.off.includes(g.start)) plays.push({ asset: asset.id, length: asset.duration / US, kills: known.kills.filter((k) => k >= g.start && k <= g.end) });
    }
  }
  return plays;
}

async function fitToSong(ctx, want, plays, signal) {
  if (want.song.startsWith('m:')) {
    const { asset, beat, length } = await ownMusic(ctx, want.song.slice(2));
    if (!asset) throw new Error("The music couldn't be added.");
    const grid = cutGrid(Array.from({ length: Math.floor(want.length / beat) + 1 }, (_, i) => i * beat));
    return { ...planMontage(plays, grid), song: asset, songAt: 0, loop: length };
  }
  const asset = ctx.store.project.assets[want.song.slice(2)];
  const s = await listen(ctx, asset, signal);
  const grid = cutGrid(s.beats);
  const pick = (seconds) => {
    const from = bestStart(grid, s.levels, s.hop, seconds);
    const part = grid.slice(from).filter((b) => b - grid[from] <= seconds + 0.05);
    return { ...planMontage(plays, part), song: asset, songAt: part[0] || 0, loop: 0 };
  };
  const plan = pick(Math.min(want.length, s.length));
  // Few kills make a short montage: use the loudest part of that length instead.
  const short = plan.clips.length ? pick(plan.clips.at(-1).end + 1) : plan;
  return short.used.length === plan.used.length ? short : plan;
}

function build(ctx, want, plan) {
  const { store } = ctx;
  if (!plan.clips.length) {
    toast('The plays are longer than the montage. Choose a longer one.', { kind: 'info' });
    return;
  }
  const first = store.project.assets[plan.clips[0].asset];
  const id = ctx.timelines.create({ name: 'Montage' });
  if (!id) return;
  store.update('Montage', (p) => {
    Object.assign(p.settings, { width: first.width, height: first.height, ratio: 'original', fps: first.fps > 45 ? 60 : 30 });
    const track = mainTrack(p);
    const kills = [];
    for (const c of plan.clips) {
      const start = Math.round(c.start * US);
      const duration = Math.round(c.end * US) - start;
      const speed = Math.max(0.1, Math.min(10, ((c.to - c.from) * US) / duration));
      const clip = makeClip('video', { assetId: c.asset, name: p.assets[c.asset].name, start, duration, in: Math.round(c.from * US), speed, volume: want.game, muted: !want.game, ...(speed < 0.85 ? { smoothSlow: 'flow' } : {}) });
      track.clips.push(clip);
      if (c.kill) kills.push(clip);
    }
    if (want.shape !== 'same') makeVertical(p, want.shape, hudFor());
    if (want.punch) for (const c of kills) {
      const { scale } = c.transform;
      setKey(c.keyframes, 'scale', 0, scale * PUNCH, 'easeOut');
      setKey(c.keyframes, 'scale', Math.min(c.duration, 0.35 * US), scale, 'linear');
    }
    const end = track.clips.at(-1).start + track.clips.at(-1).duration;
    const music = addTrack(p, 'audio');
    const step = plan.loop ? Math.round(plan.loop * US) : end;
    for (let t = 0; t < end; t += step) {
      const duration = Math.min(step, end - t);
      music.clips.push(makeClip('audio', { assetId: plan.song.id, name: plan.song.name, start: t, duration, in: Math.round(plan.songAt * US), fadeOut: t + duration >= end ? Math.min(duration, 0.8 * US) : 0 }));
    }
  });
  store.seek(0);
  const n = plan.used.reduce((a, x) => a + x.kills.length, 0);
  toast(`${n} kill${n === 1 ? '' : 's'} on the beat. Everything can still be changed.`, { kind: 'success', duration: 12_000, action: { label: 'Play', onClick: () => ctx.player?.play() } });
  announce('Montage made');
}
