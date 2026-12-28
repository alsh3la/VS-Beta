/**
 * Looks (Windows app): the finished video gets a last pass by FFmpeg. The
 * editor makes it at a high bitrate first, so encoding it twice costs nothing
 * that shows.
 */
export const LOOKS = [
  { id: 'none', label: 'As it is', hint: '' },
  { id: 'crisp', label: 'Crisp', hint: 'A little sharper where it helps. The best in tests on a Call of Duty recording.' },
  { id: 'ai', label: 'AI sharp (graphics card)', hint: 'A small neural network draws edges again. Slower.' },
  { id: 'clean', label: 'Clean and crisp', hint: 'Softens blocks and noise first, then sharpens.' },
  { id: 'smooth', label: 'Smooth', hint: 'Takes more blocks and noise away. Softer.' },
];
export const COMPARE_SECONDS = 10;

/** Only for files FFmpeg writes with the card's encoder; fitting a file size counts its own bytes. */
export const canFinish = (s) => (s.format === 'mp4' || s.format === 'mov') && (s.codec === 'avc' || s.codec === 'hevc') && s.bitrate !== 'size';

/** The first pass's bitrate for a last one of mbps. */
export const firstPass = (mbps) => Math.round(Math.min(200, Math.max(60, mbps * 3)));
