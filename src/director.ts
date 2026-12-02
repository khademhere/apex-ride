import * as THREE from 'three';
import { BIOMES, BiomeId, TimeOfDayMode } from './types';
import { VehiclePhysics } from './physics';
import { terrainHeightAt } from './terrain';

export type DirectorShotId = 'wheel' | 'hero34' | 'drone' | 'side';

interface ShotSpec {
  id: DirectorShotId;
  name: string;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  targetOffsetX: number;
  targetOffsetY: number;
  fovBias: number;
}

const DIRECTOR_SHOTS: ShotSpec[] = [
  {
    id: 'wheel',
    name: 'Low Wheel-Cam',
    offsetX: -4.4,
    offsetY: 1.05,
    offsetZ: 7.4,
    targetOffsetX: 1.6,
    targetOffsetY: 0.15,
    fovBias: 3,
  },
  {
    id: 'hero34',
    name: 'Hero 3/4 Ridge',
    offsetX: 8.6,
    offsetY: 2.35,
    offsetZ: 9.8,
    targetOffsetX: 0.4,
    targetOffsetY: 0.45,
    fovBias: -2,
  },
  {
    id: 'drone',
    name: 'Drone Tracking',
    offsetX: -6.8,
    offsetY: 6.4,
    offsetZ: 21.5,
    targetOffsetX: 4.5,
    targetOffsetY: 0.65,
    fovBias: 2,
  },
  {
    id: 'side',
    name: 'Dynamic Side',
    offsetX: 2.6,
    offsetY: 2.0,
    offsetZ: 17.8,
    targetOffsetX: 3.2,
    targetOffsetY: 0.55,
    fovBias: 0,
  },
];

export function clampDirectorCameraY(
  camY: number,
  groundY: number,
  camZ: number,
  minCorridorClearance = 0.95
): number {
  const clearance = Math.abs(camZ) < 6.8 ? minCorridorClearance : 0.68;
  return Math.max(camY, groundY + clearance);
}

export interface BigAirSlowMoState {
  active: boolean;
  timer: number;
  cooldown: number;
  timeScale: number;
}

export function stepBigAirSlowMo(
  state: BigAirSlowMoState,
  enabled: boolean,
  altitude: number,
  speed: number,
  vy: number,
  groundedCount: number,
  rawDt: number
): BigAirSlowMoState {
  const next: BigAirSlowMoState = { ...state };
  next.cooldown = Math.max(0, next.cooldown - rawDt);

  if (!enabled) {
    next.active = false;
    next.timer = 0;
    const ease = 1 - Math.exp(-12 * rawDt);
    next.timeScale += (1.0 - next.timeScale) * ease;
    return next;
  }

  if (!next.active) {
    if (
      groundedCount === 0 &&
      altitude > 4.5 &&
      speed > 13.0 &&
      vy > -5.5 &&
      next.cooldown <= 0
    ) {
      next.active = true;
      next.timer = 0;
    }
  } else {
    next.timer += rawDt;
    if (next.timer >= 0.9 || groundedCount > 0 || altitude < 2.2) {
      next.active = false;
      next.cooldown = 3.2;
    }
  }

  const targetScale = next.active ? 0.42 : 1.0;
  const rate = next.active ? 11.0 : 9.0;
  const damp = 1 - Math.exp(-rate * rawDt);
  next.timeScale += (targetScale - next.timeScale) * damp;
  if (Math.abs(1.0 - next.timeScale) < 0.004 && !next.active) {
    next.timeScale = 1.0;
  }
  return next;
}

export interface DirectorCameraPose {
  desiredPos: THREE.Vector3;
  desiredTarget: THREE.Vector3;
  fovBias: number;
  shotName: string;
}

export interface DirectorBattleContext {
  closeRivalX: number;
  closeRivalGap: number;
}

export class DirectorController {
  private shotIndex = 0;
  private shotElapsed = 0;
  private shotDuration = 8.5;
  private wasAirborne = false;
  public battleFrameBlend = 0;

  public slowMoState: BigAirSlowMoState = {
    active: false,
    timer: 0,
    cooldown: 0,
    timeScale: 1.0,
  };

  public reset(): void {
    this.shotIndex = 0;
    this.shotElapsed = 0;
    this.shotDuration = 8.5;
    this.wasAirborne = false;
    this.battleFrameBlend = 0;
    this.slowMoState = {
      active: false,
      timer: 0,
      cooldown: 0,
      timeScale: 1.0,
    };
  }

  public getCurrentShotName(): string {
    return DIRECTOR_SHOTS[this.shotIndex].name;
  }

