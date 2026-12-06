import * as THREE from 'three';
import {
  ReplayBoulderSnapshot,
  ReplayCameraMode,
  ReplayHazardSnapshot,
  ReplayRivalSnapshot,
} from './types';
import { normalizeShortestAngleDelta } from './ghost';
import {
  ReplayDamageSnapshot,
  createEmptyReplayDamageSnapshot,
} from './damage';

export const REPLAY_CAPACITY = 600; // 10.0 seconds at 60 Hz
export const REPLAY_SAMPLE_HZ = 60;
export const REPLAY_SAMPLE_DT = 1 / REPLAY_SAMPLE_HZ;

function createEmptyRivalSnapshot(): ReplayRivalSnapshot {
  return {
    active: false,
    vehicleId: 'baja-truck',
    colorHex: '#38BDF8',
    x: 0,
    y: 1,
    rot: 0,
    laneZ: 0,
    wheelCount: 2,
    wheelOffsets: [0, 0, 0],
    wheelSpins: [0, 0, 0],
    nitroIntensity: 0,
  };
}

function createEmptyHazardSnapshot(): ReplayHazardSnapshot {
  const boulders: ReplayBoulderSnapshot[] = [];
  for (let i = 0; i < 8; i++) {
    boulders.push({ active: false, x: 0, y: -9999, rot: 0, radius: 0.85 });
  }
  return {
    stormIntensity: 0,
    lightningGlow: 0,
    windSpeedMs: 0,
    windDirection: 0,
    geyserPulse: 0,
    boulders,
    collapsedPlankBits: 0,
    collapsedSpanStartX: -9999,
  };
}

export interface ReplayFrame {
  t: number;
  chassisX: number;
  chassisY: number;
  chassisRot: number;
  playerLaneZ: number;
  wheelCount: number;
  wheelOffsets: [number, number, number];
  wheelSpins: [number, number, number];
  wheelGrounded: [boolean, boolean, boolean];
  nitroIntensity: number;
  brakeGlow: number;
  headlightIntensity: number;
  camPosX: number;
  camPosY: number;
  camPosZ: number;
  camTargetX: number;
  camTargetY: number;
  camTargetZ: number;
  camFov: number;
  hasGhost: boolean;
  ghostX: number;
  ghostY: number;
  ghostRot: number;
  ghostWheelOffsets: [number, number, number];
  ghostWheelSpin: number;
  ghostBoost: boolean;
  rivals: [ReplayRivalSnapshot, ReplayRivalSnapshot, ReplayRivalSnapshot];
  hazards: ReplayHazardSnapshot;
  damage: ReplayDamageSnapshot;
}

function createEmptyReplayFrame(): ReplayFrame {
  return {
    t: 0,
    chassisX: 0,
    chassisY: 1,
    chassisRot: 0,
    playerLaneZ: 0,
    wheelCount: 2,
    wheelOffsets: [0, 0, 0],
    wheelSpins: [0, 0, 0],
    wheelGrounded: [true, true, false],
    nitroIntensity: 0,
    brakeGlow: 0,
    headlightIntensity: 0,
    camPosX: -4,
    camPosY: 4,
    camPosZ: 17,
    camTargetX: 3,
    camTargetY: 1.5,
    camTargetZ: 0,
    camFov: 48,
    hasGhost: false,
    ghostX: 0,
    ghostY: 1,
    ghostRot: 0,
    ghostWheelOffsets: [0, 0, 0],
    ghostWheelSpin: 0,
    ghostBoost: false,
    rivals: [
      createEmptyRivalSnapshot(),
      createEmptyRivalSnapshot(),
      createEmptyRivalSnapshot(),
    ],
    hazards: createEmptyHazardSnapshot(),
    damage: createEmptyReplayDamageSnapshot(),
  };
}

export class ReplayRingBuffer {
  private readonly frames: ReplayFrame[];
  private writeHead = 0;
  private validCount = 0;
  private accum = 0;
  private trackId: string | null = null;

  constructor(capacity = REPLAY_CAPACITY) {
    this.frames = [];
    for (let i = 0; i < capacity; i++) {
      this.frames.push(createEmptyReplayFrame());
    }
  }

  public get customTrackId(): string | null {
    return this.trackId;
  }

  public setTrackScope(customTrackId: string | null): void {
    if (this.trackId !== customTrackId) {
      this.trackId = customTrackId;
      this.reset();
    }
  }

