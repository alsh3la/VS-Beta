import { describe, it, expect, vi, afterEach } from 'vitest';
import { memoryBackend } from '../src/storage/backends.js';
import { bringBrowserProjects } from '../src/pc/bridge.js';
import { NewFiles } from '../src/pc/new-files.js';
import { exportHash } from '../src/pc/background-export.js';
import { loudMoments, rangesToCut, readLevels } from '../src/media/loud-moments.js';
import { fitSettings, exportFitted } from '../src/engine/fit-size.js';
import { DEFAULT_SETTINGS } from '../src/engine/exporter.js';
import { EditorStore } from '../src/model/store.js';
import { createProject } from '../src/model/project.js';
import { setPref } from '../src/ui/prefs.js';

const US = 1e6;
const flag = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
};

describe('projects from version 1', () => {
  it('come along once and never replace what the folder has', async () => {
    const from = memoryBackend({ 'projects/a.json': '{"n":"old"}', 'projects/b.json': '{}', 'media/x.mp4': new Blob(['12']), 'media/empty.mp4': new Blob([]) });
    const to = memoryBackend({ 'projects/a.json': '{"n":"new"}', 'index.json': '[]' });
    // The memory backend keeps JSON as text: hand it over as is.
    const once = flag();
    expect(await bringBrowserProjects(from, to, { flag: once })).toBe(1);
    expect(to.files.get('projects/a.json')).toBe('{"n":"new"}');
    expect(to.files.has('projects/b.json')).toBe(true);
    expect(to.files.has('media/x.mp4')).toBe(true);
    expect(to.files.has('media/empty.mp4')).toBe(false);
    expect(to.files.has('index.json')).toBe(false);
    expect(await bringBrowserProjects(from, to, { flag: once })).toBe(0);
  });
  it('are tried again after a failure', async () => {
    const from = memoryBackend({ 'projects/a.json': '{}' });
    const to = memoryBackend();
    const once = flag();
    to.failNext = 1;
    await expect(bringBrowserProjects(from, to, { flag: once })).rejects.toThrow();
    expect(await bringBrowserProjects(from, to, { flag: once })).toBe(1);
  });
});

describe('new files', () => {
  afterEach(() => setPref('pcAutoAdd', true));
  const item = (id, found, source = 'folder') => ({ id, name: `${id}.mp4`, size: 1, made: found, found, source, folder: 'D:\\Videos\\OBS' });
  function setup(items) {
    const store = new EditorStore(createProject({ name: 'P' }));
    const done = [];
    const imported = [];
    const api = {
      inbox: vi.fn(async () => ({ now: 100, items: items.filter((x) => !done.includes(x.id)) })),
      inboxFile: async (x) => new File(['x'], x.name),
      inboxDone: async (ids) => void done.push(...ids),
    };
    const ctx = {
      store,
      library: { uploads: new Map() },
      actions: { importFiles: async ([f], { folder }) => {
        if (f.name.startsWith('bad')) return [];
        imported.push([f.name, store.project.bins.find((b) => b.id === folder)?.name]);
        return [{ id: f.name, hash: f.name, name: f.name }];
      }, addAssets() {} },
    };
    return { files: new NewFiles(ctx, { api, every: 1e9 }), imported, done, items };
  }
  it('that arrive while a project is open are added, each to its own folder', async () => {
    const t = setup([item('before', 50)]);
    await vi.waitFor(() => expect(t.files.items.length).toBe(1));
    expect(t.imported).toEqual([]);
    t.items.push(item('rec', 200), item('photo', 201, 'grim'));
    await t.files.check();
    expect(t.imported).toEqual([['rec.mp4', 'OBS'], ['photo.mp4', 'From iPhone']]);
    expect(t.done).toEqual(['rec', 'photo']);
    expect(t.files.items.map((x) => x.id)).toEqual(['before']);
    t.files.dispose();
  });
  it('wait when adding is off, and one that fails is not tried over and over', async () => {
    const t = setup([]);
    await vi.waitFor(() => expect(t.files.opened).toBe(100));
    setPref('pcAutoAdd', false);
    t.items.push(item('bad', 200));
    await t.files.check();
    expect(t.files.tried.size).toBe(0);
    setPref('pcAutoAdd', true);
    await t.files.check();
    await t.files.check();
    expect(t.files.tried.has('bad')).toBe(true);
    expect(t.done).toEqual([]);
    t.files.dispose();
  });
});

