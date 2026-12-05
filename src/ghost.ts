import * as THREE from 'three';
import {
  BIOMES,
  BiomeId,
  VehicleId,
  normalizeBiomeId,
  normalizeVehicleId,
} from './types';
import { SharedVehicleTextures } from './textures';
import { VehicleRig } from './vehicleMesh';
import { terrainHeightAt } from './terrain';
import { VehiclePhysics } from './physics';

const ALL_BIOME_IDS = Object.keys(BIOMES) as BiomeId[];

export const GHOST_STORAGE_KEY = 'apex_ridge_ghosts_v1';
export const GHOST_ENABLED_KEY = 'apex_ridge_ghost_enabled_v1';
export const GHOST_SAMPLE_INTERVAL = 0.05; // 20 Hz
export const MAX_GHOST_FRAMES = 3600; // 3 minutes at 20 Hz
export const MIN_GHOST_SAVE_DISTANCE = 50;

export interface GhostFrame {
  t: number;
  x: number;
  y: number;
  rot: number;
  wheelOffsets: number[];
  wheelSpin: number;
  boost: boolean;
  pitchRate?: number;
}

export interface GhostRecord {
  biomeId: BiomeId;
  vehicleId: VehicleId;
  bestDistance: number;
  duration: number;
  savedAt: number;
  frames: GhostFrame[];
}

interface CompactGhostPayload {
  b: BiomeId;
  v: VehicleId;
  d: number;
  dur: number;
  s: number;
  wc: number;
  q: number[]; // Quantized stride: [t*100, x*100, y*100, rot*200, spin*100, boost01, ...wOff*100]
}

export function normalizeShortestAngleDelta(from: number, to: number): number {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function encodeGhostRecord(record: GhostRecord): CompactGhostPayload {
  const wc = record.frames[0]?.wheelOffsets.length || 2;
  const clampedFrames = record.frames.slice(0, MAX_GHOST_FRAMES);
  const q: number[] = [];
  for (let i = 0; i < clampedFrames.length; i++) {
    const f = clampedFrames[i];
    q.push(
      Math.round(f.t * 100),
      Math.round(f.x * 100),
      Math.round(f.y * 100),
      Math.round(f.rot * 200),
      Math.round(f.wheelSpin * 100),
      f.boost ? 1 : 0
    );
    for (let w = 0; w < wc; w++) {
      q.push(Math.round((f.wheelOffsets[w] ?? 0) * 100));
    }
  }
  return {
    b: record.biomeId,
    v: record.vehicleId,
    d: Math.round(record.bestDistance * 100) / 100,
    dur: Math.round(record.duration * 100) / 100,
    s: record.savedAt,
    wc,
    q,
  };
}

export function decodeGhostRecord(raw: unknown): GhostRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Omit<Partial<CompactGhostPayload>, 'b' | 'v'> & { b?: unknown; v?: unknown };
  const validB =
    p.b === 'alpine' ||
    p.b === 'volcanic' ||
    p.b === 'glacial' ||
    p.b === 'aurora' ||
    p.b === 'cyber-canyon' ||
    p.b === 'monsoon';
  const validV =
    p.v === 'trophy' ||
    p.v === 'buggy' ||
    p.v === 'crawler' ||
    p.v === 'baja-truck' ||
    p.v === 'rally-buggy' ||
    p.v === 'armored-6x6' ||
    p.v === 'cyber-rover' ||
    p.v === 'sand-rail';
  if (
    !validB ||
    !validV ||
    typeof p.d !== 'number' ||
    typeof p.dur !== 'number' ||
    typeof p.wc !== 'number' ||
    !Array.isArray(p.q)
  ) {
    return null;
  }
  const wc = Math.max(2, Math.min(3, Math.round(p.wc)));
  const stride = 6 + wc;
  const count = Math.min(MAX_GHOST_FRAMES, Math.floor(p.q.length / stride));
  if (count < 2) return null;

  const frames: GhostFrame[] = [];
  for (let i = 0; i < count; i++) {
    const base = i * stride;
    const wheelOffsets: number[] = [];
    for (let w = 0; w < wc; w++) {
      wheelOffsets.push((Number(p.q[base + 6 + w]) || 0) / 100);
    }
    frames.push({
      t: (Number(p.q[base]) || 0) / 100,
      x: (Number(p.q[base + 1]) || 0) / 100,
      y: (Number(p.q[base + 2]) || 0) / 100,
      rot: (Number(p.q[base + 3]) || 0) / 200,
      wheelSpin: (Number(p.q[base + 4]) || 0) / 100,
      boost: (Number(p.q[base + 5]) || 0) >= 1,
      wheelOffsets,
    });
  }

  return {
    biomeId: normalizeBiomeId(p.b),
    vehicleId: normalizeVehicleId(p.v),
    bestDistance: p.d,
    duration: p.dur,
    savedAt: typeof p.s === 'number' ? p.s : Date.now(),
    frames,
  };
}