  public get capacity(): number {
    return this.frames.length;
  }

  public get count(): number {
    return this.validCount;
  }

  public getMinOffsetSec(): number {
    if (this.validCount <= 1) return 0;
    return -((this.validCount - 1) * REPLAY_SAMPLE_DT);
  }

  public reset(): void {
    this.writeHead = 0;
    this.validCount = 0;
    this.accum = 0;
  }

  public recordStep(dt: number, writer: (slot: ReplayFrame) => void): boolean {
    if (dt <= 0) return false;
    this.accum += dt;
    if (this.accum < REPLAY_SAMPLE_DT && this.validCount > 0) {
      return false;
    }
    while (this.accum >= REPLAY_SAMPLE_DT || this.validCount === 0) {
      if (this.accum >= REPLAY_SAMPLE_DT) this.accum -= REPLAY_SAMPLE_DT;
      const slot = this.frames[this.writeHead];
      writer(slot);
      this.writeHead = (this.writeHead + 1) % this.frames.length;
      if (this.validCount < this.frames.length) {
        this.validCount++;
      }
      if (this.accum < REPLAY_SAMPLE_DT) break;
    }
    return true;
  }

  private getChronologicalFrame(idx: number): ReplayFrame {
    const cap = this.frames.length;
    const start = (this.writeHead - this.validCount + cap) % cap;
    return this.frames[(start + idx) % cap];
  }

