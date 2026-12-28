import { describe, it, expect } from 'vitest';
import { EditorStore } from '../src/model/store.js';
import { createProject, makeClip, normalizeProject } from '../src/model/project.js';
import * as T from '../src/model/timeline.js';
import { soundsFor, unlinkSounds, withSounds } from '../src/model/linked-sounds.js';
import { createCompound } from '../src/model/compound.js';
import { soundName, isNvidiaClip } from '../src/media/sound-tracks.js';
import { mainAudioTrack } from '../src/media/main-audio.js';
import { leftOut } from '../src/pc/quick-cut.js';

const S = 1e6;
const CLIP = 'Valorant 2026.12.28 - 07.10.22.03.DVR.mp4';
function setup() {
  const p = createProject({ name: 'P' });
  p.assets.v = { id: 'v', kind: 'video', name: CLIP, hash: 'aa', ext: 'mp4', duration: 60 * S, hasAudio: true, hasVideo: true, sounds: ['m'] };
  p.assets.m = { id: 'm', kind: 'audio', name: 'Mic', hash: 'bb', ext: 'm4a', duration: 60 * S, hasAudio: true };
  const store = new EditorStore(p);
  const clip = makeClip('video', { assetId: 'v', duration: 60 * S, ...soundsFor(p.assets.v, p.assets) });
  store.update('Add', (x) => void T.addClip(x, clip, { main: true }));
  const videos = () => store.project.tracks.filter((t) => t.kind !== 'audio').flatMap((t) => t.clips).sort((a, b) => a.start - b.start);
  const mics = () => store.project.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips).sort((a, b) => a.start - b.start);
  const inStep = () => {
    const v = videos().filter((c) => c.sounds);
    const m = mics();
    expect(m.map((c) => [c.follows, c.start, c.duration, c.in, c.speed])).toEqual(v.map((c) => [c.id, c.start, c.duration, c.in, c.speed]));
  };
  return { store, videos, mics, inStep };
}

describe('extra sound tracks', () => {
  it('come with the video and follow trims, splits, speed and deletes', () => {
    const { store, videos, mics, inStep } = setup();
    expect(mics().length).toBe(1);
    inStep();
    store.update('Trim', (p) => T.trimClip(p, videos()[0].id, 'start', 10 * S, { ripple: true }));
    expect(mics()[0].in).toBe(10 * S);
    inStep();
    store.update('Volume', (p) => void (T.findClip(p, mics()[0].id).clip.volume = 0.3));
    store.update('Split', (p) => Boolean(T.splitClip(p, videos()[0].id, 20 * S)));
    expect(videos().length).toBe(2);
    expect(mics().map((c) => c.volume)).toEqual([0.3, 0.3]);
    inStep();
    store.update('Split all', (p) => void T.splitAt(p, 5 * S));
    expect(videos().length).toBe(3);
    inStep();
    store.update('Speed', (p) => T.setSpeed(p, videos()[1].id, 2, { ripple: true }));
    inStep();
    store.update('Delete', (p) => void T.deleteClips(p, [videos()[0].id], { ripple: true }));
    expect(mics().length).toBe(2);
    inStep();
    store.update('Range', (p) => void T.removeRange(p, 2 * S, 4 * S));
    inStep();
    store.undo(5);
    inStep();
    expect(videos().length).toBe(1);
  });
  it('are copied with the video, together or alone', () => {
    const { store, videos, mics, inStep } = setup();
    store.update('Trim', (p) => T.trimClip(p, videos()[0].id, 'end', 10 * S));
    const both = structuredClone([videos()[0], mics()[0]]);
    store.update('Paste', (p) => void T.pasteClips(p, both, 20 * S));
    expect(mics().length).toBe(2);
    inStep();
    store.update('Duplicate', (p) => void T.duplicateClip(p, videos()[0].id));
    expect(videos().length).toBe(3);
    expect(mics().length).toBe(3);
    inStep();
  });
  it('stay deleted, and go free when unlinked', () => {
    const a = setup();
    a.store.update('Delete', (p) => void T.deleteClips(p, [a.mics()[0].id]));
    a.store.update('Trim', (p) => T.trimClip(p, a.videos()[0].id, 'end', 10 * S));
    expect(a.mics()).toEqual([]);
    expect(a.videos()[0].sounds).toBeUndefined();
    const b = setup();
    b.store.update('Unlink', (p) => unlinkSounds(p, [b.mics()[0].id]) > 0);
    b.store.update('Trim', (p) => T.trimClip(p, b.videos()[0].id, 'end', 10 * S));
    expect(b.mics()[0].duration).toBe(60 * S);
  });
  it('go into a compound clip, and survive saving', () => {
    const { store, videos, mics, inStep } = setup();
    const copy = normalizeProject(JSON.parse(JSON.stringify(store.project)));
    expect(copy.assets.v.sounds).toEqual(['m']);
    expect(T.mainTrack(copy).clips[0].sounds).toEqual(videos()[0].sounds);
    const again = new EditorStore(copy);
    again.update('Trim', (p) => T.trimClip(p, videos()[0].id, 'end', 10 * S));
    expect(again.project.tracks.flatMap((t) => t.clips).map((c) => c.duration)).toEqual([10 * S, 10 * S]);
    inStep();
    let made;
    store.update('Compound', (p) => void (made = createCompound(p, withSounds(p, [videos()[0].id]), {})));
    expect(made).toBeTruthy();
    expect(mics()).toEqual([]);
    expect(videos()[0].sequence.tracks.flatMap((t) => t.clips).length).toBe(2);
  });
  it('volume keys stay on the same words', () => {
    const { store, videos, mics } = setup();
    store.update('Keys', (p) => void (T.findClip(p, mics()[0].id).clip.keyframes = { volume: [{ t: 0, v: 1 }, { t: 30 * S, v: 0.2 }] }));
    store.update('Trim', (p) => T.trimClip(p, videos()[0].id, 'start', 10 * S, { ripple: true }));
    expect(mics()[0].keyframes.volume.find((k) => k.v === 0.2).t).toBe(20 * S);
  });
});

it('names the microphone of NVIDIA clips', () => {
  expect(isNvidiaClip(CLIP)).toBe(true);
  expect(isNvidiaClip('holiday.mp4')).toBe(false);
  expect(soundName(CLIP, 1, 1)).toBe('Valorant 2026.12.28 - 07.10.22.03.DVR - Microphone.m4a');
  expect(soundName('obs.mkv', 2, 3)).toBe('obs - Sound 3.m4a');
  expect(soundName('obs.mkv', 1, 3, 'Discord')).toBe('obs - Discord.m4a');
});

it('plays the first sound track, not the one with the most bits', async () => {
  expect(await mainAudioTrack({ getAudioTracks: async () => ['game', 'mic'], getPrimaryAudioTrack: async () => 'mic' })).toBe('game');
  expect(await mainAudioTrack({ getPrimaryAudioTrack: async () => 'only' })).toBe('only');
});

it('an instant cut says what it leaves out', () => {
  const clip = makeClip('video', { assetId: 'v' });
  expect(leftOut(clip)).toEqual([]);
  expect(leftOut({ ...clip, speed: 2, muted: true })).toEqual(['speed', 'volume']);
});
