/**
 * Composer-Designed, 3-Bus Managed Real-Audio Engine.
 * Zero computerized oscillators, zero random granular chaos, zero overlapping clashes!
 *
 * Bus Architecture:
 *   engineBus   (low / mid / high / nitro steady stems, dead-center, single shared RPM curve)
 *     └─> duckGain (smooth sidechain ducking on impacts/explosions) ──┐
 *   ambienceBus (wind / rain / gravel steady beds, gentle crossfades) ─┤
 *   sfxBus      (cooldown-gated one-shots: blip, blast, launch, lap) ──┴─> masterBus (limiter) ─> masterGain
 *
 * Every continuous stem uses SmoothLoopDeck: strictly 1 active voice (2 only during the
 * 0.55s equal-power end-of-clip crossfade), skipping MP3 priming margins cleanly.
 */

const AUDIO_FILES = {
  engLow: './assets/audio/engine_low.mp3?v=2',
  engMid: './assets/audio/engine_mid.mp3?v=2',
  engHigh: './assets/audio/engine_high.mp3?v=2',
  engNitro: './assets/audio/engine_nitro.mp3?v=2',
  engRev: './assets/audio/engine_rev.mp3?v=2',
  shiftBlip: './assets/audio/shift_blip.mp3?v=2',
  passby: './assets/audio/passby.mp3?v=2',
  blast1: './assets/audio/blast_1.mp3?v=2',
  blast2: './assets/audio/blast_2.mp3?v=2',
  blast3: './assets/audio/blast_3.mp3?v=2',
  gravel: './assets/audio/gravel.mp3?v=2',
  pebbles: './assets/audio/pebbles.mp3?v=2',
  windA: './assets/audio/wind_a.mp3?v=2',
  windB: './assets/audio/wind_b.mp3?v=2',
  rainA: './assets/audio/rain_a.mp3?v=2',
  rainB: './assets/audio/rain_b.mp3?v=2',
};

