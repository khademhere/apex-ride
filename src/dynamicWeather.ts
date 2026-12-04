import * as THREE from 'three';
import {
  BiomeId,
  DynamicWeatherState,
  HazardConfig,
  HazardIntensity,
  StormStageId,
  WeatherMode,
  WeatherModeId,
} from './types';
import { createMulberry32, mixSeed } from './terrain';

export const HAZARDS_STORAGE_KEY = 'apex_ridge_hazards_v1';

export const DEFAULT_HAZARD_CONFIG: HazardConfig = {
  intensity: 'standard',
  weatherMode: 'dynamic-fronts',
  photosensitivitySafe: false,
};

export function normalizeWeatherMode(raw: unknown): WeatherModeId {
  if (raw === 'clear') return 'clear';
  if (raw === 'storm-lock') return 'storm-lock';
  // Legacy 'dynamic' migrates cleanly to 'dynamic-fronts'
  if (raw === 'dynamic-fronts' || raw === 'dynamic') return 'dynamic-fronts';
  return 'dynamic-fronts';
}

export function normalizeHazardIntensity(raw: unknown): HazardIntensity {
  if (raw === 'off' || raw === 'extreme' || raw === 'standard') return raw;
  return 'standard';
}

export function sanitizeHazardConfig(raw: unknown): HazardConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_HAZARD_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  return {
    intensity: normalizeHazardIntensity(obj.intensity),
    weatherMode: normalizeWeatherMode(obj.weatherMode),
    photosensitivitySafe: Boolean(obj.photosensitivitySafe),
  };
}

export function loadHazardConfig(): HazardConfig {
  try {
    const raw = localStorage.getItem(HAZARDS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_HAZARD_CONFIG };
    return sanitizeHazardConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_HAZARD_CONFIG };
  }
}

