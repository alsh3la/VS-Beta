/**
 * The sound track that plays: the first one, as media elements do.
 * (Mediabunny's primary track can be a later one with a higher bitrate, so
 * the export would not sound like the preview.)
 */
export async function mainAudioTrack(input) {
  const all = typeof input.getAudioTracks === 'function' ? await input.getAudioTracks() : [];
  return all.length > 1 ? all[0] : input.getPrimaryAudioTrack();
}