function lerp(a, b, t) {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Disciplined seamless stem player:
 * plays a real steady-pitch recording from trimStart → trimEnd and performs a silky
 * equal-power crossfade into the next pass (or alternating A/B ambience stem).
 * Never jumps randomly, never piles up overlapping voices!
 */
class SmoothStem {
  constructor(audio, dest, bufKeys, opts = {}) {
    this.audio = audio;
    this.bufKeys = Array.isArray(bufKeys) ? bufKeys : [bufKeys];
    this.xfade = opts.xfade ?? 0.55;
    this.trimStart = opts.trimStart ?? 0.14;
    this.trimEnd = opts.trimEnd ?? 0.18;

    this.gainNode = audio.ctx.createGain();
    this.gainNode.gain.value = 0;

    this.filter = audio.ctx.createBiquadFilter();
    this.filter.type = opts.filterType || 'lowpass';
    this.filter.frequency.value = opts.baseFreq ?? 3200;
    this.filter.Q.value = opts.q ?? 0.65;

    this.gainNode.connect(this.filter);
    this.filter.connect(dest);

    this.keyIdx = 0;
    this.activeVoices = new Set();
    this.nextSwapAt = 0;
    this.playing = false;
    this.currentRate = 1.0;
  }

  hasReadyBuffer() {
    return this.bufKeys.some((k) => this.audio.buffers.has(k));
  }

  stop(fadeSec = 0.08) {
    const t = this.audio.ctx.currentTime;
    this.gainNode.gain.cancelScheduledValues(t);
    this.gainNode.gain.setTargetAtTime(0, t, fadeSec);
    if (this.playing) {
      for (const v of this.activeVoices) {
        try {
          v.env.gain.cancelScheduledValues(t);
          v.env.gain.setTargetAtTime(0.0001, t, fadeSec * 0.8);
          v.src.stop(t + fadeSec * 3.5);
        } catch {}
      }
      this.activeVoices.clear();
      this.playing = false;
      this.nextSwapAt = 0;
    }
  }

  spawnVoice(startAt, rate, fadeIn) {
    const ctx = this.audio.ctx;
    const avail = this.bufKeys.filter((k) => this.audio.buffers.has(k));
    if (!avail.length) return;
    // Alternate A/B stems cleanly in order (predictable & musical, zero random churn!)
    const key = avail[this.keyIdx % avail.length];
    this.keyIdx += 1;
    const buf = this.audio.buffers.get(key);
    if (!buf) return;

    const offset = Math.min(this.trimStart, Math.max(0, buf.duration - 0.5));
    const playable = Math.max(0.6, buf.duration - offset - this.trimEnd);
    const xfade = Math.min(this.xfade, playable * 0.35);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = clamp(rate, 0.55, 2.0);

    const env = ctx.createGain();
    const fadeDur = Math.max(0.04, fadeIn);
    env.gain.setValueAtTime(0.0001, startAt);
    env.gain.linearRampToValueAtTime(1.0, startAt + fadeDur);

    src.connect(env);
    env.connect(this.gainNode);

    const voice = { src, env };
    this.activeVoices.add(voice);
    src.onended = () => {
      this.activeVoices.delete(voice);
      try { src.disconnect(); env.disconnect(); } catch {}
    };

    try {
      // Schedule real-time end fadeout before stopping so no click ever happens
      src.start(startAt, offset, playable);
    } catch {
      this.activeVoices.delete(voice);
      return;
    }

    const fadeOutStart = startAt + (playable - xfade) / Math.max(0.55, src.playbackRate.value);
    this.nextSwapAt = fadeOutStart;
    this.playing = true;
  }

  update(targetGain, rate, filterFreq) {
    const ctx = this.audio.ctx;
    const t = ctx.currentTime;
    this.currentRate = rate;

    this.gainNode.gain.setTargetAtTime(targetGain, t, 0.08);
    if (filterFreq !== undefined) {
      this.filter.frequency.setTargetAtTime(clamp(filterFreq, 120, 12000), t, 0.09);
    }

    // Keep active voice pitch tightly locked to shared RPM curve
    for (const v of this.activeVoices) {
      try { v.src.playbackRate.setTargetAtTime(clamp(rate, 0.55, 2.0), t, 0.055); } catch {}
    }

    if (targetGain < 0.004) {
      if (this.playing && this.gainNode.gain.value < 0.008) {
        this.stop(0.06);
      }
      return;
    }

    if (!this.hasReadyBuffer()) return;

    if (!this.playing) {
      this.spawnVoice(t + 0.008, rate, 0.14);
      return;
    }

    // Trigger equal-power swap cleanly right as current voice nears its end margin!
    if (t >= this.nextSwapAt - 0.12) {
      const swapAt = Math.max(t + 0.01, this.nextSwapAt);
      const xfade = this.xfade;
      for (const old of this.activeVoices) {
        try {
          old.env.gain.cancelScheduledValues(swapAt);
          old.env.gain.setValueAtTime(1.0, swapAt);
          old.env.gain.linearRampToValueAtTime(0.0001, swapAt + xfade);
          old.src.stop(swapAt + xfade + 0.04);
        } catch {}
      }
      this.spawnVoice(swapAt, rate, xfade);
    }
  }
}

export class MotoAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.volume = 0.85;
    this.started = false;
    this.rawBytes = new Map();
    this.buffers = new Map();
    this.preloadPromise = null;

    // 3-bus hierarchy
    this.masterBus = null;
    this.masterGain = null;
    this.duckGain = null;
    this.engineBus = null;
    this.ambienceBus = null;
    this.sfxBus = null;

    // Managed stems
    this.stemLow = null;
    this.stemMid = null;
    this.stemHigh = null;
    this.stemNitro = null;
    this.stemWind = null;
    this.stemRain = null;
    this.stemGravel = null;

    // Smoothed musical state
    this.smoothNorm = 0;
    this.smoothRate = 1.0;
    this.breathPhase = 0;
    this.lastGear = 1;
    this.wasNitro = false;
    this.blastIdx = 0;

    // Strict per-channel cooldowns so sounds NEVER pile up chaotically
    this.cooldowns = {
      shift: 0,
      impact: 0,
      blast: 0,
      scrub: 0,
      ui: 0,
      cue: 0,
    };
    this.activeOneShot = new Map();
  }

  preload(onProgress = () => {}) {
    if (this.preloadPromise) return this.preloadPromise;
    const entries = Object.entries(AUDIO_FILES);
    let done = 0;
    this.preloadPromise = Promise.all(
      entries.map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (res.ok) this.rawBytes.set(key, await res.arrayBuffer());
        } catch {}
        done++;
        onProgress(done / entries.length, 'Loading real bike & track audio…');
      })
    );
    return this.preloadPromise;
  }

  decodeAll() {
    if (!this.ctx) return;
    for (const [key, ab] of this.rawBytes.entries()) {
      if (this.buffers.has(key)) continue;
      this.ctx.decodeAudioData(ab.slice(0))
        .then((decoded) => this.buffers.set(key, decoded))
        .catch(() => {});
    }
  }

  unlock() {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();

      // Master limiter prevents any clipping
      this.masterBus = this.ctx.createDynamicsCompressor();
      this.masterBus.threshold.value = -10;
      this.masterBus.knee.value = 14;
      this.masterBus.ratio.value = 6;
      this.masterBus.attack.value = 0.005;
      this.masterBus.release.value = 0.16;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterBus.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      // Ducking node smoothly drops engine & ambience when impacts/explosions land!
      this.duckGain = this.ctx.createGain();
      this.duckGain.gain.value = 1.0;
      this.duckGain.connect(this.masterBus);

      this.engineBus = this.ctx.createGain();
      this.engineBus.gain.value = 0.72;
      this.engineBus.connect(this.duckGain);

      this.ambienceBus = this.ctx.createGain();
      this.ambienceBus.gain.value = 0.56;
      this.ambienceBus.connect(this.duckGain);

      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = 0.88;
      this.sfxBus.connect(this.masterBus);

      // Centered, rock-steady, seamless real exhaust stems
      this.stemLow = new SmoothStem(this, this.engineBus, 'engLow', { xfade: 0.55, baseFreq: 1600, q: 0.7 });
      this.stemMid = new SmoothStem(this, this.engineBus, 'engMid', { xfade: 0.55, baseFreq: 2800, q: 0.65 });
      this.stemHigh = new SmoothStem(this, this.engineBus, 'engHigh', { xfade: 0.55, baseFreq: 3800, q: 0.6 });
      this.stemNitro = new SmoothStem(this, this.engineBus, 'engNitro', { xfade: 0.45, baseFreq: 4800, q: 0.65 });

      // Smooth A/B alternating environmental ambience beds
      this.stemWind = new SmoothStem(this, this.ambienceBus, ['windA', 'windB'], { filterType: 'lowpass', xfade: 0.85, baseFreq: 900, q: 0.55 });
      this.stemRain = new SmoothStem(this, this.ambienceBus, ['rainA', 'rainB'], { filterType: 'bandpass', xfade: 0.90, baseFreq: 1900, q: 0.45 });
      this.stemGravel = new SmoothStem(this, this.ambienceBus, 'gravel', { filterType: 'lowpass', xfade: 0.42, baseFreq: 2200, q: 0.6 });

      this.started = true;
      if (this.rawBytes.size > 0) this.decodeAll();
      else this.preload().then(() => this.decodeAll());
    } catch {}
  }

  /**
   * Sidechain ducking: drops continuous engine/ambience cleanly so major SFX hit clearly!
   */
  duck(level = 0.35, holdSec = 0.25, recoverSec = 0.75) {
    if (!this.duckGain || !this.ctx) return;
    const t = this.ctx.currentTime;
    this.duckGain.gain.cancelScheduledValues(t);
    this.duckGain.gain.setTargetAtTime(level, t, 0.025);
    this.duckGain.gain.setTargetAtTime(1.0, t + holdSec, recoverSec * 0.35);
  }

  /**
   * Controlled one-shot playback with channel voice replacement (ZERO muddy stacking!).
   */
  playChannel(channel, key, opts = {}) {
    if (!this.ctx || !this.started || this.muted || !this.buffers.has(key)) return;
    const now = performance.now();
    const minGap = opts.cooldownMs ?? 120;
    if (now - (this.cooldowns[channel] || 0) < minGap) return;
    this.cooldowns[channel] = now;

    // Fade out any previous sound on the same channel cleanly so sounds never collide
    const prev = this.activeOneShot.get(channel);
    const t = this.ctx.currentTime;
    if (prev) {
      try {
        prev.env.gain.cancelScheduledValues(t);
        prev.env.gain.setTargetAtTime(0.0001, t, 0.02);
        prev.src.stop(t + 0.09);
      } catch {}
    }

    const buf = this.buffers.get(key);
    const offset = clamp(opts.offset ?? 0, 0, Math.max(0, buf.duration - 0.12));
    const dur = Math.min(buf.duration - offset, opts.duration ?? buf.duration);
    const gainVal = opts.gain ?? 0.55;
    const fadeIn = Math.min(0.04, opts.fadeIn ?? 0.01);
    const fadeOut = Math.min(dur * 0.45, opts.fadeOut ?? 0.12);

    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = clamp(opts.rate ?? 1.0, 0.55, 1.9);

    const filter = this.ctx.createBiquadFilter();
    filter.type = opts.filterType || 'lowpass';
    filter.frequency.value = opts.freq ?? 4200;
    filter.Q.value = opts.q ?? 0.6;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(gainVal, t + fadeIn);
    env.gain.setValueAtTime(gainVal, Math.max(t + fadeIn, t + dur - fadeOut));
    env.gain.linearRampToValueAtTime(0.0001, t + dur);

    src.connect(filter);
    filter.connect(env);
    env.connect(this.sfxBus);

    const rec = { src, env };
    this.activeOneShot.set(channel, rec);
    src.onended = () => {
      if (this.activeOneShot.get(channel) === rec) this.activeOneShot.delete(channel);
      try { src.disconnect(); filter.disconnect(); env.disconnect(); } catch {}
    };
    try { src.start(t, offset, dur + 0.02); } catch {}
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
    }
    if (this.muted) this.silenceEngine();
    return this.muted;
  }

  setVolume(val) {
    this.volume = clamp(Number(val) || 0, 0, 1);
    if (this.masterGain && !this.muted && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
  }

  silenceEngine() {
    if (!this.ctx || !this.started) return;
    this.stemLow?.stop(0.10);
    this.stemMid?.stop(0.10);
    this.stemHigh?.stop(0.10);
    this.stemNitro?.stop(0.10);
    this.stemWind?.stop(0.14);
    this.stemRain?.stop(0.16);
    this.stemGravel?.stop(0.10);
  }

  /**
   * Smooth, musical single-curve engine & ambience mixer:
   *  - Equal-power crossfade across low -> mid -> high -> nitro stems
   *  - ONE shared smoothed RPM rate so harmonics stay tightly coherent
   *  - Slow gentle breathing LFO (0.18 Hz) for natural alive warmth without random jumping
   */
  updateEngine(speed, maxSpeed, isBoosting = false, isNitro = false, onGravel = false, absLean = 0, isWet = false) {
    if (!this.started || this.muted || !this.ctx || this.buffers.size === 0) return;

    const rawNorm = clamp(speed / Math.max(1, maxSpeed), 0, 1.35);
    this.smoothNorm = lerp(this.smoothNorm, rawNorm, 0.14);
    const norm = this.smoothNorm;

    // Gentle continuous breathing warmth (~0.18 Hz) — musical, never chaotic!
    this.breathPhase += 0.018;
    const breath = Math.sin(this.breathPhase) * 0.008;

    // Smooth 6-speed gearbox curve driving ONE unified pitch ratio across all stems
    const gear = Math.min(6, Math.max(1, Math.floor(norm * 5.0) + 1));
    const gearBase = (gear - 1) / 5.0;
    const gearFrac = clamp((norm - gearBase) * 4.2, 0, 1.0);
    if (gear > this.lastGear && speed > 18) {
      this.playShiftPop();
    }
    this.lastGear = gear;

    const targetRate = 0.80 + gearFrac * 0.30 + (gear - 1) * 0.055 + (isNitro ? 0.16 : isBoosting ? 0.08 : 0) + breath;
    this.smoothRate = lerp(this.smoothRate, targetRate, 0.16);

    // Equal-power complementary crossfade weights (sum cleanly without volume spikes!)
    const wLow = clamp(1.0 - norm * 2.1, 0, 1);
    const wMid = clamp(norm < 0.55 ? norm * 1.9 : 1.0 - (norm - 0.55) * 2.0, 0, 1);
    const wHigh = clamp((norm - 0.42) * 1.85, 0, 1);
    const wNitro = isNitro ? 0.65 : isBoosting ? 0.28 : 0;

    const baseVol = 0.24 + Math.min(0.32, norm * 0.28);
    this.stemLow.update(wLow * baseVol * 0.92, this.smoothRate * 0.95, 1100 + norm * 1200);
    this.stemMid.update(wMid * baseVol * 0.95, this.smoothRate * 1.00, 1800 + norm * 1900);
    this.stemHigh.update(wHigh * baseVol * 0.90, this.smoothRate * 1.02, 2600 + norm * 2400);
    this.stemNitro.update(wNitro * 0.52, this.smoothRate * 1.06, 3800 + (isNitro ? 1400 : 0));

    // Calm, grounded ambience beds (zero erratic panning!)
    const windGain = norm > 0.20 ? clamp((norm - 0.18) * 0.34, 0, 0.30) : 0;
    this.stemWind.update(windGain, 0.85 + norm * 0.32, 420 + norm * 920);
    this.stemRain.update(isWet ? 0.20 : 0, 0.96, 1750);
    this.stemGravel.update(onGravel && speed > 8 ? 0.44 : 0, 0.92 + norm * 0.22, 1800);

    // Subtle tire scrub accent only on very deep sustained leans (never overlaps!)
    if (!onGravel && absLean > 0.48 && speed > 30) {
      this.playChannel('scrub', 'pebbles', {
        cooldownMs: 380,
        offset: 0.2,
        duration: 0.22,
        rate: 1.45,
        gain: 0.10,
        filterType: 'bandpass',
        freq: 1800,
        fadeIn: 0.04,
        fadeOut: 0.10,
      });
    }

    if (this.wasNitro && !isNitro && speed > 28) {
      this.playShiftPop();
    }
    this.wasNitro = isNitro;
  }

  playShiftPop() {
    // Crisp real ZX-6R quickshifter blip (NO MORE explosion boom!)
    this.playChannel('shift', 'shiftBlip', {
      cooldownMs: 220,
      duration: 0.26,
      rate: 1.04,
      gain: 0.24,
      freq: 1600,
      fadeIn: 0.01,
      fadeOut: 0.12,
    });
  }

  playImpact(strength = 0.5) {
    const s = clamp(strength, 0.2, 1.0);
    this.duck(lerp(0.75, 0.48, s), 0.12, 0.45);
    this.playChannel('impact', 'blast2', {
      cooldownMs: 240,
      offset: 0.02,
      duration: 0.42 + s * 0.24,
      rate: 1.18 - s * 0.18,
      gain: 0.28 + s * 0.28,
      freq: 1100 + s * 800,
      fadeOut: 0.22,
    });
  }

  playExplosion() {
    // Controlled round-robin across the 3 real explosions + dramatic sidechain duck!
    const keys = ['blast1', 'blast3', 'blast2'];
    const key = keys[this.blastIdx % keys.length];
    this.blastIdx += 1;
    this.duck(0.28, 0.36, 0.92);
    this.playChannel('blast', key, {
      cooldownMs: 550,
      duration: 2.1,
      rate: 0.96,
      gain: 0.80,
      freq: 3800,
      fadeOut: 0.55,
    });
  }

  playNitroPad() {
    this.playChannel('cue', 'passby', {
      cooldownMs: 250,
      offset: 0.4,
      duration: 0.95,
      rate: 1.12,
      gain: 0.40,
      fadeIn: 0.05,
      fadeOut: 0.35,
    });
  }

  playCue(name) {
    switch (name) {
      case 'nitroFire':
        this.playChannel('cue', 'engRev', {
          cooldownMs: 320,
          offset: 0.15,
          duration: 0.85,
          rate: 1.15,
          gain: 0.36,
          fadeIn: 0.04,
          fadeOut: 0.32,
        });
        break;
      case 'elimBurst':
        this.playExplosion();
        break;
      case 'killCredit':
        this.playChannel('cue', 'passby', {
          cooldownMs: 300,
          offset: 0.2,
          duration: 0.65,
          rate: 1.24,
          gain: 0.30,
          fadeOut: 0.25,
        });
        break;
      case 'hop':
        this.playChannel('cue', 'passby', {
          cooldownMs: 220,
          offset: 0.8,
          duration: 0.32,
          rate: 1.38,
          gain: 0.22,
          fadeOut: 0.14,
        });
        break;
      case 'zoned':
        this.duck(0.50, 0.35, 0.65);
        this.playChannel('cue', 'windA', {
          cooldownMs: 400,
          offset: 0.5,
          duration: 0.85,
          rate: 0.72,
          gain: 0.34,
          filterType: 'bandpass',
          freq: 520,
          fadeOut: 0.35,
        });
        break;
      case 'uiTick':
        this.playChannel('ui', 'pebbles', {
          cooldownMs: 90,
          offset: 0.4,
          duration: 0.08,
          rate: 1.65,
          gain: 0.11,
          fadeOut: 0.04,
        });
        break;
      case 'uiSelect':
        this.playChannel('ui', 'shiftBlip', {
          cooldownMs: 140,
          duration: 0.18,
          rate: 1.28,
          gain: 0.16,
          fadeOut: 0.08,
        });
        break;
      default:
        break;
    }
  }

  playLap() {
    this.duck(0.65, 0.2, 0.5);
    this.playChannel('cue', 'passby', {
      cooldownMs: 800,
      offset: 0.2,
      duration: 0.95,
      rate: 1.12,
      gain: 0.38,
      fadeOut: 0.35,
    });
  }

  playStart() {
    this.playChannel('cue', 'engRev', {
      cooldownMs: 500,
      duration: 1.4,
      rate: 1.06,
      gain: 0.48,
      fadeIn: 0.04,
      fadeOut: 0.45,
    });
  }

  playFinish() {
    this.duck(0.55, 0.4, 1.0);
    this.playChannel('cue', 'passby', {
      cooldownMs: 800,
      duration: 1.8,
      rate: 0.98,
      gain: 0.42,
      fadeOut: 0.65,
    });
  }
}