export function saveHazardConfig(config: HazardConfig): void {
  try {
    localStorage.setItem(HAZARDS_STORAGE_KEY, JSON.stringify(sanitizeHazardConfig(config)));
  } catch {
    // Ignore blocked storage
  }
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Deterministic 4-stage live weather front evaluator (Clear -> Overcast -> Peak Storm -> Sunbreak).
 * Cycle duration ranges smoothly between 90s and 140s keyed by Track Seed + Biome.
 * Zero allocations when `out` target object is reused.
 */
export function computeDynamicWeatherState(
  simTime: number,
  weatherMode: WeatherMode,
  biomeId: BiomeId,
  seedUint: number,
  intensity: HazardIntensity,
  out?: DynamicWeatherState
): DynamicWeatherState {
  const target: DynamicWeatherState = out ?? {
    mode: 'dynamic-fronts',
    stage: 'clear',
    stormIntensity: 0,
    cloudDensityMult: 1.0,
    cloudDarken: 0,
    puddleRoughness: 0.22,
    puddleOpacity: 0.6,
    globalGripMult: 1.0,
    precipDensity: 0,
    windSpeedMs: 0,
    windDirection: 0,
    lightningFlashDue: false,
    lightningGlow: 0,
    thunderDelaySec: 1.0,
  };

  const mode = normalizeWeatherMode(weatherMode);
  target.mode = mode;

  const seedRng = createMulberry32(mixSeed(seedUint, biomeId.length * 17, 0x776561));
  const cycleDuration = 90 + seedRng() * 50; // 90..140s
  const phaseOffset = seedRng() * cycleDuration;

  let stage: StormStageId = 'clear';
  let stormIntensity = 0;

  if (mode === 'clear') {
    stage = 'clear';
    stormIntensity = 0;
  } else if (mode === 'storm-lock') {
    stage = 'peak-storm';
    stormIntensity = 1.0;
  } else {
    const cyclePos = ((simTime + phaseOffset) % cycleDuration) / cycleDuration;
    if (cyclePos < 0.28) {
      // Clear: 0..28%
      stage = 'clear';
      stormIntensity = 0.08 * smoothstep01(cyclePos / 0.28);
    } else if (cyclePos < 0.56) {
      // Overcast: 28..56% (ramping from 0.08 -> 0.58)
      stage = 'overcast';
      const u = (cyclePos - 0.28) / 0.28;
      stormIntensity = 0.08 + 0.5 * smoothstep01(u);
    } else if (cyclePos < 0.84) {
      // Peak Storm: 56..84% (crests at 1.0)
      stage = 'peak-storm';
      const u = (cyclePos - 0.56) / 0.28;
      if (u < 0.25) {
        stormIntensity = 0.58 + 0.42 * smoothstep01(u / 0.25);
      } else if (u < 0.82) {
        stormIntensity = 1.0;
      } else {
        stormIntensity = 1.0 - 0.28 * smoothstep01((u - 0.82) / 0.18);
      }
    } else {
      // Sunbreak: 84..100% (fading 0.72 -> 0.0)
      stage = 'sunbreak';
      const u = (cyclePos - 0.84) / 0.16;
      stormIntensity = 0.72 * (1 - smoothstep01(u));
    }
  }

  target.stage = stage;
  target.stormIntensity = stormIntensity;

  // Cloud density & storm darkening
  target.cloudDensityMult = 0.85 + stormIntensity * 0.7;
  target.cloudDarken =
    stage === 'sunbreak' ? stormIntensity * 0.28 : stormIntensity * 0.72;

  // Wet puddle specularity & global tire grip scaling (1.00 -> 0.86)
  target.puddleRoughness = 0.22 - stormIntensity * 0.18; // 0.22 -> 0.04
  target.puddleOpacity = mode === 'clear' ? 0.56 : 0.62 + stormIntensity * 0.34;
  target.globalGripMult = mode === 'clear' ? 1.0 : 1.0 - stormIntensity * 0.14;
  target.precipDensity = mode === 'clear' ? 0 : 0.32 + stormIntensity * 0.68;

  // Deterministic wind gust scheduler (4.0-7.0s gusts, 6-14 m/s, 1.2s ramp in/out)
  if (intensity === 'off' && mode === 'clear') {
    target.windSpeedMs = 0;
    target.windDirection = 0;
  } else {
    const slotDuration = intensity === 'extreme' ? 11.0 : 14.5;
    const slotIdx = Math.floor(Math.max(0, simTime) / slotDuration);
    const localT = Math.max(0, simTime) - slotIdx * slotDuration;
    const gRng = createMulberry32(mixSeed(seedUint, slotIdx, 0x57494e));
    const gustChance =
      mode === 'storm-lock'
        ? 0.88
        : stage === 'peak-storm'
          ? 0.82
          : stage === 'overcast'
            ? 0.55
            : intensity === 'extreme'
              ? 0.62
              : 0.35;
    const triggers = gRng() < gustChance && (slotIdx > 0 || mode === 'storm-lock');
    if (triggers) {
      const gustDuration = 4.0 + gRng() * 3.0; // 4.0..7.0s
      const peakMin = intensity === 'extreme' ? 9.0 : 6.0;
      const peakMax = 14.0;
      const peakSpeed = peakMin + gRng() * (peakMax - peakMin);
      const dir: -1 | 1 = gRng() < 0.5 ? -1 : 1;
      const startAt = 1.0;
      const endAt = startAt + gustDuration;
      if (localT >= startAt && localT <= endAt) {
        const rampIn = smoothstep01((localT - startAt) / 1.2);
        const rampOut = smoothstep01((endAt - localT) / 1.2);
        const env = Math.min(rampIn, rampOut);
        target.windSpeedMs = peakSpeed * env;
        target.windDirection = env > 0.05 ? dir : 0;
      } else {
        target.windSpeedMs = 0;
        target.windDirection = 0;
      }
    } else {
      target.windSpeedMs = 0;
      target.windDirection = 0;
    }
  }

  // Peak-storm lightning cadence in Alpine & Monsoon (every 8-18s)
  const lightningEligible =
    (biomeId === 'alpine' || biomeId === 'monsoon') &&
    stage === 'peak-storm' &&
    mode !== 'clear';
  target.lightningFlashDue = false;
  target.lightningGlow = 0;
  target.thunderDelaySec = 1.0;

  if (lightningEligible && simTime > 1.5) {
    const lWindow = 12.5;
    const lIdx = Math.floor(simTime / lWindow);
    const lRng = createMulberry32(mixSeed(seedUint, lIdx + biomeId.length * 31, 0x4c5447));
    const offsetInWindow = 2.0 + lRng() * 6.5;
    const boltLocalT = simTime - lIdx * lWindow - offsetInWindow;
    target.thunderDelaySec = 0.6 + lRng() * 1.2; // 0.6..1.8s
    if (boltLocalT >= 0 && boltLocalT < 0.15) {
      // 0.15s double-flicker envelope: 1.0 -> 0.25 -> 0.85 -> 0.0
      const u = boltLocalT / 0.15;
      if (u < 0.33) {
        target.lightningGlow = 1.0 - (u / 0.33) * 0.75;
      } else if (u < 0.66) {
        target.lightningGlow = 0.25 + ((u - 0.33) / 0.33) * 0.6;
      } else {
        target.lightningGlow = 0.85 * (1 - (u - 0.66) / 0.34);
      }
      if (boltLocalT < 0.03) {
        target.lightningFlashDue = true;
      }
    }
  }

  return target;
}

/**
 * Zero-GC procedural recursive-midpoint 3D sky lightning bolt & cloud scatter light.
 * Placed at deep backdrop distance (z = -90 to -135). Updates pre-allocated geometry buffer in-place.
 */
export class SkyLightningSystem {
  public readonly root = new THREE.Group();
  private readonly boltMat: THREE.LineBasicMaterial;
  private readonly boltLines: THREE.LineSegments;
  private readonly boltPositions: Float32Array;
  private readonly maxSegments = 64;
  private readonly glowLight: THREE.PointLight;

  private activeTimer = 0;
  private boltDuration = 0.15;
  private currentGlow = 0;
  private safeMode = false;
  private lastStrikeX = 0;
  private lastStrikeY = 0;

  constructor() {
    this.boltPositions = new Float32Array(this.maxSegments * 2 * 3);
    const geo = new THREE.BufferGeometry();
    const attr = new THREE.BufferAttribute(this.boltPositions, 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', attr);
    geo.setDrawRange(0, 0);

    this.boltMat = new THREE.LineBasicMaterial({
      color: 0xdff4ff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.boltLines = new THREE.LineSegments(geo, this.boltMat);
    this.boltLines.frustumCulled = false;

    this.glowLight = new THREE.PointLight(0xc2e7ff, 0, 220, 1.4);
    this.glowLight.position.set(0, 35, -95);

    this.root.add(this.boltLines, this.glowLight);
    this.boltLines.visible = false;
  }

  public setPhotosensitivitySafe(safe: boolean): void {
    this.safeMode = safe;
    if (safe) {
      this.boltLines.visible = false;
      this.glowLight.intensity = 0;
    }
  }

  public triggerStrike(cameraX: number, cameraY: number, seedVal: number): void {
    const rng = createMulberry32((seedVal ^ 0x9e3779b9) >>> 0);
    const offsetX = (rng() - 0.35) * 95;
    const zDepth = -92 - rng() * 42; // z = -92 .. -134
    const topX = cameraX + offsetX;
    const topY = cameraY + 52 + rng() * 14;
    const bottomY = cameraY - 8;

    this.lastStrikeX = topX;
    this.lastStrikeY = topY - 12;
    this.glowLight.position.set(topX, topY - 10, zDepth + 12);

    // Build recursive midpoint jittered lightning path + 2 forks directly into Float32Array
    let segCount = 0;
    const pushSeg = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
      if (segCount >= this.maxSegments) return;
      const base = segCount * 6;
      this.boltPositions[base] = x0;
      this.boltPositions[base + 1] = y0;
      this.boltPositions[base + 2] = z0;
      this.boltPositions[base + 3] = x1;
      this.boltPositions[base + 4] = y1;
      this.boltPositions[base + 5] = z1;
      segCount++;
    };

    const mainPtsX = new Float32Array(24);
    const mainPtsY = new Float32Array(24);
    const steps = 18;
    mainPtsX[0] = topX;
    mainPtsY[0] = topY;
    mainPtsX[steps] = topX + (rng() - 0.5) * 14;
    mainPtsY[steps] = bottomY;

    // Recursive displacement fill
    const fillSubdivide = (i0: number, i1: number, disp: number) => {
      if (i1 - i0 <= 1) return;
      const mid = (i0 + i1) >> 1;
      mainPtsX[mid] = (mainPtsX[i0] + mainPtsX[i1]) * 0.5 + (rng() - 0.5) * disp;
      mainPtsY[mid] = (mainPtsY[i0] + mainPtsY[i1]) * 0.5;
      fillSubdivide(i0, mid, disp * 0.58);
      fillSubdivide(mid, i1, disp * 0.58);
    };
    // Ensure steps matches power-like subdivision neatly via simple linear-walk jitter
    for (let i = 1; i <= steps; i++) {
      const u = i / steps;
      const jitter = Math.sin(u * Math.PI) * 5.2 * (rng() - 0.5) * 2;
      mainPtsX[i] = topX + (mainPtsX[steps] - topX) * u + jitter;
      mainPtsY[i] = topY + (bottomY - topY) * u;
    }

    for (let i = 0; i < steps; i++) {
      pushSeg(
        mainPtsX[i],
        mainPtsY[i],
        zDepth,
        mainPtsX[i + 1],
        mainPtsY[i + 1],
        zDepth
      );
      // Add subtle fork branches
      if (i === 4 || i === 10) {
        const dir = i === 4 ? 1 : -1;
        let fx = mainPtsX[i];
        let fy = mainPtsY[i];
        for (let b = 0; b < 5; b++) {
          const nx = fx + dir * (2.1 + rng() * 2.2);
          const ny = fy - (3.2 + rng() * 2.6);
          pushSeg(fx, fy, zDepth, nx, ny, zDepth);
          fx = nx;
          fy = ny;
        }
      }
    }

    const geo = this.boltLines.geometry;
    geo.setDrawRange(0, segCount * 2);
    (geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    this.activeTimer = this.boltDuration;
    this.currentGlow = 1.0;
    this.boltLines.visible = !this.safeMode;
  }

  public update(dt: number, cameraX: number, cameraY: number): number {
    if (this.activeTimer <= 0) {
      this.currentGlow = 0;
      this.boltLines.visible = false;
      this.glowLight.intensity = 0;
      return 0;
    }

    this.activeTimer = Math.max(0, this.activeTimer - dt);
    const u = 1 - this.activeTimer / this.boltDuration;

    // 0.15s double-flicker envelope: 1.0 -> 0.25 -> 0.85 -> 0.0
    let env = 0;
    if (u < 0.33) {
      env = 1.0 - (u / 0.33) * 0.75;
    } else if (u < 0.66) {
      env = 0.25 + ((u - 0.33) / 0.33) * 0.6;
    } else {
      env = 0.85 * Math.max(0, 1 - (u - 0.66) / 0.34);
    }

    this.currentGlow = env;
    if (this.safeMode) {
      // Suppress rapid sharp flashes & high-contrast bolts; retain soft distant cloud illumination
      this.boltLines.visible = false;
      this.glowLight.intensity = 0;
      return Math.min(0.28, env * 0.32);
    }

    this.boltLines.visible = env > 0.04;
    this.boltMat.opacity = Math.min(1, env);
    this.glowLight.position.set(
      this.lastStrikeX || cameraX,
      this.lastStrikeY || cameraY + 32,
      -96
    );
    this.glowLight.intensity = env * 18.0;
    return env;
  }

  public reset(): void {
    this.activeTimer = 0;
    this.currentGlow = 0;
    this.boltLines.visible = false;
    this.glowLight.intensity = 0;
  }

  public getCurrentGlow(): number {
    return this.currentGlow;
  }

  public dispose(): void {
    this.boltLines.geometry.dispose();
    this.boltMat.dispose();
  }
}