  public sampleAtOffset(offsetSec: number, out: ReplayFrame): boolean {
    if (this.validCount === 0) return false;
    if (this.validCount === 1) {
      const f = this.getChronologicalFrame(0);
      this.copyFrame(f, out);
      return true;
    }

    const minOffset = this.getMinOffsetSec();
    const clampedOffset = Math.max(minOffset, Math.min(0, offsetSec));
    const exactPos = Math.max(
      0,
      Math.min(this.validCount - 1, (this.validCount - 1) + clampedOffset * REPLAY_SAMPLE_HZ)
    );
    const i0 = Math.floor(exactPos);
    const i1 = Math.min(this.validCount - 1, i0 + 1);
    const alpha = exactPos - i0;

    const a = this.getChronologicalFrame(i0);
    const b = this.getChronologicalFrame(i1);

    const lerp = (u: number, v: number) => u + (v - u) * alpha;

    out.t = lerp(a.t, b.t);
    out.chassisX = lerp(a.chassisX, b.chassisX);
    out.chassisY = lerp(a.chassisY, b.chassisY);
    out.chassisRot = a.chassisRot + normalizeShortestAngleDelta(a.chassisRot, b.chassisRot) * alpha;
    out.playerLaneZ = lerp(a.playerLaneZ, b.playerLaneZ);
    out.wheelCount = a.wheelCount;
    for (let i = 0; i < 3; i++) {
      out.wheelOffsets[i] = lerp(a.wheelOffsets[i], b.wheelOffsets[i]);
      out.wheelSpins[i] = lerp(a.wheelSpins[i], b.wheelSpins[i]);
      out.wheelGrounded[i] = alpha < 0.5 ? a.wheelGrounded[i] : b.wheelGrounded[i];
      out.ghostWheelOffsets[i] = lerp(a.ghostWheelOffsets[i], b.ghostWheelOffsets[i]);
    }
    out.nitroIntensity = lerp(a.nitroIntensity, b.nitroIntensity);
    out.brakeGlow = lerp(a.brakeGlow, b.brakeGlow);
    out.headlightIntensity = lerp(a.headlightIntensity, b.headlightIntensity);
    out.camPosX = lerp(a.camPosX, b.camPosX);
    out.camPosY = lerp(a.camPosY, b.camPosY);
    out.camPosZ = lerp(a.camPosZ, b.camPosZ);
    out.camTargetX = lerp(a.camTargetX, b.camTargetX);
    out.camTargetY = lerp(a.camTargetY, b.camTargetY);
    out.camTargetZ = lerp(a.camTargetZ, b.camTargetZ);
    out.camFov = lerp(a.camFov, b.camFov);

    out.hasGhost = alpha < 0.5 ? a.hasGhost : b.hasGhost;
    out.ghostX = lerp(a.ghostX, b.ghostX);
    out.ghostY = lerp(a.ghostY, b.ghostY);
    out.ghostRot = a.ghostRot + normalizeShortestAngleDelta(a.ghostRot, b.ghostRot) * alpha;
    out.ghostWheelSpin = lerp(a.ghostWheelSpin, b.ghostWheelSpin);
    out.ghostBoost = alpha < 0.5 ? a.ghostBoost : b.ghostBoost;

    if (out.rivals && a.rivals && b.rivals) {
      for (let i = 0; i < 3; i++) {
        const ra = a.rivals[i];
        const rb = b.rivals[i];
        const ro = out.rivals[i];
        ro.active = alpha < 0.5 ? ra.active : rb.active;
        ro.vehicleId = ra.vehicleId;
        ro.colorHex = ra.colorHex;
        ro.x = lerp(ra.x, rb.x);
        ro.y = lerp(ra.y, rb.y);
        ro.rot = ra.rot + normalizeShortestAngleDelta(ra.rot, rb.rot) * alpha;
        ro.laneZ = lerp(ra.laneZ, rb.laneZ);
        ro.wheelCount = ra.wheelCount;
        for (let w = 0; w < 3; w++) {
          ro.wheelOffsets[w] = lerp(ra.wheelOffsets[w], rb.wheelOffsets[w]);
          ro.wheelSpins[w] = lerp(ra.wheelSpins[w], rb.wheelSpins[w]);
        }
        ro.nitroIntensity = lerp(ra.nitroIntensity, rb.nitroIntensity);
      }
    }

    if (out.hazards && a.hazards && b.hazards) {
      out.hazards.stormIntensity = lerp(a.hazards.stormIntensity, b.hazards.stormIntensity);
      out.hazards.lightningGlow = lerp(a.hazards.lightningGlow, b.hazards.lightningGlow);
      out.hazards.windSpeedMs = lerp(a.hazards.windSpeedMs, b.hazards.windSpeedMs);
      out.hazards.windDirection = alpha < 0.5 ? a.hazards.windDirection : b.hazards.windDirection;
      out.hazards.geyserPulse = lerp(a.hazards.geyserPulse, b.hazards.geyserPulse);
      out.hazards.collapsedPlankBits =
        alpha < 0.5 ? a.hazards.collapsedPlankBits : b.hazards.collapsedPlankBits;
      out.hazards.collapsedSpanStartX =
        alpha < 0.5 ? a.hazards.collapsedSpanStartX : b.hazards.collapsedSpanStartX;
      for (let i = 0; i < 8; i++) {
        const ba = a.hazards.boulders[i];
        const bb = b.hazards.boulders[i];
        const bo = out.hazards.boulders[i];
        if (!ba || !bb || !bo) continue;
        bo.active = alpha < 0.5 ? ba.active : bb.active;
        bo.x = ba.active && bb.active ? lerp(ba.x, bb.x) : (alpha < 0.5 ? ba.x : bb.x);
        bo.y = ba.active && bb.active ? lerp(ba.y, bb.y) : (alpha < 0.5 ? ba.y : bb.y);
        bo.rot = ba.active && bb.active ? lerp(ba.rot, bb.rot) : (alpha < 0.5 ? ba.rot : bb.rot);
        bo.radius = alpha < 0.5 ? ba.radius : bb.radius;
      }
    }
    if (out.damage && a.damage && b.damage) {
      out.damage.engine = lerp(a.damage.engine, b.damage.engine);
      out.damage.suspension = lerp(a.damage.suspension, b.damage.suspension);
      out.damage.tires = lerp(a.damage.tires, b.damage.tires);
      out.damage.chassis = lerp(a.damage.chassis, b.damage.chassis);
      out.damage.smokeIntensity = lerp(a.damage.smokeIntensity, b.damage.smokeIntensity);
      out.damage.rideHeightScale = lerp(a.damage.rideHeightScale, b.damage.rideHeightScale);
    }
    return true;
  }