  public updateSlowMo(
    enabled: boolean,
    physics: VehiclePhysics,
    rawDt: number
  ): { timeScale: number; active: boolean } {
    const groundUnder = terrainHeightAt(physics.x);
    const altitude = Math.max(0, physics.y - groundUnder);
    const speed = Math.hypot(physics.vx, physics.vy);
    this.slowMoState = stepBigAirSlowMo(
      this.slowMoState,
      enabled,
      altitude,
      speed,
      physics.vy,
      physics.groundedCount,
      rawDt
    );
    return {
      timeScale: this.slowMoState.timeScale,
      active: this.slowMoState.active,
    };
  }

  public updateCamera(
    physics: VehiclePhysics,
    rawDt: number,
    battleContext?: DirectorBattleContext | null
  ): DirectorCameraPose {
    const groundUnder = terrainHeightAt(physics.x);
    const altitude = Math.max(0, physics.y - groundUnder);
    const speed = Math.hypot(physics.vx, physics.vy);
    const airborne = physics.groundedCount === 0 && altitude > 1.8;

    const battleTarget =
      battleContext && battleContext.closeRivalGap < 14
        ? Math.max(0, Math.min(1, 1 - battleContext.closeRivalGap / 14))
        : 0;
    this.battleFrameBlend += (battleTarget - this.battleFrameBlend) * Math.min(1, rawDt * 3.5);

    this.shotElapsed += rawDt;

    // Event-driven smooth shot cue (big air jump or landing after long shot)
    if (airborne && !this.wasAirborne && altitude > 2.4 && this.shotElapsed > 3.5) {
      this.advanceShot(2); // Drone or Side wide jump read
    } else if (this.shotElapsed >= this.shotDuration) {
      this.advanceShot();
    }
    this.wasAirborne = airborne;

    const shot = DIRECTOR_SHOTS[this.shotIndex];
    const vxClamp = Math.max(-4, Math.min(18, physics.vx));
    const sway = Math.sin(this.shotElapsed * 0.42) * 0.65;

    const battleCenterBias =
      battleContext && this.battleFrameBlend > 0.02
        ? (battleContext.closeRivalX - physics.x) * 0.32 * this.battleFrameBlend
        : 0;

    let rawX = physics.x + shot.offsetX + vxClamp * 0.16 + battleCenterBias;
    let rawY = physics.y + shot.offsetY + altitude * 0.25 + sway * 0.2 + this.battleFrameBlend * 0.55;
    const rawZ =
      shot.offsetZ +
      Math.min(4.5, speed * 0.12 + altitude * 0.4) +
      this.battleFrameBlend * 2.4;

    if (shot.id === 'hero34' && physics.vx < -1.0) {
      // If reversing during run-up backup, swing smoothly behind instead of clipping ahead
      rawX = physics.x - 6.8;
    }

    const groundAtCam = terrainHeightAt(rawX);
    rawY = clampDirectorCameraY(rawY, groundAtCam, rawZ);

    const targetX = physics.x + shot.targetOffsetX + vxClamp * 0.14 + battleCenterBias;
    const targetY = physics.y + shot.targetOffsetY;

    const slowMoZoom = this.slowMoState.active ? -3.8 : 0;

    return {
      desiredPos: new THREE.Vector3(rawX, rawY, rawZ),
      desiredTarget: new THREE.Vector3(targetX, targetY, 0),
      fovBias: shot.fovBias + slowMoZoom + this.battleFrameBlend * 2.0,
      shotName: shot.name,
    };
  }

  private advanceShot(forcedIndex?: number): void {
    if (forcedIndex !== undefined && forcedIndex !== this.shotIndex) {
      this.shotIndex = forcedIndex % DIRECTOR_SHOTS.length;
    } else {
      this.shotIndex = (this.shotIndex + 1) % DIRECTOR_SHOTS.length;
    }
    this.shotElapsed = 0;
    // Alternate pacing between 7.5s and 10.5s
    this.shotDuration = 7.5 + ((this.shotIndex * 1.7) % 3.0);
  }
}

export const TIME_OF_DAY_CYCLE_SECONDS = 150; // ~2.5-minute smooth loop

export interface TimeOfDayLightingState {
  phase01: number;
  label: string;
  skyZenith: string;
  skyHorizon: string;
  sunColor: string;
  sunElevation: number;
  sunAzimuth: number;
  fogColor: string;
  fogDensity: number;
  keyLightColor: string;
  keyLightIntensity: number;
  hemiSkyColor: string;
  hemiGroundColor: string;
  hemiIntensity: number;
  rimLightColor: string;
  rimLightIntensity: number;
  nightFactor: number; // 0 = bright day, 1 = midnight
  auroraStrength: number; // 0..1
  brightness: number; // 0..1 approximate overall sky luminance
}

