/**
 * Save clips instantly (Windows app): the part of the file each selected
 * video clip plays is copied into the exports folder without encoding the
 * picture again.
 */
import { h, announce } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { US, clock } from '../lib/time.js';
import * as T from '../model/timeline.js';
import { sourceSpan } from '../model/speed-curve.js';
import { openDialog, toast } from '../ui/dialog.js';
import { switchButton } from './new-files.js';
import * as bridge from './bridge.js';
import '../styles/pc.css';

/** The selected video clips that play part of a file, in time order. */
export function cuttable(store) {
  return [...store.selection].map((id) => T.findClip(store.project, id)?.clip)
    .filter((c) => c?.type === 'video' && !c.freeze && store.project.assets[c.assetId])
    .sort((a, b) => a.start - b.start);
}

/** What the clip looks like on the timeline that a plain copy of the file won't show. */
export function leftOut(clip) {
  const t = clip.transform || {};
  const adjusted = Object.values(clip.adjust || {}).some((v) => typeof v === 'number' && v !== 0);
  return [
    clip.speed !== 1 || clip.speedCurve ? 'speed' : null,
    clip.effects?.length || clip.filter || adjusted || clip.cutout || clip.stylize ? 'effects and color' : null,
    (t.scale ?? 1) !== 1 || t.x || t.y || t.rotation || Object.values(clip.crop || {}).some(Boolean) ? 'crop and position' : null,
    clip.muted || (clip.volume ?? 1) !== 1 ? 'volume' : null,
  ].filter(Boolean);
}

export function openQuickCut(ctx, { api = bridge } = {}) {
  const { store, library } = ctx;
  const clips = cuttable(store);
  if (!clips.length) {
    toast('Select a video clip first. Trim it to the part you want, then save it.', { kind: 'info' });
    return null;
  }
  const { assets } = store.project;
  const total = clips.reduce((n, c) => n + sourceSpan(c), 0);
  const left = [...new Set(clips.flatMap(leftOut))];
  const several = clips.some((c) => assets[c.assetId].sounds?.length);
  let mix = true;
  const status = h('p.asset-hint', { role: 'status' }, api.pc?.ffmpeg === false ? 'The first time also downloads FFmpeg (about 200 MB, once).' : '');
  const go = h('button.btn.primary', { type: 'button' }, icon('scissors', 16), 'Save');
  const cancel = h('button.btn', { type: 'button' }, 'Cancel');
  const ac = new AbortController();
  const d = openDialog({
    title: 'Save clip instantly',
    body: h('div.prefs',
      h('p.dialog-text', `${clips.length === 1 ? assets[clips[0].assetId].name : `${clips.length} clips`}, ${clock(total)}. Copied from the original file at full quality, so it takes seconds.`),
      h('p.dialog-text', 'It can begin a little early: a copy starts where the recording has a full picture.'),
      left.length ? h('p.dialog-text', `Saved as it was recorded, without your changes to: ${left.join(', ')}. Use Export to keep them.`) : null,
      several ? h('div.pref-row', h('span.pref-label', 'Mix the sound tracks into one', h('span.pref-hint', 'Discord and most players only play the first track.')), h('span.pref-ctl', switchButton('Mix the sound tracks into one', mix, (on) => (mix = on)))) : null,
      status),
    actions: [cancel, go],
    className: 'small',
    closeOnBackdrop: false,
    onClose: () => ac.abort(),
  });
  cancel.addEventListener('click', () => d.close());
  go.addEventListener('click', async () => {
    go.disabled = true;
    const saved = [];
    let early = 0;
    try {
      for (const [i, clip] of clips.entries()) {
        const asset = assets[clip.assetId];
        // The app reads the file from the projects folder.
        await library.uploads.get(asset.hash);
        const which = clips.length > 1 ? ` ${i + 1} of ${clips.length}` : '';
        const base = asset.name.replace(/\.[a-z0-9]{1,5}$/i, '');
        const job = await api.cutClip({
          media: library.mediaPath(asset),
          name: `${base} ${clips.length > 1 ? `cut ${i + 1}` : 'cut'}`,
          from: clip.in / US,
          to: (clip.in + sourceSpan(clip)) / US,
          mix: mix && Boolean(asset.sounds?.length),
        }, { signal: ac.signal, onProgress: (p) => (status.textContent = p.state === 'tools' ? `${p.text}... ${Math.round(p.progress * 100)}%` : `Saving${which}...`) });
        saved.push(job.name);
        early = Math.max(early, job.early || 0);
      }
      toast(`${saved.length === 1 ? saved[0] : `${saved.length} clips`} saved${early > 0.1 ? `, starting ${early.toFixed(1)} s early` : ''}.`, {
        kind: 'success', duration: 12_000, action: { label: 'Show in folder', onClick: () => api.showExport(saved[0]).catch((err) => toast(err.message, { kind: 'error' })) },
      });
      announce('Clip saved');
      d.close();
    } catch (err) {
      if (ac.signal.aborted) return;
      status.textContent = err?.message || "The clip couldn't be saved.";
      go.disabled = false;
    }
  });
  return d;
}
