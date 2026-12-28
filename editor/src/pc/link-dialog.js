/** Import from a link: the app downloads the video, then it joins the project's media. */
import { h, announce } from '../lib/dom.js';
import { icon } from '../lib/icons.js';
import { openDialog, toast } from '../ui/dialog.js';
import { prefs, setPref } from '../ui/prefs.js';
import * as bridge from './bridge.js';
import '../styles/pc.css';

const QUALITY = [['1080', 'Up to 1080p'], ['720', 'Up to 720p'], ['best', 'Best available'], ['audio', 'Sound only']];

export function openLinkDialog(ctx, { api = bridge, getFolder = () => null } = {}) {
  const input = h('input.input', { type: 'url', id: 'pc-link', placeholder: 'https://', autocomplete: 'off', spellcheck: false });
  const quality = h('select.select', { id: 'pc-link-quality' }, QUALITY.map(([v, l]) => h('option', { value: v }, l)));
  quality.value = QUALITY.some(([v]) => v === prefs().linkQuality) ? prefs().linkQuality : '1080';
  const status = h('p.asset-hint', { role: 'status' }, bridge.pc?.tools === false ? 'The first link also downloads yt-dlp, FFmpeg and Deno (about 280 MB, once).' : '');
  const bar = h('span');
  const track = h('div.progress', { role: 'progressbar', 'aria-label': 'Download', 'aria-valuemin': '0', 'aria-valuemax': '100', hidden: true }, bar);
  const cancel = h('button.btn', { type: 'button' }, 'Cancel');
  const go = h('button.btn.primary', { type: 'submit', form: 'pc-link-form' }, icon('download', 16), 'Import');
  const form = h('form#pc-link-form.prefs', { novalidate: true },
    h('div.pref-row', h('label.pref-label', { for: 'pc-link' }, 'Link'), input),
    h('div.pref-row', h('label.pref-label', { for: 'pc-link-quality' }, 'Quality'), h('span.pref-ctl', quality)),
    status, track);
  let ac = null;
  const d = openDialog({ title: 'Import from a link', body: form, actions: [cancel, go], className: 'pc-link-dialog', closeOnBackdrop: false, onClose: () => ac?.abort() });
  cancel.addEventListener('click', () => d.close());
  const show = (f, text) => {
    const pct = Math.round(f * 100);
    track.hidden = false;
    bar.style.width = `${pct}%`;
    track.setAttribute('aria-valuenow', String(pct));
    if (status.textContent !== text) status.textContent = text;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (ac) return;
    const url = input.value.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      status.textContent = 'Paste a full link that starts with https://';
      input.focus();
      return;
    }
    setPref('linkQuality', quality.value);
    ac = new AbortController();
    const { signal } = ac;
    go.disabled = input.disabled = quality.disabled = true;
    show(0, 'Reading the link...');
    try {
      const { file, clear } = await api.downloadLink(url, {
        quality: quality.value,
        signal,
        onProgress: (p) => show(p.progress, p.state === 'tools' ? `${p.text}...` : p.state === 'downloading' ? `Downloading... ${Math.round(p.progress * 100)}%` : 'Reading the link...'),
      });
      show(1, 'Adding it to your media...');
      const [asset] = await ctx.actions.importFiles([file], { folder: getFolder(), signal });
      if (asset) await ctx.library.uploads.get(asset.hash)?.catch(() => {});
      clear();
      if (asset) {
        toast(`${asset.name} added to media.`, { kind: 'success', action: { label: 'Add to timeline', onClick: () => ctx.actions.addAsset(asset) } });
        announce(`${asset.name} added to media`);
      }
      d.close();
    } catch (err) {
      if (signal.aborted) return;
      status.textContent = err?.message || "Couldn't download this link.";
      track.hidden = true;
      go.disabled = input.disabled = quality.disabled = false;
      input.focus();
      input.select();
    } finally {
      ac = null;
    }
  });
  input.focus();
  return d;
}