describe('loud moments', () => {
  // Ten minutes at -30 dB (the second half 12 dB louder: music), with three shouts and one click.
  const levels = Float32Array.from({ length: 6000 }, (_, i) => (i < 3000 ? -30 : -18) + Math.sin(i) * 1.5);
  const shout = (sec, db, len = 15) => levels.fill(db, sec * 10, sec * 10 + len);
  shout(60, -8);
  shout(200, -12);
  shout(450, -2);
  levels[1200] = -14;
  it('are found against what is normal there', () => {
    const found = loudMoments(levels, { count: 10 });
    expect(found.map((m) => Math.round(m.time / 5) * 5)).toEqual([60, 200, 450]);
  });
  it('the loudest come first when there is a limit, in time order', () => {
    expect(loudMoments(levels, { count: 2 }).map((m) => Math.round(m.time / 5) * 5)).toEqual([60, 450]);
  });
  it('are none in steady or silent sound', () => {
    expect(loudMoments(new Float32Array(3000).fill(-20))).toEqual([]);
    expect(loudMoments(new Float32Array(3000).fill(-80))).toEqual([]);
    expect(loudMoments(new Float32Array(0))).toEqual([]);
  });
  it('levels keep their place across gaps', async () => {
    const chunk = (timestamp, v, n) => ({ timestamp, sampleRate: 1000, channels: [new Float32Array(n).fill(v)] });
    const source = { async *read() { yield chunk(5, 0.1, 1000); yield chunk(8, 1, 1000); } };
    const out = await readLevels(source, 5, 10);
    expect(out.length).toBe(50);
    expect(out[5]).toBeCloseTo(-20, 1);
    expect(out[20]).toBe(-80);
    expect(out[35]).toBeCloseTo(0, 1);
  });
  it('cutting keeps the time around each, joined when they touch', () => {
    expect(rangesToCut([20, 30, 90], 0, 100, 8, 4)).toEqual([{ start: 0, end: 12 }, { start: 34, end: 82 }, { start: 94, end: 100 }]);
    expect(rangesToCut([2, 99], 0, 100, 8, 4)).toEqual([{ start: 6, end: 91 }]);
  });
});

describe('fitting a file size', () => {
  const s = { ...DEFAULT_SETTINGS, bitrate: 'size', sizeMB: 10, fps: 60 };
  it('keeps a short clip big and makes a long one smaller', () => {
    const short = fitSettings(s, 5 * US);
    expect([short.resolution, short.fps]).toEqual([1080, 60]);
    const long = fitSettings(s, 120 * US);
    expect(long.resolution).toBeLessThan(1080);
    expect((long.customMbps * 1e6 + long.audioBps) * 120 / 8).toBeLessThan(10e6);
  });
  it('tries again while the file is too big, then says so', async () => {
    const sizes = [12e6, 10.4e6, 9.7e6];
    const rates = [];
    const run = async (p, l, x) => (rates.push(x.customMbps), { blob: { size: sizes[rates.length - 1] }, elapsed: 1, release() {} });
    const project = createProject({ name: 'P' });
    const r = await exportFitted(project, null, s, {}, { run, duration: 60 * US });
    expect(r.blob.size).toBe(9.7e6);
    expect(r.elapsed).toBe(3);
    expect(rates[1]).toBeLessThan(rates[0]);
    expect(rates[2]).toBeLessThan(rates[1]);
    await expect(exportFitted(project, null, s, {}, { run: async () => ({ blob: { size: 50e6 }, elapsed: 1 }), duration: 60 * US })).rejects.toThrow(/too long for 10 MB/);
  });
});

it('only a plain id opens an export window', () => {
  expect(exportHash('#export=xabc12')).toBe('xabc12');
  expect(exportHash('#export=../x')).toBe(null);
  expect(exportHash('#project=p1')).toBe(null);
});