export interface GhostSampleResult {
  frame: GhostFrame;
  finished: boolean;
  fadeAlpha: number;
}

export function sampleGhostAtTime(
  frames: readonly GhostFrame[],
  t: number,
  outWheelOffsets?: number[]
): GhostSampleResult | null {
  if (frames.length === 0) return null;
  const lastIdx = frames.length - 1;
  const first = frames[0];
  const last = frames[lastIdx];
  const wheelBuf = outWheelOffsets ?? [];

  if (t <= first.t) {
    wheelBuf.length = first.wheelOffsets.length;
    for (let i = 0; i < first.wheelOffsets.length; i++) wheelBuf[i] = first.wheelOffsets[i];
    return {
      frame: {
        t: first.t,
        x: first.x,
        y: first.y,
        rot: first.rot,
        wheelOffsets: wheelBuf,
        wheelSpin: first.wheelSpin,
        boost: first.boost,
      },
      finished: false,
      fadeAlpha: 1,
    };
  }

  if (t >= last.t) {
    wheelBuf.length = last.wheelOffsets.length;
    for (let i = 0; i < last.wheelOffsets.length; i++) wheelBuf[i] = last.wheelOffsets[i];
    const over = t - last.t;
    return {
      frame: {
        t: last.t,
        x: last.x,
        y: last.y,
        rot: last.rot,
        wheelOffsets: wheelBuf,
        wheelSpin: last.wheelSpin,
        boost: false,
      },
      finished: true,
      fadeAlpha: Math.max(0, 1 - over / 1.15),
    };
  }

  // Binary search bracketing frames
  let lo = 0;
  let hi = lastIdx;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid;
  }

  const f0 = frames[lo];
  const f1 = frames[hi];
  const span = Math.max(1e-5, f1.t - f0.t);
  const alpha = Math.max(0, Math.min(1, (t - f0.t) / span));

  const wc = f0.wheelOffsets.length;
  wheelBuf.length = wc;
  for (let i = 0; i < wc; i++) {
    const w0 = f0.wheelOffsets[i] ?? 0;
    const w1 = f1.wheelOffsets[i] ?? w0;
    wheelBuf[i] = w0 + (w1 - w0) * alpha;
  }

  const rotDelta = normalizeShortestAngleDelta(f0.rot, f1.rot);

  return {
    frame: {
      t,
      x: f0.x + (f1.x - f0.x) * alpha,
      y: f0.y + (f1.y - f0.y) * alpha,
      rot: f0.rot + rotDelta * alpha,
      wheelOffsets: wheelBuf,
      wheelSpin: f0.wheelSpin + (f1.wheelSpin - f0.wheelSpin) * alpha,
      boost: alpha < 0.5 ? f0.boost : f1.boost,
    },
    finished: false,
    fadeAlpha: 1,
  };
}

export class GhostStorage {
  private cache: Partial<Record<BiomeId, GhostRecord>> = {};
  private seededCache: Record<string, GhostRecord> = {};

  constructor(storage?: Pick<Storage, 'getItem' | 'setItem'>) {
    this.storageRef = storage;
    this.loadAll();
  }

  private storageRef?: Pick<Storage, 'getItem' | 'setItem'>;

