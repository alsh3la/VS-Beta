/** Edit › Game look: puts it on every video, or takes it off again when all have it. */
import { toast } from './dialog.js';
import { addGameLook, hasGameLook, removeGameLook } from '../model/game-look.js';

export function toggleGameLook({ store }) {
  if (hasGameLook(store.project)) {
    store.update('Remove game look', removeGameLook);
    toast('Game look removed.', { kind: 'info' });
    return;
  }
  let n = 0;
  store.update('Game look', (p) => {
    n = addGameLook(p);
  });
  if (n) toast(`Game look added to ${n} video${n === 1 ? '' : 's'}. Fine-tune it under Color.`, { kind: 'success' });
  else toast('Add a video to the timeline first.', { kind: 'info' });
}