  private copyFrame(src: ReplayFrame, dst: ReplayFrame): void {
    dst.t = src.t;
    dst.chassisX = src.chassisX;
    dst.chassisY = src.chassisY;
    dst.chassisRot = src.chassisRot;
    dst.playerLaneZ = src.playerLaneZ;
    dst.wheelCount = src.wheelCount;
    for (let i = 0; i < 3; i++) {
      dst.wheelOffsets[i] = src.wheelOffsets[i];
      dst.wheelSpins[i] = src.wheelSpins[i];
      dst.wheelGrounded[i] = src.wheelGrounded[i];
      dst.ghostWheelOffsets[i] = src.ghostWheelOffsets[i];
    }
    dst.nitroIntensity = src.nitroIntensity;
    dst.brakeGlow = src.brakeGlow;
    dst.headlightIntensity = src.headlightIntensity;
    dst.camPosX = src.camPosX;
    dst.camPosY = src.camPosY;
    dst.camPosZ = src.camPosZ;
    dst.camTargetX = src.camTargetX;
    dst.camTargetY = src.camTargetY;
    dst.camTargetZ = src.camTargetZ;
    dst.camFov = src.camFov;
    dst.hasGhost = src.hasGhost;
    dst.ghostX = src.ghostX;
    dst.ghostY = src.ghostY;
    dst.ghostRot = src.ghostRot;
    dst.ghostWheelSpin = src.ghostWheelSpin;
    dst.ghostBoost = src.ghostBoost;
    if (dst.rivals && src.rivals) {
      for (let i = 0; i < 3; i++) {
        const rs = src.rivals[i];
        const rd = dst.rivals[i];
        rd.active = rs.active;
        rd.vehicleId = rs.vehicleId;
        rd.colorHex = rs.colorHex;
        rd.x = rs.x;
        rd.y = rs.y;
        rd.rot = rs.rot;
        rd.laneZ = rs.laneZ;
        rd.wheelCount = rs.wheelCount;
        for (let w = 0; w < 3; w++) {
          rd.wheelOffsets[w] = rs.wheelOffsets[w];
          rd.wheelSpins[w] = rs.wheelSpins[w];
        }
        rd.nitroIntensity = rs.nitroIntensity;
      }
    }
    if (dst.hazards && src.hazards) {
      dst.hazards.stormIntensity = src.hazards.stormIntensity;
      dst.hazards.lightningGlow = src.hazards.lightningGlow;
      dst.hazards.windSpeedMs = src.hazards.windSpeedMs;
      dst.hazards.windDirection = src.hazards.windDirection;
      dst.hazards.geyserPulse = src.hazards.geyserPulse;
      dst.hazards.collapsedPlankBits = src.hazards.collapsedPlankBits;
      dst.hazards.collapsedSpanStartX = src.hazards.collapsedSpanStartX;
      for (let i = 0; i < 8; i++) {
        const bs = src.hazards.boulders[i];
        const bd = dst.hazards.boulders[i];
        if (!bs || !bd) continue;
        bd.active = bs.active;
        bd.x = bs.x;
        bd.y = bs.y;
        bd.rot = bs.rot;
        bd.radius = bs.radius;
      }
    }
    if (dst.damage && src.damage) {
      dst.damage.engine = src.damage.engine;
      dst.damage.suspension = src.damage.suspension;
      dst.damage.tires = src.damage.tires;
      dst.damage.chassis = src.damage.chassis;
      dst.damage.smokeIntensity = src.damage.smokeIntensity;
      dst.damage.rideHeightScale = src.damage.rideHeightScale;
    }
  }
}

export interface LiveStateSnapshot {
  x: number;
  y: number;
  angle: number;
  wheelOffsets: number[];
  wheelSpins: number[];
  camPos: THREE.Vector3;
  camTarget: THREE.Vector3;
  camFov: number;
  nightFactor: number;
}

export interface ReplayCallbacks {
  onOpenPhotoMode: () => void;
  onExitReplay: () => void;
  onStateChange: () => void;
}

export class ReplayController {
  public readonly buffer = new ReplayRingBuffer();
  public readonly sampledFrame = createEmptyReplayFrame();

  public active = false;
  public playing = true;
  public speed: 0.25 | 0.5 | 1.0 = 0.5;
  public offsetSec = 0;
  public cameraMode: ReplayCameraMode = 'recorded';
  public openedFromGameOver = false;
  public savedLiveSnapshot: LiveStateSnapshot | null = null;

  private readonly cb: ReplayCallbacks;
  private readonly barEl: HTMLElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly scrubberEl: HTMLInputElement;
  private readonly timeLabelEl: HTMLElement;
  private readonly minTimeLabelEl: HTMLElement;
  private readonly camSelectEl: HTMLSelectElement;
  private readonly photoBtn: HTMLButtonElement;
  private readonly exitBtn: HTMLButtonElement;
  private readonly speedBtns = new Map<0.25 | 0.5 | 1.0, HTMLButtonElement>();
  private scrubbing = false;

