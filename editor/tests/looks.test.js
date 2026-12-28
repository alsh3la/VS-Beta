import { describe, it, expect, vi } from 'vitest';
import { canFinish, firstPass } from '../src/pc/finish.js';
import { exportWithLook } from '../src/ui/export-dialog.js';

const settings = { name: 'My: ace', format: 'mp4', codec: 'avc', resolution: 1080, fps: 60, bitrate: 'custom', customMbps: 20, look: 'crisp' };
const project = { name: 'x', settings: { width: 1080, height: 1920 } };

describe('looks', () => {
  it('are for MP4 and MOV with H.264 or HEVC', () => {
    expect(canFinish(settings)).toBe(true);
    expect([{ format: 'webm' }, { codec: 'av1' }, { bitrate: 'size' }].some((x) => canFinish({ ...settings, ...x }))).toBe(false);
    expect([firstPass(8), firstPass(30), firstPass(150)]).toEqual([60, 90, 200]);
  });
  it('export at a high bitrate first and hand over the wanted one', async () => {
    const release = vi.fn();
    const run = vi.fn(async (_p, _l, _s, o) => (o.onProgress({ fraction: 1, done: 5, total: 5 }), { kind: 'video', blob: 'B', release, duration: 2_500_000, elapsed: 1, width: 1080, height: 1920 }));
    const finish = vi.fn(async (_b, _q, o) => (o.onProgress({ state: 'finishing', progress: 0.5 }), { name: 'My- ace.mp4', size: 9 }));
    const seen = [];
    const r = await exportWithLook(project, {}, settings, { onProgress: (p) => seen.push(p.fraction) }, { run, finish });
    expect(run.mock.calls[0][2]).toMatchObject({ bitrate: 'custom', customMbps: 60 });
    expect(finish.mock.calls[0].slice(0, 2)).toEqual(['B', { name: expect.stringMatching(/ace\.mp4$/), look: 'crisp', codec: 'avc', mbps: 20, seconds: 2.5 }]);
    expect(seen).toEqual([0.6, 0.8]);
    expect(release).toHaveBeenCalled();
    expect(r).toMatchObject({ saved: { name: 'My- ace.mp4', size: 9 }, fileName: 'My- ace.mp4', folder: false });
  });
  it('clean up when the last pass fails', async () => {
    const release = vi.fn();
    const run = async () => ({ blob: 'B', release, duration: 1, elapsed: 1 });
    await expect(exportWithLook(project, {}, settings, {}, { run, finish: async () => { throw new Error('no card'); } })).rejects.toThrow('no card');
    expect(release).toHaveBeenCalled();
  });
});