  private getStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
    if (this.storageRef) return this.storageRef;
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      return null;
    }
  }

  private loadAll(): void {
    const ls = this.getStorage();
    if (!ls) return;
    try {
      const raw = ls.getItem(GHOST_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') return;
      for (const key of Object.keys(parsed)) {
        const decoded = decodeGhostRecord(parsed[key]);
        if (decoded) {
          if (key.includes(':')) {
            this.seededCache[key] = decoded;
          } else {
            const existing = this.cache[decoded.biomeId];
            if (!existing || decoded.bestDistance > existing.bestDistance) {
              this.cache[decoded.biomeId] = decoded;
            }
          }
        }
      }
    } catch {
      this.cache = {};
      this.seededCache = {};
    }
  }

  private persistAll(protectedBiome?: BiomeId): boolean {
    const ls = this.getStorage();
    if (!ls) return false;

    const serialize = () => {
      const payload: Record<string, CompactGhostPayload> = {};
      for (const b of ALL_BIOME_IDS) {
        const rec = this.cache[b];
        if (rec) payload[b] = encodeGhostRecord(rec);
      }
      for (const [k, rec] of Object.entries(this.seededCache)) {
        if (rec) payload[k] = encodeGhostRecord(rec);
      }
      return JSON.stringify(payload);
    };

    try {
      ls.setItem(GHOST_STORAGE_KEY, serialize());
      return true;
    } catch {
      // QuotaExceededError or blocked: prune oldest seeded or biome record other than protectedBiome
      const seedKeys = Object.keys(this.seededCache);
      if (seedKeys.length > 0) {
        delete this.seededCache[seedKeys[0]];
      } else {
        let oldestBiome: BiomeId | null = null;
        let oldestTs = Infinity;
        for (const b of ALL_BIOME_IDS) {
          if (b === protectedBiome) continue;
          const rec = this.cache[b];
          if (rec && rec.savedAt < oldestTs) {
            oldestTs = rec.savedAt;
            oldestBiome = b;
          }
        }
        if (oldestBiome) {
          delete this.cache[oldestBiome];
        }
      }
      try {
        ls.setItem(GHOST_STORAGE_KEY, serialize());
        return true;
      } catch {
        return false;
      }
    }
  }

  public getGhost(biomeId: BiomeId, seedCode?: string): GhostRecord | null {
    if (seedCode) {
      const seeded = this.seededCache[`${biomeId}:${seedCode}`];
      if (seedCode.startsWith('CUSTOM-')) {
        return seeded ?? null;
      }
      if (seeded) return seeded;
    }
    return this.cache[biomeId] ?? null;
  }

  public maybeSaveRun(
    biomeId: BiomeId,
    vehicleId: VehicleId,
    distance: number,
    frames: readonly GhostFrame[],
    seedCode?: string
  ): boolean {
    if (!Number.isFinite(distance) || distance < MIN_GHOST_SAVE_DISTANCE || frames.length < 2) {
      return false;
    }
    const seedKey = seedCode ? `${biomeId}:${seedCode}` : null;
    const existing = seedKey ? this.seededCache[seedKey] : this.cache[biomeId];
    if (existing && distance <= existing.bestDistance) {
      return false;
    }

    const copiedFrames: GhostFrame[] = frames.slice(0, MAX_GHOST_FRAMES).map((f) => ({
      t: f.t,
      x: f.x,
      y: f.y,
      rot: f.rot,
      wheelOffsets: [...f.wheelOffsets],
      wheelSpin: f.wheelSpin,
      boost: f.boost,
    }));
    const duration = copiedFrames[copiedFrames.length - 1].t;
    const record: GhostRecord = {
      biomeId,
      vehicleId,
      bestDistance: Math.round(distance * 100) / 100,
      duration,
      savedAt: Date.now(),
      frames: copiedFrames,
    };

    if (seedKey) {
      this.seededCache[seedKey] = record;
    } else {
      this.cache[biomeId] = record;
    }

    this.persistAll(biomeId);
    return true;
  }

  public clearAll(): void {
    this.cache = {};
    this.seededCache = {};
    const ls = this.getStorage();
    if (!ls) return;
    try {
      ls.setItem(GHOST_STORAGE_KEY, '{}');
    } catch {
      // Ignore
    }
  }
}

export function loadGhostEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const val = localStorage.getItem(GHOST_ENABLED_KEY);
    return val === null ? true : val !== 'false';
  } catch {
    return true;
  }
}

export function saveGhostEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(GHOST_ENABLED_KEY, String(enabled));
  } catch {
    // Ignore storage block
  }
}

