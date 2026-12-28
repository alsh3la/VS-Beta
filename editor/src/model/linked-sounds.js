/**
 * Extra sound tracks that stay with their video clip.
 *
 * A video clip lists them in clip.sounds = [{ asset, of, clip, host }]: the
 * audio asset, the video asset they belong to, and the audio clip playing it
 * for this clip (host is this clip's own id: a copied or split clip still
 * carries the id it came from, which is how it is known to need its own).
 * That audio clip points back with clip.follows.
 *
 * syncSounds() runs after every edit (EditorStore.update), so trims, splits,
 * speed changes, moves, copies and deletes of the video need no code of
 * their own. An audio clip keeps its volume, effects and mute.
 */
import { uid } from '../lib/ids.js';
import { makeClip } from './project.js';
import { shiftKeyframes } from './keyframes.js';

const idOk = (v) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);

/** Validate clip.sounds from a project file. */
export function normalizeSounds(raw) {
  const out = (Array.isArray(raw) ? raw : []).filter((s) => s && idOk(s.asset) && idOk(s.of)).slice(0, 8)
    .map((s) => ({ asset: s.asset, of: s.of, ...(idOk(s.clip) && idOk(s.host) ? { clip: s.clip, host: s.host } : {}) }));
  return out.length ? out : null;
}

/** clip.sounds for a new clip of a video asset. */
export function soundsFor(asset, assets) {
  const list = (asset?.sounds || []).filter((id) => assets[id]).map((id) => ({ asset: id, of: asset.id }));
  return list.length ? { sounds: list } : {};
}

const TIMING = ['start', 'duration', 'in', 'speed'];

/** Make every extra sound match its video clip. Returns whether anything changed. */
export function syncSounds(project, { place }) {
  const clips = new Map();
  let any = false;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      clips.set(clip.id, { clip, track });
      if (clip.sounds || clip.follows) any = true;
    }
  }
  if (!any) return false;
  let changed = false;
  const claimed = new Set();
  const hosts = [...clips.values()].map((x) => x.clip).filter((c) => c.sounds);
  for (const host of hosts) {
    // A still, a reversed copy or another file: these sounds are not its own any more.
    const keep = host.freeze ? [] : host.sounds.filter((s) => s.of === host.assetId && project.assets[s.asset]);
    if (keep.length !== host.sounds.length) changed = true;
    host.sounds = keep;
    for (const s of keep) if (s.host === host.id && clips.get(s.clip)?.clip.follows === host.id) claimed.add(s.clip);
  }
  const pairs = [];
  const fresh = [];
  for (const host of hosts) {
    host.sounds = host.sounds.filter((s) => {
      const own = s.host === host.id;
      if (own && claimed.has(s.clip)) {
        pairs.push([host, clips.get(s.clip).clip]);
        return true;
      }
      changed = true;
      // It was there and is gone: the person deleted this sound.
      if (own) return false;
      // Copied together with the video, or else a copy of the one it came from.
      let clip = [...clips.values()].map((x) => x.clip).find((c) => c.follows && !claimed.has(c.id) && c.assetId === s.asset && Math.abs(c.start - host.start) < 2);
      if (!clip) {
        const from = clips.get(s.clip)?.clip;
        clip = from?.assetId === s.asset
          ? { ...structuredClone(from), id: uid('c') }
          : makeClip('audio', { assetId: s.asset, name: project.assets[s.asset].name, in: host.in });
        delete clip.group;
        fresh.push(clip);
      }
      claimed.add(clip.id);
      clip.follows = host.id;
      s.clip = clip.id;
      s.host = host.id;
      pairs.push([host, clip]);
      return true;
    });
    if (!host.sounds.length) delete host.sounds;
  }
  for (const [host, clip] of pairs) {
    if (clip.keyframes?.volume && (clip.in !== host.in || clip.duration !== host.duration)) {
      clip.keyframes = shiftKeyframes(clip.keyframes, -Math.round((host.in - clip.in) / (clip.speed || 1)), host.duration);
    }
    for (const key of TIMING) {
      if (clip[key] === host[key]) continue;
      clip[key] = host[key];
      changed = true;
    }
    if (JSON.stringify(clip.speedCurve) !== JSON.stringify(host.speedCurve)) {
      if (host.speedCurve) clip.speedCurve = structuredClone(host.speedCurve);
      else delete clip.speedCurve;
      changed = true;
    }
    if (Boolean(clip.disabled) !== Boolean(host.disabled)) {
      if (host.disabled) clip.disabled = true;
      else delete clip.disabled;
      changed = true;
    }
  }
  for (const track of project.tracks) {
    const left = track.clips.filter((c) => !c.follows || claimed.has(c.id));
    if (left.length !== track.clips.length) {
      track.clips = left;
      changed = true;
    }
    if (track.kind === 'audio') track.clips.sort((a, b) => a.start - b.start);
  }
  for (const clip of fresh) place(clip);
  return changed;
}

/** ids plus the extra sounds of the video clips among them. */
export function withSounds(project, ids) {
  const set = new Set(ids);
  for (const t of project.tracks) for (const c of t.clips) if (c.follows && set.has(c.follows)) set.add(c.id);
  return [...set];
}

/** Let the extra sounds of these clips (or the videos of these sounds) go their own way. */
export function unlinkSounds(project, ids) {
  const set = new Set(ids);
  const all = project.tracks.flatMap((t) => t.clips);
  const hosts = new Set(all.filter((c) => (c.sounds && set.has(c.id))).map((c) => c.id));
  for (const c of all) if (c.follows && set.has(c.id)) hosts.add(c.follows);
  let n = 0;
  for (const c of all) {
    if (hosts.has(c.id)) delete c.sounds;
    if (c.follows && hosts.has(c.follows)) {
      delete c.follows;
      n++;
    }
  }
  return n;
}
