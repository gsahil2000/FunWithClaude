// Pure loudness-spike leveler. No browser APIs, so it can be unit tested in Node.
//
// Idea: keep a slow-moving "baseline" of how loud the content normally is.
// When the short-term loudness jumps well above that baseline (a typical ad),
// pull the gain down quickly so the output stays near the baseline. When the
// spike ends, release the gain back to 0 dB slowly so the change is not jarring.

export const DEFAULTS = {
  enabled: true,
  thresholdDb: 6,      // how far above baseline counts as a "spike"
  maxReductionDb: 24,  // never cut more than this
  attackMs: 60,        // how fast gain drops when a spike starts
  releaseMs: 2500,     // how fast gain recovers after a spike
  baselineRiseSec: 60, // baseline creeps up very slowly (so a loud ad doesn't become "normal")
  baselineFallSec: 8,  // ...but follows quieter content more readily
  silenceDb: -60,      // ignore anything quieter than this (pauses, silence)
  limiter: true,       // extra safety limiter that catches the first instant of a spike
};

const WARMUP_SEC = 3; // learn the baseline quickly when nothing is known yet

// Exponential smoothing coefficient for a time constant `tau` (seconds), step `dt` (seconds).
const coeff = (tau, dt) => 1 - Math.exp(-dt / Math.max(tau, 1e-6));

export class Leveler {
  constructor(settings = {}) {
    this.settings = { ...DEFAULTS, ...settings };
    this.reset();
  }

  update(settings) {
    this.settings = { ...this.settings, ...settings };
  }

  reset() {
    this.baselineDb = null; // unknown until we hear something
    this.warmupLeft = WARMUP_SEC;
    this.gainDb = 0;        // current applied gain (<= 0)
    this.levelDb = -Infinity;
  }

  // Feed one measurement of short-term loudness (dBFS) taken over `dt` seconds.
  // Returns the gain (dB, <= 0) that should be applied to the audio.
  process(levelDb, dt) {
    const s = this.settings;
    this.levelDb = levelDb;

    if (!s.enabled) {
      this.gainDb += (0 - this.gainDb) * coeff(0.3, dt); // user turned it off: restore promptly
      return this.gainDb;
    }

    const audible = Number.isFinite(levelDb) && levelDb > s.silenceDb;

    if (audible) {
      if (this.baselineDb === null) {
        this.baselineDb = levelDb;
      } else if (this.warmupLeft > 0) {
        this.warmupLeft -= dt;
        this.baselineDb += (levelDb - this.baselineDb) * coeff(0.75, dt);
      } else {
        // A sustained loud ad should NOT teach us that loud is normal. While a
        // spike is happening the baseline barely moves (it only adapts after
        // several minutes, in case the content really did get louder for good).
        const ceiling = this.baselineDb + s.thresholdDb;
        const spiking = levelDb > ceiling;
        const tracked = Math.min(levelDb, ceiling);
        const tau = spiking ? s.baselineRiseSec * 5
          : tracked > this.baselineDb ? s.baselineRiseSec : s.baselineFallSec;
        this.baselineDb += (tracked - this.baselineDb) * coeff(tau, dt);
      }
    }

    let targetGainDb = 0;
    if (audible && this.baselineDb !== null) {
      const excess = levelDb - (this.baselineDb + s.thresholdDb);
      if (excess > 0) targetGainDb = -Math.min(excess, s.maxReductionDb);
    } else if (!audible) {
      targetGainDb = this.gainDb; // hold during silence so the next loud bit isn't a surprise
    }

    const tau = (targetGainDb < this.gainDb ? s.attackMs : s.releaseMs) / 1000;
    this.gainDb += (targetGainDb - this.gainDb) * coeff(tau, dt);
    return this.gainDb;
  }

  state() {
    return {
      levelDb: this.levelDb,
      baselineDb: this.baselineDb,
      gainDb: this.gainDb,
    };
  }
}

// Root-mean-square level of a block of samples, in dBFS.
export function rmsDb(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
}

export const dbToGain = (db) => Math.pow(10, db / 20);