const HOLO_VERTEX_SHADER = `
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const HOLO_FRAGMENT_SHADER = `
  uniform float uTime;
  uniform float uBoost;
  uniform float uDistToPlayer;
  uniform float uFadeOut;
  uniform vec3 uRimColor;
  uniform vec3 uCoreColor;
  uniform vec3 uBoostColor;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;

  void main() {
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float fresnel = pow(1.0 - clamp(abs(dot(normalize(vWorldNormal), viewDir)), 0.0, 1.0), 2.4);
    float scan = 0.85 + 0.15 * sin(vWorldPos.y * 28.0 - uTime * 9.0);

    vec3 rim = mix(uRimColor, uBoostColor, uBoost * 0.72);
    float boostPulse = 1.0 + uBoost * (0.35 + 0.1 * sin(uTime * 18.0));
    vec3 col = mix(uCoreColor * 0.58, rim * 1.25 * boostPulse, fresnel) * scan;

    float overlapGuard = smoothstep(0.6, 3.2, uDistToPlayer);
    float baseAlpha = (0.14 + fresnel * 0.76) * (1.0 + uBoost * 0.22);
    float alpha = clamp(baseAlpha * overlapGuard * uFadeOut, 0.0, 0.9);

    gl_FragColor = vec4(col, alpha);
  }
