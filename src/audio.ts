import { AudioMixerConfig, BiomeId, DrivetrainType } from './types';

export const AUDIO_STORAGE_KEY = 'apex_ridge_audio_v1';

export function createDefaultAudioMixerConfig(): AudioMixerConfig {
  return {
    version: 1,
    master: 0.78,
    sfx: 0.85,
    ambient: 0.62,
    muted: false,
  };
}

export class ProceduralAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private sfxGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;

  private engineGain: GainNode | null = null;
  private oscPrimary: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;
  private turboOsc: OscillatorNode | null = null;
  private skidGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private noiseBuf: AudioBuffer | null = null;

  // Ambient biome layers + airspeed wind
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private biomeBedFilter: BiquadFilterNode | null = null;
  private biomeBedGain: GainNode | null = null;
  private biomeBedOsc: OscillatorNode | null = null;
  private biomeBedOscGain: GainNode | null = null;

  private mixer: AudioMixerConfig;
  public muted = false;
  private initialized = false;
  private suspendedForPause = false;
  private replayAttenuated = false;
  private prevNitroActive = false;
  private prevBoostActive = false;
  private drivetrain: DrivetrainType = 'combustion';
  private biomeId: BiomeId = 'alpine';

  constructor() {
    this.mixer = this.loadMixer();
    this.muted = this.mixer.muted;
  }

  private loadMixer(): AudioMixerConfig {
    const fallback = createDefaultAudioMixerConfig();
    try {
      const raw = localStorage.getItem(AUDIO_STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw) as Partial<AudioMixerConfig>;
      const clamp01 = (v: unknown, def: number) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : def;
      return {
        version: 1,
        master: clamp01(parsed.master, fallback.master),
        sfx: clamp01(parsed.sfx, fallback.sfx),
        ambient: clamp01(parsed.ambient, fallback.ambient),
        muted: typeof parsed.muted === 'boolean' ? parsed.muted : fallback.muted,
      };
    } catch {
      return fallback;
    }
  }

  private saveMixer(): void {
    try {
      localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(this.mixer));
    } catch {
      // Ignore blocked storage
    }
  }

  public getMixerConfig(): AudioMixerConfig {
    return { ...this.mixer };
  }

  public setMixer(patch: Partial<AudioMixerConfig>): void {
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
    if (typeof patch.master === 'number') this.mixer.master = clamp01(patch.master);
    if (typeof patch.sfx === 'number') this.mixer.sfx = clamp01(patch.sfx);
    if (typeof patch.ambient === 'number') this.mixer.ambient = clamp01(patch.ambient);
    if (typeof patch.muted === 'boolean') {
      this.mixer.muted = patch.muted;
      this.muted = patch.muted;
    }
    this.saveMixer();
    this.applyBusGains(0.04);
  }

  private applyBusGains(tau = 0.05): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const masterTarget = this.mixer.muted ? 0 : this.mixer.master * 0.38;
    const replayMult = this.replayAttenuated ? 0.38 : 1.0;
    this.masterGain?.gain.setTargetAtTime(masterTarget, now, tau);
    this.sfxGain?.gain.setTargetAtTime(this.mixer.sfx * replayMult, now, tau);
    this.ambientGain?.gain.setTargetAtTime(this.mixer.ambient, now, tau);
  }

  public setReplayAttenuation(active: boolean): void {
    if (this.replayAttenuated === active) return;
    this.replayAttenuated = active;
    this.applyBusGains(0.08);
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended' && !this.suspendedForPause) {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.mixer.muted ? 0 : this.mixer.master * 0.38;
      master.connect(ctx.destination);
      this.masterGain = master;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 12;
      comp.ratio.value = 4;
      comp.attack.value = 0.005;
      comp.release.value = 0.18;
      comp.connect(master);
      this.compressor = comp;

      const sfxBus = ctx.createGain();
      sfxBus.gain.value = this.mixer.sfx * (this.replayAttenuated ? 0.38 : 1);
      sfxBus.connect(comp);
      this.sfxGain = sfxBus;

      const ambBus = ctx.createGain();
      ambBus.gain.value = this.mixer.ambient;
      ambBus.connect(comp);
      this.ambientGain = ambBus;

      // Engine synth (sawtooth + sub triangle through dynamic lowpass filter)
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 380;
      filter.Q.value = 2.4;

      const eGain = ctx.createGain();
      eGain.gain.value = 0.0;
      filter.connect(eGain);
      eGain.connect(sfxBus);
      this.engineFilter = filter;
      this.engineGain = eGain;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 55;
      osc1.connect(filter);
      osc1.start();
      this.oscPrimary = osc1;

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 27.5;
      osc2.connect(filter);
      osc2.start();
      this.oscSub = osc2;

      // Subtle turbo spool whistle
      const tOsc = ctx.createOscillator();
      tOsc.type = 'sine';
      tOsc.frequency.value = 1800;
      const tGain = ctx.createGain();
      tGain.gain.value = 0.0;
      tOsc.connect(tGain);
      tGain.connect(sfxBus);
      tOsc.start();
      this.turboOsc = tOsc;
      this.turboGain = tGain;

      // Shared white-noise buffer for skid, blowoff & biome wind/rain
      const bufferLen = ctx.sampleRate * 1.5;
      const noiseBuf = ctx.createBuffer(1, bufferLen, ctx.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufferLen; i++) {
        ch[i] = Math.random() * 2 - 1;
      }
      this.noiseBuf = noiseBuf;

      // Gravel / tire skid noise
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;

      const skidFilter = ctx.createBiquadFilter();
      skidFilter.type = 'bandpass';
      skidFilter.frequency.value = 950;
      skidFilter.Q.value = 1.2;

      const sGain = ctx.createGain();
      sGain.gain.value = 0;
      noiseSrc.connect(skidFilter);
      skidFilter.connect(sGain);
      sGain.connect(sfxBus);
      noiseSrc.start();
      this.skidGain = sGain;

      // Airspeed wind layer -> ambient bus
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = noiseBuf;
      windSrc.loop = true;
      const wFilter = ctx.createBiquadFilter();
      wFilter.type = 'bandpass';
      wFilter.frequency.value = 420;
      wFilter.Q.value = 0.85;
      const wGain = ctx.createGain();
      wGain.gain.value = 0.015;
      windSrc.connect(wFilter);
      wFilter.connect(wGain);
      wGain.connect(ambBus);
      windSrc.start();
      this.windFilter = wFilter;
      this.windGain = wGain;

      // Procedural Biome ambient noise bed + sub drone -> ambient bus
      const bedSrc = ctx.createBufferSource();
      bedSrc.buffer = noiseBuf;
      bedSrc.loop = true;
      const bFilter = ctx.createBiquadFilter();
      bFilter.type = 'bandpass';
      bFilter.frequency.value = 650;
      bFilter.Q.value = 0.7;
      const bGain = ctx.createGain();
      bGain.gain.value = 0.05;
      bedSrc.connect(bFilter);
      bFilter.connect(bGain);
      bGain.connect(ambBus);
      bedSrc.start();
      this.biomeBedFilter = bFilter;
      this.biomeBedGain = bGain;

      const bedOsc = ctx.createOscillator();
      bedOsc.type = 'sine';
      bedOsc.frequency.value = 54;
      const bedOscG = ctx.createGain();
      bedOscG.gain.value = 0.02;
      bedOsc.connect(bedOscG);
      bedOscG.connect(ambBus);
      bedOsc.start();
      this.biomeBedOsc = bedOsc;
      this.biomeBedOscGain = bedOscG;

      this.initialized = true;
      this.applyBiomeAmbience(0.05);
    } catch {
      // Ignore Web Audio blocks gracefully
    }
  }

  public setMuted(mute: boolean): void {
    this.setMixer({ muted: mute });
  }

  public setPaused(paused: boolean): void {
    this.suspendedForPause = paused;
    if (!this.ctx || !this.engineGain || !this.skidGain || !this.turboGain) return;
    if (paused) {
      const now = this.ctx.currentTime;
      this.engineGain.gain.setTargetAtTime(0, now, 0.03);
      this.skidGain.gain.setTargetAtTime(0, now, 0.03);
      this.turboGain.gain.setTargetAtTime(0, now, 0.03);
    }
  }

  public setDrivetrain(drivetrain: DrivetrainType): void {
    this.drivetrain = drivetrain;
    if (!this.initialized || !this.oscPrimary || !this.oscSub) return;
    if (drivetrain === 'ev') {
      this.oscPrimary.type = 'sine';
      this.oscSub.type = 'triangle';
    } else {
      this.oscPrimary.type = 'sawtooth';
      this.oscSub.type = 'triangle';
    }
  }

  public setBiome(biomeId: BiomeId): void {
    if (this.biomeId === biomeId) return;
    this.biomeId = biomeId;
    this.applyBiomeAmbience(0.4); // ~1.2s smooth exponential crossfade
  }

  private applyBiomeAmbience(tau: number): void {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (this.biomeId === 'alpine') {
      this.biomeBedFilter?.type && (this.biomeBedFilter.type = 'bandpass');
      this.biomeBedFilter?.frequency.setTargetAtTime(760, now, tau);
      this.biomeBedFilter?.Q.setTargetAtTime(0.8, now, tau);
      this.biomeBedGain?.gain.setTargetAtTime(0.055, now, tau);
      this.biomeBedOsc?.frequency.setTargetAtTime(62, now, tau);
      this.biomeBedOscGain?.gain.setTargetAtTime(0.015, now, tau);
    } else if (this.biomeId === 'volcanic') {
      this.biomeBedFilter?.type && (this.biomeBedFilter.type = 'lowpass');
      this.biomeBedFilter?.frequency.setTargetAtTime(240, now, tau);
      this.biomeBedFilter?.Q.setTargetAtTime(1.5, now, tau);
      this.biomeBedGain?.gain.setTargetAtTime(0.095, now, tau);
      this.biomeBedOsc?.frequency.setTargetAtTime(42, now, tau);
      this.biomeBedOscGain?.gain.setTargetAtTime(0.055, now, tau);
    } else if (this.biomeId === 'cyber-canyon') {
      this.biomeBedFilter?.type && (this.biomeBedFilter.type = 'bandpass');
      this.biomeBedFilter?.frequency.setTargetAtTime(520, now, tau);
      this.biomeBedFilter?.Q.setTargetAtTime(1.8, now, tau);
      this.biomeBedGain?.gain.setTargetAtTime(0.05, now, tau);
      this.biomeBedOsc?.frequency.setTargetAtTime(84, now, tau);
      this.biomeBedOscGain?.gain.setTargetAtTime(0.03, now, tau);
    } else if (this.biomeId === 'monsoon') {
      this.biomeBedFilter?.type && (this.biomeBedFilter.type = 'bandpass');
      this.biomeBedFilter?.frequency.setTargetAtTime(1650, now, tau);
      this.biomeBedFilter?.Q.setTargetAtTime(0.55, now, tau);
      this.biomeBedGain?.gain.setTargetAtTime(0.115, now, tau);
      this.biomeBedOsc?.frequency.setTargetAtTime(52, now, tau);
      this.biomeBedOscGain?.gain.setTargetAtTime(0.032, now, tau);
    } else {
      // arctic / aurora howling crystalline gale
      this.biomeBedFilter?.type && (this.biomeBedFilter.type = 'bandpass');
      this.biomeBedFilter?.frequency.setTargetAtTime(1120, now, tau);
      this.biomeBedFilter?.Q.setTargetAtTime(2.6, now, tau);
      this.biomeBedGain?.gain.setTargetAtTime(0.068, now, tau);
      this.biomeBedOsc?.frequency.setTargetAtTime(110, now, tau);
      this.biomeBedOscGain?.gain.setTargetAtTime(0.025, now, tau);
    }
  }

  private slipstreamCharge = 0;

  public setSlipstreamLevel(charge: number): void {
    this.slipstreamCharge = Math.max(0, Math.min(1, charge));
  }

  public updateAmbientSpeed(speedMs: number, windSpeedMs = 0, stormIntensity = 0): void {
    if (!this.initialized || !this.ctx || !this.windGain || !this.windFilter) return;
    const now = this.ctx.currentTime;
    const norm = Math.max(0, Math.min(1, speedMs / 34));
    const gustNorm = Math.max(0, Math.min(1, windSpeedMs / 14));
    const stormNorm = Math.max(0, Math.min(1, stormIntensity));
    const draftBoost = this.slipstreamCharge;
    this.windFilter.frequency.setTargetAtTime(
      280 + norm * 1450 + draftBoost * 920 + gustNorm * 780 + stormNorm * 350,
      now,
      0.06
    );
    this.windFilter.Q.setTargetAtTime(0.85 + draftBoost * 2.2 + gustNorm * 0.9, now, 0.06);
    this.windGain.gain.setTargetAtTime(
      this.suspendedForPause
        ? 0.005
        : 0.012 + norm * 0.095 + draftBoost * 0.075 + gustNorm * 0.08 + stormNorm * 0.04,
      now,
      0.06
    );
  }

  public updateContinuous(
    rpm: number,
    throttle: number,
    skidIntensity: number,
    active: boolean,
    nitroActive = false
  ): void {
    if (!this.initialized || !this.ctx || !this.oscPrimary || !this.oscSub) return;
    const now = this.ctx.currentTime;

    if (!active || this.suspendedForPause) {
      this.prevNitroActive = false;
      this.prevBoostActive = false;
      this.engineGain?.gain.setTargetAtTime(0, now, 0.05);
      this.turboGain?.gain.setTargetAtTime(0, now, 0.05);
      this.skidGain?.gain.setTargetAtTime(0, now, 0.05);
      return;
    }

    const rpmNorm = Math.max(0, Math.min(1, (rpm - 1000) / 7200));

    if (this.drivetrain === 'ev') {
      this.prevNitroActive = nitroActive;
      this.prevBoostActive = false;
      if (this.oscPrimary.type !== 'sine') this.oscPrimary.type = 'sine';

      const evBase = 115 + rpmNorm * 490 + (nitroActive ? 140 : 0);
      this.oscPrimary.frequency.setTargetAtTime(evBase, now, 0.03);
      this.oscSub.frequency.setTargetAtTime(evBase * 1.498, now, 0.03);

      this.engineFilter?.frequency.setTargetAtTime(
        680 + rpmNorm * 1950 + (nitroActive ? 900 : 0),
        now,
        0.04
      );
      this.engineGain?.gain.setTargetAtTime(
        0.035 + throttle * 0.08 + rpmNorm * 0.05 + (nitroActive ? 0.045 : 0),
        now,
        0.04
      );

      const plasmaAmt = nitroActive ? 0.065 : throttle * rpmNorm * 0.024;
      this.turboOsc?.frequency.setTargetAtTime(920 + rpmNorm * 1650 + (nitroActive ? 600 : 0), now, 0.04);
      this.turboGain?.gain.setTargetAtTime(plasmaAmt, now, 0.05);
      this.skidGain?.gain.setTargetAtTime(Math.min(0.16, skidIntensity * 0.14), now, 0.04);
      return;
    }

    if (this.oscPrimary.type !== 'sawtooth') this.oscPrimary.type = 'sawtooth';

    const highBoostNow =
      nitroActive || (this.drivetrain === 'twin-turbo' && throttle > 0.65 && rpmNorm > 0.45);
    if (
      (this.prevNitroActive && !nitroActive) ||
      (this.drivetrain === 'twin-turbo' && this.prevBoostActive && !highBoostNow && throttle < 0.25)
    ) {
      this.playBlowOff(this.drivetrain === 'twin-turbo');
    }
    this.prevNitroActive = nitroActive;
    this.prevBoostActive = highBoostNow;

    const baseFreq =
      this.drivetrain === 'twin-turbo'
        ? 31 + rpmNorm * 114 + (nitroActive ? 16 : 0)
        : 36 + rpmNorm * 118 + (nitroActive ? 14 : 0);
    this.oscPrimary.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.oscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.03);

    this.engineFilter?.frequency.setTargetAtTime(
      240 + rpmNorm * 950 + throttle * 420 + (nitroActive ? 520 : 0),
      now,
      0.04
    );
    this.engineGain?.gain.setTargetAtTime(
      0.11 + throttle * 0.14 + (nitroActive ? 0.05 : 0),
      now,
      0.05
    );

    const spoolThresh = this.drivetrain === 'twin-turbo' ? 0.28 : 0.48;
    const baseTurbo =
      Math.max(0, (rpmNorm - spoolThresh) * throttle) * (this.drivetrain === 'twin-turbo' ? 0.072 : 0.045);
    const turboAmt = nitroActive ? Math.max(baseTurbo, 0.095) : baseTurbo;
    const turboFreq = nitroActive ? 2750 + rpmNorm * 1950 : 1750 + rpmNorm * 2200;
    this.turboOsc?.frequency.setTargetAtTime(turboFreq, now, 0.04);
    this.turboGain?.gain.setTargetAtTime(turboAmt, now, 0.05);

    this.skidGain?.gain.setTargetAtTime(Math.min(0.16, skidIntensity * 0.14), now, 0.04);
  }

  public playBlowOff(flutter = false): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    const bursts = flutter ? 3 : 1;
    for (let b = 0; b < bursts; b++) {
      const start = now + b * 0.068;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = flutter ? 3.8 : 2.6;
      filter.frequency.setValueAtTime(4100 - b * 500, start);
      filter.frequency.exponentialRampToValueAtTime(1200, start + (flutter ? 0.07 : 0.22));

      const g = this.ctx.createGain();
      const peak = flutter ? 0.17 * Math.pow(0.7, b) : 0.19;
      g.gain.setValueAtTime(peak, start);
      g.gain.exponentialRampToValueAtTime(0.001, start + (flutter ? 0.075 : 0.24));

      src.connect(filter);
      filter.connect(g);
      g.connect(this.sfxGain);
      src.start(start);
      src.stop(start + (flutter ? 0.08 : 0.25));
    }
  }

  public playCoin(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    const pitchJitter = 0.96 + Math.random() * 0.08;
    osc.frequency.setValueAtTime(980 * pitchJitter, now);
    osc.frequency.exponentialRampToValueAtTime(1480 * pitchJitter, now + 0.09);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  public playFuel(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.24);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  public playImpact(strength: number): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || this.muted) return;
    const s = Math.max(0.15, Math.min(1, strength));
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(125, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    g.gain.setValueAtTime(0.32 * s, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playWashSpray(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.4;
    filter.frequency.setValueAtTime(2800, now);
    filter.frequency.exponentialRampToValueAtTime(4200, now + 0.35);
    filter.frequency.exponentialRampToValueAtTime(1600, now + 0.78);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.82);
  }

  public playStuntBank(multiplier: number): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    const pitchBoost = 1 + Math.min(4, Math.max(0, multiplier - 1)) * 0.06;
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      const t0 = now + idx * 0.035;
      osc.frequency.setValueAtTime(freq * pitchBoost, t0);
      g.gain.setValueAtTime(0.14, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(t0);
      osc.stop(t0 + 0.25);
    });
  }

  public playAchievementChime(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || this.muted) return;
    const now = this.ctx.currentTime;
    const chord = [587.33, 739.99, 880.0, 1174.66];
    chord.forEach((freq, idx) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      const t0 = now + idx * 0.055;
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.16, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.42);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(t0);
      osc.stop(t0 + 0.44);
    });
  }

  public playSoftBump(impulse: number): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || this.muted) return;
    const s = Math.max(0.2, Math.min(1, impulse / 6.5));
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165 + s * 60, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.11);
    g.gain.setValueAtTime(0.24 * s, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  public playPositionOvertake(isFirst: boolean): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = isFirst ? [659.25, 880.0, 1046.5] : [587.33, 783.99];
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.sfxGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      const t0 = now + idx * 0.04;
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.14, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
      osc.connect(g);
      g.connect(this.sfxGain);
      osc.start(t0);
      osc.stop(t0 + 0.23);
    });
  }

  public playRockslideRumble(gain = 0.5): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    const gScale = Math.max(0.1, Math.min(1, gain));
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(160, now);
    filter.frequency.exponentialRampToValueAtTime(75, now + 0.42);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.24 * gScale, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.46);
  }

  public playBridgeSnap(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(980, now);
    filter.frequency.exponentialRampToValueAtTime(280, now + 0.14);
    filter.Q.value = 1.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.16);
  }

  public playGeyserHiss(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(2200, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.01, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.15);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.68);
  }

  public playGeyserRoar(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(460, now);
    filter.frequency.exponentialRampToValueAtTime(160, now + 0.75);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.02, now);
    g.gain.linearRampToValueAtTime(0.28, now + 0.1);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.82);
  }

  public playIceSlipTick(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(3400, now);
    filter.Q.value = 3.2;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.06, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.1);
  }

  public playThunderRoll(delaySec = 0.9, gain = 0.75): void {
    if (!this.initialized || !this.ctx || !this.ambientGain || !this.noiseBuf || this.muted) return;
    const start = this.ctx.currentTime + Math.max(0.05, delaySec);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(185, start);
    filter.frequency.exponentialRampToValueAtTime(52, start + 1.35);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, start);
    g.gain.linearRampToValueAtTime(0.32 * Math.max(0.2, Math.min(1, gain)), start + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, start + 1.45);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.ambientGain);
    src.start(start);
    src.stop(start + 1.48);
  }

  public playPitStopWrench(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    // Two crisp pneumatic impact-gun zips + hydraulic release hiss
    for (let burst = 0; burst < 2; burst++) {
      const t0 = now + burst * 0.14;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(520 + burst * 120, t0);
      osc.frequency.exponentialRampToValueAtTime(980 + burst * 140, t0 + 0.08);
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1400, t0);
      bp.Q.setValueAtTime(2.5, t0);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.16, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.095);
      osc.connect(bp);
      bp.connect(g);
      g.connect(this.sfxGain);
      osc.start(t0);
      osc.stop(t0 + 0.105);
    }
    const hiss = this.ctx.createBufferSource();
    hiss.buffer = this.noiseBuf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2200, now + 0.24);
    const hg = this.ctx.createGain();
    hg.gain.setValueAtTime(0.001, now + 0.24);
    hg.gain.linearRampToValueAtTime(0.11, now + 0.27);
    hg.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
    hiss.connect(hp);
    hp.connect(hg);
    hg.connect(this.sfxGain);
    hiss.start(now + 0.24);
    hiss.stop(now + 0.54);
  }

  public playDamageCrunch(severity = 0.6): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || !this.noiseBuf || this.muted) return;
    const s = Math.max(0.15, Math.min(1, severity));
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(420 + s * 360, now);
    bp.Q.setValueAtTime(1.8, now);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22 * s, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18 + s * 0.1);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.sfxGain);
    src.start(now);
    src.stop(now + 0.3);
  }

  public playEngineSputter(): void {
    if (!this.initialized || !this.ctx || !this.sfxGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.14);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.12, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
  }
}