interface ToDKeyframe {
  phase: number;
  label: string;
  zenith: THREE.Color;
  horizon: THREE.Color;
  sun: THREE.Color;
  fog: THREE.Color;
  key: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  rim: THREE.Color;
  sunElev: number;
  keyInt: number;
  hemiInt: number;
  rimInt: number;
  night: number;
}

const _cA = new THREE.Color();
const _cB = new THREE.Color();

function lerpHex(a: THREE.Color, b: THREE.Color, t: number): string {
  _cA.copy(a).lerp(b, t);
  return `#${_cA.getHexString()}`;
}

function mixBaseAndTint(baseHex: string, tint: THREE.Color, weight: number): string {
  _cA.set(baseHex);
  _cB.copy(tint);
  _cA.lerp(_cB, weight);
  return `#${_cA.getHexString()}`;
}

const TOD_KEYFRAMES: ToDKeyframe[] = [
  {
    phase: 0.0, // Dawn
    label: 'Dawn',
    zenith: new THREE.Color('#233a6b'),
    horizon: new THREE.Color('#f79b72'),
    sun: new THREE.Color('#ffc48c'),
    fog: new THREE.Color('#c28474'),
    key: new THREE.Color('#ffbe8a'),
    hemiSky: new THREE.Color('#8cb5e8'),
    hemiGround: new THREE.Color('#4a352d'),
    rim: new THREE.Color('#ffd3a6'),
    sunElev: 0.14,
    keyInt: 2.35,
    hemiInt: 0.95,
    rimInt: 1.5,
    night: 0.25,
  },
  {
    phase: 0.25, // Golden Hour
    label: 'Golden Hour',
    zenith: new THREE.Color('#1e4f8a'),
    horizon: new THREE.Color('#f6b272'),
    sun: new THREE.Color('#ffdf9e'),
    fog: new THREE.Color('#c89c7e'),
    key: new THREE.Color('#ffd39e'),
    hemiSky: new THREE.Color('#8bc2f5'),
    hemiGround: new THREE.Color('#5c4128'),
    rim: new THREE.Color('#ffe5bd'),
    sunElev: 0.30,
    keyInt: 3.25,
    hemiInt: 1.15,
    rimInt: 1.35,
    night: 0.0,
  },
  {
    phase: 0.5, // Twilight
    label: 'Twilight',
    zenith: new THREE.Color('#141436'),
    horizon: new THREE.Color('#a34857'),
    sun: new THREE.Color('#ff734a'),
    fog: new THREE.Color('#4a2940'),
    key: new THREE.Color('#ff8e6b'),
    hemiSky: new THREE.Color('#544880'),
    hemiGround: new THREE.Color('#2d1b24'),
    rim: new THREE.Color('#c084fc'),
    sunElev: 0.05,
    keyInt: 1.45,
    hemiInt: 0.72,
    rimInt: 1.9,
    night: 0.68,
  },
  {
    phase: 0.75, // Midnight
    label: 'Midnight',
    zenith: new THREE.Color('#050a18'),
    horizon: new THREE.Color('#132442'),
    sun: new THREE.Color('#8ec5ff'),
    fog: new THREE.Color('#0c172b'),
    key: new THREE.Color('#7eb5f0'),
    hemiSky: new THREE.Color('#274873'),
    hemiGround: new THREE.Color('#101724'),
    rim: new THREE.Color('#60a5fa'),
    sunElev: 0.22,
    keyInt: 0.85,
    hemiInt: 0.56,
    rimInt: 1.6,
    night: 1.0,
  },
];

