// Web Audio graph used by the offscreen document.
//
//   input ─┬─> gain (leveler) ─> safety limiter ─> speakers
//          └─> loudness weighting ─> analyser  (measurement only)
import { Leveler, rmsDb, dbToGain } from './leveler.js';

const TICK_MS = 50;

function configureLimiter(c, enabled) {
  // Pass-through when off; a brick-wall-ish limiter just below full scale when on.
  c.threshold.value = enabled ? -6 : 0;
  c.knee.value = 0;
  c.ratio.value = enabled ? 20 : 1;
  c.attack.value = 0.002;
  c.release.value = 0.2;
}

// `stream` is a MediaStream with an audio track. `onGainChange(gainDb)` is called
// whenever the applied gain changes by at least 1 dB.
export function createPipeline(stream, settings, { onGainChange = () => {}, ctx } = {}) {
  ctx ??= new AudioContext({ latencyHint: 'interactive' });
  const source = ctx.createMediaStreamSource(stream);

  // Measurement: rough approximation of K-weighting (what LUFS meters use), so
  // bass-heavy content isn't over-counted and voices register properly.
  const highpass = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 60 });
  const shelf = new BiquadFilterNode(ctx, { type: 'highshelf', frequency: 1500, gain: 4 });
  const analyser = new AnalyserNode(ctx, { fftSize: 4096 }); // ~85 ms window at 48 kHz
  source.connect(highpass).connect(shelf).connect(analyser);

  // Playback. Capturing a tab mutes it, so we have to play it back ourselves.
  const gain = new GainNode(ctx);
  const limiter = new DynamicsCompressorNode(ctx);
  configureLimiter(limiter, settings.limiter !== false);
  source.connect(gain).connect(limiter).connect(ctx.destination);

  const leveler = new Leveler(settings);
  const buf = new Float32Array(analyser.fftSize);
  let last = performance.now();
  let lastReported = 0;

  const timer = setInterval(() => {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.5);
    last = now;
    analyser.getFloatTimeDomainData(buf);
    const g = leveler.process(rmsDb(buf), dt);
    gain.gain.setTargetAtTime(dbToGain(g), ctx.currentTime, 0.015);
    if (Math.round(g) !== lastReported) {
      lastReported = Math.round(g);
      onGainChange(g);
    }
  }, TICK_MS);

  return {
    ctx,
    leveler,
    gainNode: gain,
    updateSettings(next) {
      leveler.update(next);
      configureLimiter(limiter, next.limiter !== false);
    },
    close() {
      clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      ctx.close();
    },
  };
}
