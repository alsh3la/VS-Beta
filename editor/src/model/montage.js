/**
 * A montage cut to a song: every kill lands on a beat. Pure planning; times
 * are seconds. ui/montage-dialog.js finds the kills and the beats.
 */

/** Beats far enough apart to cut on: every other one of a fast song. */
export function cutGrid(beats, gap = 0.42) {
  const out = [];
  for (const b of beats) if (!out.length || b - out.at(-1) >= gap) out.push(b);
  return out;
}

/** Where in the grid to begin so the loudest stretch of the song is used. levels: dB per hop seconds. */
export function bestStart(grid, levels, hop, length) {
  let best = 0;
  let top = -Infinity;
  const power = levels.map((v) => 10 ** (v / 10));
  for (let i = 0; i < grid.length; i += 4) {
    if (grid[i] + length > grid.at(-1) + 0.01 && i) break;
    let sum = 0;
    let n = 0;
    for (let k = Math.floor(grid[i] / hop); k < (grid[i] + length) / hop && k < power.length; k++, n++) sum += power[k];
    if (n && sum / n > top * 1.02) {
      top = sum / n;
      best = i;
    }
  }
  return best;
}

const LEAST = 0.35; // of a beat: closer kills share it
const LONGEST = 6; // beats between two kills before the wait is cut out

/** One play in whole beats: [{ from, to (in the recording), beats, kill (begins on a kill) }]. */
export function playPieces(play, beat) {
  const kills = play.kills.filter((k, i, all) => !i || k - all[i - 1] >= LEAST * beat);
  const before = Math.max(1, Math.round(1.3 / beat));
  const after = Math.max(1, Math.round(1.1 / beat));
  const out = [];
  const lead = (k, floor) => {
    const n = Math.min(before, Math.floor((k - floor) / beat));
    if (n > 0) out.push({ from: k - n * beat, to: k, beats: n, kill: false });
  };
  lead(kills[0], 0);
  kills.forEach((k, i) => {
    const next = kills[i + 1];
    const tail = Math.min(after, Math.floor((play.length - k) / beat));
    if (next === undefined) {
      if (tail > 0) out.push({ from: k, to: k + tail * beat, beats: tail, kill: true });
    } else if (next - k > LONGEST * beat) {
      out.push({ from: k, to: k + tail * beat, beats: tail, kill: true });
      lead(next, k + tail * beat);
    } else out.push({ from: k, to: next, beats: Math.max(1, Math.round((next - k) / beat)), kill: true });
  });
  return out;
}

/** The second best opens, the best closes, and it builds up in between. */
export function arrange(plays) {
  if (plays.length < 3) return [...plays].reverse();
  const [best, second, ...rest] = plays;
  return [second, ...rest.reverse(), best];
}

/**
 * plays: [{ asset, kills, length }] (length: the recording's). grid: beats
 * of the song from where it begins. Returns { clips: [{ asset, from, to,
 * start, end, kill }], used }: the best plays that fit.
 */
export function planMontage(plays, grid) {
  if (grid.length < 3) return { clips: [], used: [] };
  const beat = (grid.at(-1) - grid[0]) / (grid.length - 1);
  const ranked = [...plays].filter((p) => p.kills.length).sort((a, b) => b.kills.length - a.kills.length || (a.kills.at(-1) - a.kills[0]) - (b.kills.at(-1) - b.kills[0]));
  const used = [];
  let left = grid.length - 1;
  for (const play of ranked) {
    const pieces = playPieces(play, beat);
    const n = pieces.reduce((a, p) => a + p.beats, 0);
    if (!n || n > left) continue;
    left -= n;
    used.push({ ...play, pieces });
  }
  const clips = [];
  let at = 0;
  for (const play of arrange(used)) {
    for (const p of play.pieces) {
      clips.push({ asset: play.asset, from: p.from, to: p.to, start: grid[at] - grid[0], end: grid[at + p.beats] - grid[0], kill: p.kill });
      at += p.beats;
    }
  }
  return { clips, used };
}