export function computeTimeOfDayLighting(
  biomeId: BiomeId,
  mode: TimeOfDayMode,
  cycleTimeSec: number
): TimeOfDayLightingState {
  const b = BIOMES[biomeId];
  let phase01: number;

  if (mode === 'dawn') phase01 = 0.0;
  else if (mode === 'golden') phase01 = 0.25;
  else if (mode === 'twilight') phase01 = 0.5;
  else if (mode === 'midnight') phase01 = 0.75;
  else {
    // Start dynamic cycle at Golden Hour (0.25) so frame 0 greets with warm golden light, then cycles smoothly
    phase01 = ((cycleTimeSec / TIME_OF_DAY_CYCLE_SECONDS) + 0.25) % 1.0;
    if (phase01 < 0) phase01 += 1;
  }

  // Locate surrounding keyframes in 4-stop ring
  const scaled = phase01 * 4;
  const idx0 = Math.floor(scaled) % 4;
  const idx1 = (idx0 + 1) % 4;
  const frac = scaled - Math.floor(scaled);
  const smoothT = frac * frac * (3 - 2 * frac);

  const k0 = TOD_KEYFRAMES[idx0];
  const k1 = TOD_KEYFRAMES[idx1];

  const todZenith = lerpHex(k0.zenith, k1.zenith, smoothT);
  const todHorizon = lerpHex(k0.horizon, k1.horizon, smoothT);
  const todSun = lerpHex(k0.sun, k1.sun, smoothT);
  const todFog = lerpHex(k0.fog, k1.fog, smoothT);
  const todKey = lerpHex(k0.key, k1.key, smoothT);
  const todHemiSky = lerpHex(k0.hemiSky, k1.hemiSky, smoothT);
  const todHemiGround = lerpHex(k0.hemiGround, k1.hemiGround, smoothT);
  const todRim = lerpHex(k0.rim, k1.rim, smoothT);

  const sunElevation = k0.sunElev + (k1.sunElev - k0.sunElev) * smoothT;
  const keyIntRaw = k0.keyInt + (k1.keyInt - k0.keyInt) * smoothT;
  const hemiIntRaw = k0.hemiInt + (k1.hemiInt - k0.hemiInt) * smoothT;
  const rimIntRaw = k0.rimInt + (k1.rimInt - k0.rimInt) * smoothT;
  const nightRaw = k0.night + (k1.night - k0.night) * smoothT;

  // Keep solar arc cleanly in the forward sky hemisphere (-Z)
  const sunAzimuth = 0.12 + Math.sin(phase01 * Math.PI * 2) * 0.24;

  // Adapt cleanly to biome character
  const biomeWeight =
    biomeId === 'alpine'
      ? 0.16
      : biomeId === 'volcanic'
        ? 0.56
        : biomeId === 'cyber-canyon'
          ? 0.62
          : biomeId === 'monsoon'
            ? 0.54
            : 0.46;
  const skyZenith = mixBaseAndTint(todZenith, new THREE.Color(b.skyZenith), biomeWeight);
  const skyHorizon = mixBaseAndTint(todHorizon, new THREE.Color(b.skyHorizon), biomeWeight);
  const sunColor = mixBaseAndTint(todSun, new THREE.Color(b.sunColor), biomeWeight * 0.85);
  const fogColor = mixBaseAndTint(todFog, new THREE.Color(b.fogColor), biomeWeight + 0.1);
  const keyLightColor = mixBaseAndTint(todKey, new THREE.Color(b.keyLightColor), biomeWeight * 0.75);
  const hemiSkyColor = mixBaseAndTint(todHemiSky, new THREE.Color(b.hemiSkyColor), biomeWeight * 0.85);
  const hemiGroundColor = mixBaseAndTint(
    todHemiGround,
    new THREE.Color(b.hemiGroundColor),
    biomeWeight * 0.9
  );
  const rimLightColor = mixBaseAndTint(todRim, new THREE.Color(b.rimLightColor), biomeWeight * 0.8);

  const nightFactor =
    biomeId === 'volcanic'
      ? Math.max(0.55, Math.min(1, nightRaw * 0.65 + 0.45))
      : biomeId === 'aurora'
        ? Math.max(0.28, Math.min(1, nightRaw * 0.78 + 0.25))
        : biomeId === 'cyber-canyon'
          ? Math.max(0.32, Math.min(1, nightRaw * 0.75 + 0.28))
          : biomeId === 'monsoon'
            ? Math.max(0.18, Math.min(1, nightRaw * 0.72 + 0.16))
            : nightRaw;

  const auroraStrength = b.hasAurora ? 0.35 + nightFactor * 0.75 : 0;

  let label = k0.label;
  if (mode === 'dawn') label = 'Dawn';
  else if (mode === 'golden') label = 'Golden Hour';
  else if (mode === 'twilight') label = 'Twilight';
  else if (mode === 'midnight') label = 'Midnight';
  else {
    label = frac > 0.55 ? k1.label : k0.label;
  }

  return {
    phase01,
    label,
    skyZenith,
    skyHorizon,
    sunColor,
    sunElevation,
    sunAzimuth,
    fogColor,
    fogDensity: b.fogDensity * (1 + nightFactor * 0.14),
    keyLightColor,
    keyLightIntensity: Math.max(0.65, keyIntRaw * (b.keyLightIntensity / 3.1)),
    hemiSkyColor,
    hemiGroundColor,
    hemiIntensity: Math.max(0.45, hemiIntRaw * (b.hemiIntensity / 1.05)),
    rimLightColor,
    rimLightIntensity: rimIntRaw * (b.rimLightIntensity / 1.4),
    nightFactor,
    auroraStrength,
    brightness: Math.max(0, Math.min(1, 1 - nightFactor)),
  };
}
