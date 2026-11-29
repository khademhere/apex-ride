export class ProceduralAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private oscPrimary: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;
  private turboOsc: OscillatorNode | null = null;
  private skidGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private noiseBuf: AudioBuffer | null = null;

  public muted = false;
  private initialized = false;
  private suspendedForPause = false;
  private prevNitroActive = false;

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
      master.gain.value = this.muted ? 0 : 0.28;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Engine synth (sawtooth + sub triangle through dynamic lowpass filter)
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 380;
      filter.Q.value = 2.4;

      const eGain = ctx.createGain();
      eGain.gain.value = 0.0;
      filter.connect(eGain);
      eGain.connect(master);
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
      tGain.connect(master);
      tOsc.start();
      this.turboOsc = tOsc;
      this.turboGain = tGain;

      // Gravel / tire skid noise buffer
      const bufferLen = ctx.sampleRate * 1.5;
      const noiseBuf = ctx.createBuffer(1, bufferLen, ctx.sampleRate);
      const ch = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufferLen; i++) {
        ch[i] = Math.random() * 2 - 1;
      }
      this.noiseBuf = noiseBuf;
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
      sGain.connect(master);
      noiseSrc.start();
      this.skidGain = sGain;

      this.initialized = true;
    } catch {
      // Ignore Web Audio blocks gracefully
    }
  }

  public setMuted(mute: boolean): void {
    this.muted = mute;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(mute ? 0 : 0.28, this.ctx.currentTime, 0.04);
    }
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
      this.engineGain?.gain.setTargetAtTime(0, now, 0.05);
      this.turboGain?.gain.setTargetAtTime(0, now, 0.05);
      this.skidGain?.gain.setTargetAtTime(0, now, 0.05);
      return;
    }

    if (this.prevNitroActive && !nitroActive) {
      this.playBlowOff();
    }
    this.prevNitroActive = nitroActive;

    const rpmNorm = Math.max(0, Math.min(1, (rpm - 1000) / 7200));
    const baseFreq = 36 + rpmNorm * 118 + (nitroActive ? 14 : 0);
    this.oscPrimary.frequency.setTargetAtTime(baseFreq, now, 0.03);
    this.oscSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.03);

    this.engineFilter?.frequency.setTargetAtTime(
      240 + rpmNorm * 950 + throttle * 420 + (nitroActive ? 520 : 0),
      now,
      0.04
    );
    this.engineGain?.gain.setTargetAtTime(0.11 + throttle * 0.14 + (nitroActive ? 0.05 : 0), now, 0.05);

    // Turbo spool whine (surges during Nitro boost)
    const baseTurbo = Math.max(0, (rpmNorm - 0.48) * throttle) * 0.045;
    const turboAmt = nitroActive ? Math.max(baseTurbo, 0.088) : baseTurbo;
    const turboFreq = nitroActive ? 2550 + rpmNorm * 1750 : 1600 + rpmNorm * 1900;
    this.turboOsc?.frequency.setTargetAtTime(turboFreq, now, 0.04);
    this.turboGain?.gain.setTargetAtTime(turboAmt, now, 0.05);

    // Gravel skid
    this.skidGain?.gain.setTargetAtTime(Math.min(0.16, skidIntensity * 0.14), now, 0.04);
  }

  public playBlowOff(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || !this.noiseBuf || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.6;
    filter.frequency.setValueAtTime(3800, now);
    filter.frequency.exponentialRampToValueAtTime(1350, now + 0.22);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.19, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.25);
  }

  public playCoin(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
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
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  public playFuel(): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.24);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  public playImpact(strength: number): void {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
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
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
  }
}