  constructor(container: HTMLElement, callbacks: ReplayCallbacks) {
    this.cb = callbacks;

    this.barEl = document.createElement('div');
    this.barEl.dataset.el = 'replay-bar';
    this.barEl.className =
      'fixed bottom-5 left-1/2 -translate-x-1/2 z-30 hidden max-w-[96vw] hud-glass-strong rounded-2xl px-4 py-2.5 flex-col gap-2 pointer-events-auto';
    this.barEl.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex items-center gap-2">
          <span class="text-[11px] font-black tracking-[0.16em] uppercase text-cyan-300 whitespace-nowrap">Action Replay</span>
          <button data-replay="play" type="button" aria-label="Play or Pause Replay" class="cursor-pointer px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-black uppercase tracking-wider transition whitespace-nowrap">
            Pause [Space]
          </button>
        </div>

        <div class="flex items-center gap-1">
          <button data-replay-speed="0.25" type="button" class="cursor-pointer px-2 py-1 rounded-md border border-white/15 bg-white/5 text-[11px] font-bold text-slate-200 transition">0.25×</button>
          <button data-replay-speed="0.5" type="button" class="cursor-pointer px-2 py-1 rounded-md border border-white/15 bg-white/5 text-[11px] font-bold text-slate-200 transition">0.5×</button>
          <button data-replay-speed="1" type="button" class="cursor-pointer px-2 py-1 rounded-md border border-white/15 bg-white/5 text-[11px] font-bold text-slate-200 transition">1.0×</button>
        </div>

        <div class="flex items-center gap-1.5">
          <select data-replay="cam" aria-label="Replay Camera Mode" class="cursor-pointer rounded-lg border border-white/15 bg-slate-900/95 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-slate-100">
            <option value="recorded">Recorded Cam</option>
            <option value="action">2.5D Action</option>
            <option value="chase">Cinematic Chase</option>
            <option value="director">Auto-Director</option>
          </select>

          <button data-replay="photo" type="button" class="cursor-pointer px-2.5 py-1 rounded-lg border border-amber-400/45 bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-extrabold tracking-wider uppercase text-amber-300 transition whitespace-nowrap">
            Photo [P]
          </button>

          <button data-replay="exit" type="button" class="cursor-pointer px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold tracking-wider uppercase transition whitespace-nowrap">
            Exit [V]
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2.5">
        <span data-replay="min-time" class="text-[10px] font-bold tabular-nums text-slate-400 w-11 text-left">-10.0s</span>
        <input data-replay="scrubber" aria-label="Replay Timeline Scrubber" type="range" min="-10" max="0" step="0.01" value="-4" class="flex-1 min-w-[200px] sm:min-w-[340px] accent-cyan-400 cursor-pointer" />
        <span data-replay="cur-time" class="text-[11px] font-black tabular-nums text-cyan-300 w-14 text-right">-00.00s</span>
      </div>
    `;
    container.appendChild(this.barEl);

    this.playBtn = this.barEl.querySelector('[data-replay="play"]')!;
    this.scrubberEl = this.barEl.querySelector('[data-replay="scrubber"]')!;
    this.timeLabelEl = this.barEl.querySelector('[data-replay="cur-time"]')!;
    this.minTimeLabelEl = this.barEl.querySelector('[data-replay="min-time"]')!;
    this.camSelectEl = this.barEl.querySelector('[data-replay="cam"]')!;
    this.photoBtn = this.barEl.querySelector('[data-replay="photo"]')!;
    this.exitBtn = this.barEl.querySelector('[data-replay="exit"]')!;

    for (const sp of [0.25, 0.5, 1.0] as const) {
      const btn = this.barEl.querySelector(`[data-replay-speed="${sp}"]`) as HTMLButtonElement;
      this.speedBtns.set(sp, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.speed = sp;
        this.syncControlsUi();
        this.cb.onStateChange();
      });
    }

    this.playBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.togglePlayPause();
    });

    this.scrubberEl.addEventListener('pointerdown', () => {
      this.scrubbing = true;
      this.playing = false;
      this.syncControlsUi();
    });
    this.scrubberEl.addEventListener('input', () => {
      this.playing = false;
      this.offsetSec = Number(this.scrubberEl.value);
      this.syncControlsUi();
    });
    window.addEventListener('pointerup', () => {
      this.scrubbing = false;
    });

    this.camSelectEl.addEventListener('change', () => {
      this.cameraMode = this.camSelectEl.value as ReplayCameraMode;
      this.camSelectEl.blur();
      this.cb.onStateChange();
    });

    this.photoBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onOpenPhotoMode();
    });

    this.exitBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onExitReplay();
    });
  }

  public canEnter(): boolean {
    return this.buffer.count >= 2;
  }

  public enter(liveSnapshot: LiveStateSnapshot, fromGameOver: boolean): boolean {
    if (!this.canEnter()) return false;
    this.active = true;
    this.openedFromGameOver = fromGameOver;
    this.savedLiveSnapshot = liveSnapshot;
    this.playing = true;
    const minOff = this.buffer.getMinOffsetSec();
    this.offsetSec = minOff;
    this.cameraMode = 'recorded';

    document.body.dataset.replay = 'true';
    this.showBar(true);
    this.syncControlsUi();
    return true;
  }

  public showBar(visible: boolean): void {
    this.barEl.classList.toggle('hidden', !this.active || !visible);
    this.barEl.classList.toggle('flex', this.active && visible);
  }

  public exit(): LiveStateSnapshot | null {
    const snap = this.savedLiveSnapshot;
    this.active = false;
    this.playing = true;
    this.savedLiveSnapshot = null;
    delete document.body.dataset.replay;
    this.showBar(false);
    return snap;
  }

  public togglePlayPause(): void {
    if (!this.active) return;
    if (!this.playing && this.offsetSec >= -0.02) {
      this.offsetSec = this.buffer.getMinOffsetSec();
    }
    this.playing = !this.playing;
    this.syncControlsUi();
    this.cb.onStateChange();
  }

  public setSpeed(speed: 0.25 | 0.5 | 1.0): void {
    if (!this.active) return;
    this.speed = speed;
    this.syncControlsUi();
    this.cb.onStateChange();
  }

  public stepPausedFrames(deltaFrames: number): void {
    if (!this.active) return;
    this.playing = false;
    const minOff = this.buffer.getMinOffsetSec();
    this.offsetSec = Math.max(minOff, Math.min(0, this.offsetSec + deltaFrames * REPLAY_SAMPLE_DT));
    this.buffer.sampleAtOffset(this.offsetSec, this.sampledFrame);
    this.syncControlsUi();
    this.cb.onStateChange();
  }

  public step(rawDt: number): ReplayFrame {
    const minOff = this.buffer.getMinOffsetSec();
    if (this.playing && !this.scrubbing) {
      this.offsetSec += rawDt * this.speed;
      if (this.offsetSec >= 0) {
        this.offsetSec = 0;
        this.playing = false;
      }
    }
    this.offsetSec = Math.max(minOff, Math.min(0, this.offsetSec));
    this.buffer.sampleAtOffset(this.offsetSec, this.sampledFrame);
    this.syncControlsUi();
    return this.sampledFrame;
  }

  public sampleCurrent(): ReplayFrame {
    this.buffer.sampleAtOffset(this.offsetSec, this.sampledFrame);
    return this.sampledFrame;
  }

  private syncControlsUi(): void {
    const minOff = this.buffer.getMinOffsetSec();
    this.scrubberEl.min = minOff.toFixed(2);
    this.scrubberEl.max = '0';
    if (!this.scrubbing) {
      this.scrubberEl.value = this.offsetSec.toFixed(2);
    }

    const absVal = Math.abs(this.offsetSec);
    const formatted = absVal < 10 ? `-0${absVal.toFixed(2)}s` : `-${absVal.toFixed(2)}s`;
    this.timeLabelEl.textContent = formatted;
    this.minTimeLabelEl.textContent = `${minOff.toFixed(1)}s`;
    this.playBtn.textContent = this.playing ? 'Pause [Space]' : 'Play [Space]';
    this.camSelectEl.value = this.cameraMode;

    for (const [sp, btn] of this.speedBtns.entries()) {
      btn.classList.toggle('hud-option-active', sp === this.speed);
    }
  }
}