`;

export class GhostController {
  public readonly root = new THREE.Group();
  public readonly storage = new GhostStorage();
  public enabled: boolean;

  private readonly textures: SharedVehicleTextures;
  private holoMat: THREE.ShaderMaterial;
  private holoUniforms: {
    uTime: { value: number };
    uBoost: { value: number };
    uDistToPlayer: { value: number };
    uFadeOut: { value: number };
    uRimColor: { value: THREE.Color };
    uCoreColor: { value: THREE.Color };
    uBoostColor: { value: THREE.Color };
  };

  private ghostRig: VehicleRig | null = null;
  private ghostRigVehicle: VehicleId | null = null;
  private activeRecord: GhostRecord | null = null;

  // Record-distance holographic pylon marker
  private pylonGroup: THREE.Group | null = null;
  private pylonMat: THREE.MeshBasicMaterial | null = null;
  private pylonLabelMat: THREE.SpriteMaterial | null = null;
  private pylonLabelTex: THREE.CanvasTexture | null = null;

  // Recording state for the active player run
  private recordingFrames: GhostFrame[] = [];
  private recordElapsed = 0;
  private nextSampleAt = 0;

  // Current playback snapshot (read by HUD & Replay ring buffer)
  public currentActive = false;
  public currentX = 0;
  public currentY = 0;
  public currentRot = 0;
  public currentWheelOffsets: number[] = [0, 0, 0];
  public currentWheelSpin = 0;
  public currentBoost = false;
  public currentDeltaMeters: number | null = null;
  private readonly wheelSampleScratch: number[] = [];
  private readonly wheelSpinScratch: number[] = [0, 0, 0];

  constructor(textures: SharedVehicleTextures) {
    this.textures = textures;
    this.enabled = loadGhostEnabled();

    this.holoUniforms = {
      uTime: { value: 0 },
      uBoost: { value: 0 },
      uDistToPlayer: { value: 10 },
      uFadeOut: { value: 1 },
      uRimColor: { value: new THREE.Color('#38f9ff') },
      uCoreColor: { value: new THREE.Color('#7b5cff') },
      uBoostColor: { value: new THREE.Color('#ff4fd8') },
    };

    this.holoMat = new THREE.ShaderMaterial({
      uniforms: this.holoUniforms,
      vertexShader: HOLO_VERTEX_SHADER,
      fragmentShader: HOLO_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
    });
  }

  public setEnabled(enabled: boolean, activeBiome: BiomeId, seedCode?: string): void {
    this.enabled = enabled;
    saveGhostEnabled(enabled);
    if (!enabled) {
      this.disposeGhostVisuals();
      this.currentActive = false;
      this.currentDeltaMeters = null;
    } else {
      this.loadBiomeGhost(activeBiome, seedCode);
    }
  }

  public loadBiomeGhost(biomeId: BiomeId, seedCode?: string): void {
    this.activeRecord = this.storage.getGhost(biomeId, seedCode);
    if (!this.enabled || !this.activeRecord) {
      this.disposeGhostVisuals();
      this.currentActive = false;
      this.currentDeltaMeters = null;
      return;
    }

    if (!this.ghostRig || this.ghostRigVehicle !== this.activeRecord.vehicleId) {
      this.disposeGhostRig();
      this.ghostRig = new VehicleRig(this.textures, this.activeRecord.vehicleId, { isGhost: true });
      this.ghostRig.applyHologramMaterial(this.holoMat);
      this.ghostRigVehicle = this.activeRecord.vehicleId;
      this.root.add(this.ghostRig.root);
    }
    this.rebuildPylon(this.activeRecord.bestDistance);
    this.currentActive = true;
    this.ghostRig.root.visible = true;
  }

  private rebuildPylon(bestDist: number): void {
    this.disposePylon();
    const gy = terrainHeightAt(bestDist);
    const group = new THREE.Group();
    group.position.set(bestDist, gy, -2.1);

    const beamGeo = new THREE.CylinderGeometry(0.06, 0.14, 4.4, 12, 1, true);
    this.pylonMat = new THREE.MeshBasicMaterial({
      color: 0x38f9ff,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(beamGeo, this.pylonMat);
    beam.position.y = 2.2;
    group.add(beam);

    const ringGeo = new THREE.TorusGeometry(0.45, 0.04, 8, 24);
    ringGeo.rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, this.pylonMat);
    ring.position.y = 0.08;
    group.add(ring);

    // Canvas sprite label: BEST • XXXm
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgba(8, 16, 30, 0.84)';
    ctx.strokeStyle = 'rgba(56, 249, 255, 0.85)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(8, 8, 240, 48, 12);
    ctx.fill();
    ctx.stroke();
    ctx.font = '800 22px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#38f9ff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`BEST • ${Math.round(bestDist)}m`, 128, 33);

    this.pylonLabelTex = new THREE.CanvasTexture(canvas);
    this.pylonLabelTex.colorSpace = THREE.SRGBColorSpace;
    this.pylonLabelMat = new THREE.SpriteMaterial({
      map: this.pylonLabelTex,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(this.pylonLabelMat);
    sprite.position.set(0, 4.9, 0);
    sprite.scale.set(3.2, 0.8, 1);
    group.add(sprite);

    this.pylonGroup = group;
    this.root.add(group);
  }

  public startNewRun(biomeId: BiomeId, seedCode?: string): void {
    this.recordingFrames.length = 0;
    this.recordElapsed = 0;
    this.nextSampleAt = 0;
    this.loadBiomeGhost(biomeId, seedCode);
  }

  public recordStep(physics: VehiclePhysics, dt: number): void {
    if (dt <= 0) return;
    this.recordElapsed += dt;
    if (this.recordElapsed < this.nextSampleAt) return;
    if (this.recordingFrames.length >= MAX_GHOST_FRAMES) return;

    this.nextSampleAt += GHOST_SAMPLE_INTERVAL;
    const wheelOffsets = physics.wheels.map((w) => w.compression);
    const wheelSpin = physics.wheels[0]?.spinAngle ?? 0;
    this.recordingFrames.push({
      t: this.recordElapsed,
      x: physics.x,
      y: physics.y,
      rot: physics.angle,
      wheelOffsets,
      wheelSpin,
      boost: physics.nitroActive,
      pitchRate: physics.angularVel,
    });
  }

  public finalizeRun(
    biomeId: BiomeId,
    vehicleId: VehicleId,
    distance: number,
    seedCode?: string
  ): boolean {
    const saved = this.storage.maybeSaveRun(biomeId, vehicleId, distance, this.recordingFrames, seedCode);
    if (saved && this.enabled) {
      this.loadBiomeGhost(biomeId, seedCode);
    }
    return saved;
  }

  public updatePlayback(
    playerX: number,
    playerY: number,
    runElapsedSec: number,
    visualTime: number,
    isPlayingPhase: boolean
  ): void {
    this.holoUniforms.uTime.value = visualTime;

    if (!this.enabled || !this.activeRecord || !this.ghostRig || !isPlayingPhase) {
      if (this.ghostRig) this.ghostRig.root.visible = false;
      if (this.pylonGroup) this.pylonGroup.visible = false;
      this.currentActive = false;
      this.currentDeltaMeters = null;
      return;
    }

    const sampled = sampleGhostAtTime(
      this.activeRecord.frames,
      runElapsedSec,
      this.wheelSampleScratch
    );
    if (!sampled) {
      this.ghostRig.root.visible = false;
      this.currentActive = false;
      this.currentDeltaMeters = null;
      return;
    }

    this.currentActive = true;
    const f = sampled.frame;
    this.currentX = f.x;
    this.currentY = f.y;
    this.currentRot = f.rot;
    for (let i = 0; i < 3; i++) {
      this.currentWheelOffsets[i] = f.wheelOffsets[i] ?? 0;
    }
    this.currentWheelSpin = f.wheelSpin;
    this.currentBoost = f.boost;

    const compareX = sampled.finished ? this.activeRecord.bestDistance : f.x;
    this.currentDeltaMeters = playerX - compareX;

    const distToPlayer = Math.hypot(playerX - f.x, playerY - f.y);
    this.holoUniforms.uDistToPlayer.value = distToPlayer;
    this.holoUniforms.uFadeOut.value = sampled.fadeAlpha;
    const targetBoost = f.boost ? 1.0 : 0.0;
    this.holoUniforms.uBoost.value += (targetBoost - this.holoUniforms.uBoost.value) * 0.25;

    this.ghostRig.root.visible = sampled.fadeAlpha > 0.02;
    if (this.ghostRig.root.visible) {
      this.wheelSpinScratch[0] = f.wheelSpin;
      this.wheelSpinScratch[1] = f.wheelSpin;
      this.wheelSpinScratch[2] = f.wheelSpin;
      this.ghostRig.syncPose(
        f.x,
        f.y,
        f.rot,
        f.wheelOffsets,
        this.wheelSpinScratch,
        0,
        false
      );
    }

    if (this.pylonGroup && this.pylonMat && this.pylonLabelMat) {
      this.pylonGroup.visible = true;
      const pulse = sampled.finished ? 0.52 + 0.14 * Math.sin(visualTime * 4) : 0.24;
      this.pylonMat.opacity = pulse;
      this.pylonLabelMat.opacity = sampled.finished ? 0.92 : 0.45;
    }
  }

  public applyReplayPose(
    active: boolean,
    x: number,
    y: number,
    rot: number,
    wheelOffsets: readonly number[],
    wheelSpin: number,
    boost: boolean,
    playerX: number,
    playerY: number,
    visualTime: number
  ): void {
    this.holoUniforms.uTime.value = visualTime;
    if (!active || !this.enabled || !this.ghostRig) {
      if (this.ghostRig) this.ghostRig.root.visible = false;
      return;
    }
    this.ghostRig.root.visible = true;
    this.holoUniforms.uDistToPlayer.value = Math.hypot(playerX - x, playerY - y);
    this.holoUniforms.uFadeOut.value = 1.0;
    this.holoUniforms.uBoost.value = boost ? 1.0 : 0.0;
    this.wheelSpinScratch[0] = wheelSpin;
    this.wheelSpinScratch[1] = wheelSpin;
    this.wheelSpinScratch[2] = wheelSpin;
    this.ghostRig.syncPose(x, y, rot, wheelOffsets, this.wheelSpinScratch, 0, false);
  }

  public getRecordDistance(): number {
    return this.activeRecord?.bestDistance ?? 0;
  }

  private disposeGhostRig(): void {
    if (this.ghostRig) {
      this.root.remove(this.ghostRig.root);
      this.ghostRig.dispose();
      this.ghostRig = null;
      this.ghostRigVehicle = null;
    }
  }

  private disposePylon(): void {
    if (this.pylonGroup) {
      this.root.remove(this.pylonGroup);
      this.pylonGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
        }
      });
      this.pylonGroup = null;
    }
    this.pylonMat?.dispose();
    this.pylonMat = null;
    this.pylonLabelMat?.dispose();
    this.pylonLabelMat = null;
    this.pylonLabelTex?.dispose();
    this.pylonLabelTex = null;
  }

  private disposeGhostVisuals(): void {
    this.disposeGhostRig();
    this.disposePylon();
  }

  public dispose(): void {
    this.disposeGhostVisuals();
    this.holoMat.dispose();
  }
}
