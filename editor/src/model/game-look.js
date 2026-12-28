/** Game look: more contrast and color for recordings that look washed out, on every video of the timeline at once. */
export const GAME_LOOK = { contrast: 12, vibrance: 25, blacks: -5, clarity: 10 };
export const GAME_SHARP = 30;

const videos = (project) => project.tracks.filter((t) => !t.locked).flatMap((t) => t.clips.filter((c) => c.type === 'video'));
const looks = (clip) => Object.entries(GAME_LOOK).every(([k, v]) => clip.adjust?.[k] === v);

export function hasGameLook(project) {
  const list = videos(project);
  return list.length > 0 && list.every(looks);
}

/** Sliders already moved by hand are left as they are. Returns how many clips changed. */
export function addGameLook(project) {
  const list = videos(project).filter((c) => !looks(c));
  for (const c of list) {
    c.adjust ||= {};
    for (const [k, v] of Object.entries(GAME_LOOK)) if (!c.adjust[k]) c.adjust[k] = v;
    c.enhance ||= { on: true, strength: GAME_SHARP };
  }
  return list.length;
}

export function removeGameLook(project) {
  for (const c of videos(project)) {
    for (const [k, v] of Object.entries(GAME_LOOK)) if (c.adjust?.[k] === v) c.adjust[k] = 0;
    if (c.enhance?.strength === GAME_SHARP) delete c.enhance;
  }
}
