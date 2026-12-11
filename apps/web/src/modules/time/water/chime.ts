/**
 * A soft two-note chime, synthesised rather than shipped as an audio file: two short sine notes are
 * a few lines of Web Audio, and a file would be a download for no gain.
 *
 * Browsers refuse audio until the person has interacted with the page; a reminder arriving after
 * half an hour of work will almost always be past that, and when it is not, the chime is silently
 * skipped — the reminder itself still shows.
 */
type AudioCtor = typeof AudioContext;

export function playChime(): void {
  const Ctor: AudioCtor | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
  if (!Ctor) return;
  let ctx: AudioContext;
  try {
    ctx = new Ctor();
  } catch {
    return;
  }
  const start = ctx.currentTime + 0.02;
  // E6 then A6: rising, bright, short.
  for (const [hz, offset] of [
    [1318.5, 0],
    [1760, 0.16],
  ] as const) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = hz;
    const t = start + offset;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.12, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.6);
  }
  window.setTimeout(() => void ctx.close().catch(() => undefined), 1_200);
}
