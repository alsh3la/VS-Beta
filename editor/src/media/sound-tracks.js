/**
 * Videos with several sound tracks: the NVIDIA overlay ("separate both
 * tracks") and OBS keep the microphone beside the game's sound. Players and
 * this editor play the first track; the others become sounds of their own,
 * copied out as they are (nothing is encoded again).
 */
import { Input, Output, BlobSource, BufferTarget, Mp4OutputFormat, EncodedPacketSink, EncodedAudioPacketSource, ALL_FORMATS } from 'mediabunny';

const COPIES = new Set(['aac', 'mp3', 'opus', 'flac']);
/** "Valorant 2026.12.28 - 07.10.22.03.DVR.mp4" */
export const isNvidiaClip = (name) => / \d{4}\.\d{2}\.\d{2} - \d{2}\.\d{2}\.\d{2}\.\d+(\.DVR)?\.mp4$/i.test(name || '');

/** File name for a video's extra sound track n (1 is the first extra one) of count. */
export function soundName(videoName, n, count, trackName) {
  const base = String(videoName || 'Video').replace(/\.[a-z0-9]{1,5}$/i, '');
  const what = trackName || (count === 1 && isNvidiaClip(videoName) ? 'Microphone' : `Sound ${n + 1}`);
  return `${base.slice(0, 200)} - ${what.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 40)}.m4a`;
}

/** The sound tracks after the first, as audio files. skipped counts tracks in formats that can't be copied. */
export async function extraSounds(file, { signal } = {}) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const extra = (await input.getAudioTracks()).slice(1);
    const files = [];
    let skipped = 0;
    for (const [i, track] of extra.entries()) {
      const codec = track.codec;
      const config = COPIES.has(codec) ? await track.getDecoderConfig() : null;
      if (!config) {
        skipped++;
        continue;
      }
      const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
      try {
        const source = new EncodedAudioPacketSource(codec);
        output.addAudioTrack(source);
        await output.start();
        let any = false;
        for await (const packet of new EncodedPacketSink(track).packets()) {
          signal?.throwIfAborted();
          // Encoders put a little lead-in before zero; what is before the picture is never heard.
          if (packet.timestamp < 0) continue;
          await source.add(packet, any ? undefined : { decoderConfig: config });
          any = true;
        }
        if (!any) {
          await output.cancel();
          continue;
        }
        source.close();
        await output.finalize();
      } catch (err) {
        if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
        throw err;
      }
      files.push(new File([output.target.buffer], soundName(file.name, i + 1, extra.length, track.name), { type: 'audio/mp4' }));
    }
    return { files, skipped };
  } finally {
    input.dispose();
  }
}
