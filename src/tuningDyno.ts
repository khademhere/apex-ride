import {
  ResolvedTuneMultipliers,
  TunePresetId,
  UpgradeMultipliers,
  VEHICLE_ORDER,
  VehicleId,
  VehicleProTune,
  VehicleSpec,
} from './types';

export const PRO_TUNES_STORAGE_KEY = 'apex_ridge_pro_tunes_v1';

export const TUNE_SLIDER_KEYS = [
  'springStiffness',
  'damperStrength',
  'rideHeight',
  'finalDrive',
  'tirePressure',
  'cogBias',
] as const;

export type TuneSliderKey = (typeof TUNE_SLIDER_KEYS)[number];

export interface TuneSliderMeta {
  key: TuneSliderKey;
  label: string;
  leftLabel: string;
  rightLabel: string;
  hint: string;
  formatValue: (norm: number, mults: ResolvedTuneMultipliers) => string;
}

export const TUNE_SLIDER_META: readonly TuneSliderMeta[] = [
  {
    key: 'springStiffness',
    label: 'Spring Stiffness',
    leftLabel: 'Plush 0.65×',
    rightLabel: 'Stiff 1.45×',
    hint: 'Softer springs absorb ruts; stiffer springs resist bottoming out on huge drops.',
    formatValue: (_n, m) => `${m.springMult.toFixed(2)}× k`,
  },
  {
    key: 'damperStrength',
    label: 'Damper Rebound',
    leftLabel: 'Lively 0.60×',
    rightLabel: 'Planted 1.50×',
    hint: 'Higher damping calms rebound pogo after jumps and keeps tires glued to bumps.',
    formatValue: (_n, m) => `${m.damperMult.toFixed(2)}× c`,
  },
  {
    key: 'rideHeight',
    label: 'Ride Height / Travel',
    leftLabel: 'Slammed -25%',
    rightLabel: 'Lifted +30%',
    hint: 'Raises chassis clearance and suspension stroke, or slams stance for stability.',
    formatValue: (_n, m) => {
      const pct = Math.round((m.rideHeightMult - 1) * 100);
      return pct === 0 ? 'STD (0%)' : `${pct > 0 ? '+' : ''}${pct}%`;
    },
  },
  {
    key: 'finalDrive',
    label: 'Final Drive Ratio',
    leftLabel: 'Tall 0.75×',
    rightLabel: 'Short 1.30×',
    hint: 'Short gears amplify steep hill torque; tall gears stretch flat-out top speed.',
    formatValue: (_n, m) => `${m.finalDriveRatio.toFixed(2)}:1`,
  },
  {
    key: 'tirePressure',
    label: 'Tire Pressure',
    leftLabel: 'Low 18 PSI',
    rightLabel: 'High 38 PSI',
    hint: 'Aired-down tires bite loose dirt & ice; higher PSI reduces rolling resistance.',
    formatValue: (_n, m) => `${Math.round(28 * m.pressureMult)} PSI`,
  },
  {
    key: 'cogBias',
    label: 'Center of Gravity',
    leftLabel: 'Rear -0.35m',
    rightLabel: 'Front +0.35m',
    hint: 'Forward CoG keeps the nose planted climbing walls; rear bias aids wheelies & flips.',
    formatValue: (_n, m) => {
      if (Math.abs(m.cogOffsetX) < 0.005) return '0.00m BAL';
      return `${m.cogOffsetX > 0 ? '+' : ''}${m.cogOffsetX.toFixed(2)}m ${m.cogOffsetX > 0 ? 'F' : 'R'}`;
    },
  },
];

export const DEFAULT_PRO_TUNE: VehicleProTune = {
  springStiffness: 0,
  damperStrength: 0,
  rideHeight: 0,
  finalDrive: 0,
  tirePressure: 0,
  cogBias: 0,
  presetId: 'stock',
};

export const NEUTRAL_TUNE_MULTIPLIERS: ResolvedTuneMultipliers = {
  springMult: 1.0,
  damperMult: 1.0,
  rideHeightMult: 1.0,
  finalDriveRatio: 1.0,
  torqueMult: 1.0,
  maxSpeedMult: 1.0,
  pressureMult: 1.0,
  tireGripMult: 1.0,
  rollingDragMult: 1.0,
  bumpAbsorbMult: 1.0,
  cogOffsetX: 0.0,
};

export interface TunePresetDefinition {
  id: Exclude<TunePresetId, 'custom'>;
  label: string;
  tagline: string;
  tune: VehicleProTune;
}

export const TUNE_PRESETS: readonly TunePresetDefinition[] = [
  {
    id: 'stock',
    label: 'Stock',
    tagline: 'Factory balanced baseline',
    tune: { ...DEFAULT_PRO_TUNE },
  },
  {
    id: 'hill-climber',
    label: 'Hill Climber',
    tagline: 'Short gears, aired-down grip & nose-down CoG',
    tune: {
      springStiffness: -0.2,
      damperStrength: 0.45,
      rideHeight: 0.35,
      finalDrive: 0.72,
      tirePressure: -0.68,
      cogBias: 0.62,
      presetId: 'hill-climber',
    },
  },
  {
    id: 'big-air-stunt',
    label: 'Big-Air Stunt',
    tagline: 'Plush long-travel landing soak & rear flip balance',
    tune: {
      springStiffness: 0.48,
      damperStrength: 0.65,
      rideHeight: 0.78,
      finalDrive: 0.22,
      tirePressure: -0.25,
      cogBias: -0.45,
      presetId: 'big-air-stunt',
    },
  },
  {
    id: 'high-speed-baja',
    label: 'High-Speed Baja',
    tagline: 'Tall gears, slammed stance & low rolling drag',
    tune: {
      springStiffness: 0.25,
      damperStrength: 0.35,
      rideHeight: -0.48,
      finalDrive: -0.7,
      tirePressure: 0.58,
      cogBias: 0.18,
      presetId: 'high-speed-baja',
    },
  },
];

function clampNorm(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  const clamped = Math.max(-1, Math.min(1, n));
  return Math.round(clamped * 100) / 100;
}

function piecewiseLerp(norm: number, minVal: number, maxVal: number): number {
  const c = Math.max(-1, Math.min(1, norm));
  if (c === 0) return 1.0;
  return c < 0 ? 1.0 + c * (1.0 - minVal) : 1.0 + c * (maxVal - 1.0);
}

export function detectMatchingPresetId(tune: Omit<VehicleProTune, 'presetId'>): TunePresetId {
  for (const preset of TUNE_PRESETS) {
    let matches = true;
    for (const k of TUNE_SLIDER_KEYS) {
      if (Math.abs(tune[k] - preset.tune[k]) > 0.015) {
        matches = false;
        break;
      }
    }
    if (matches) return preset.id;
  }
  return 'custom';
}

export function sanitizeProTune(raw: unknown): VehicleProTune {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PRO_TUNE };
  }
  const obj = raw as Partial<VehicleProTune>;
  const base = {
    springStiffness: clampNorm(obj.springStiffness),
    damperStrength: clampNorm(obj.damperStrength),
    rideHeight: clampNorm(obj.rideHeight),
    finalDrive: clampNorm(obj.finalDrive),
    tirePressure: clampNorm(obj.tirePressure),
    cogBias: clampNorm(obj.cogBias),
  };
  return {
    ...base,
    presetId: detectMatchingPresetId(base),
  };
}

export function getPresetTune(presetId: Exclude<TunePresetId, 'custom'>): VehicleProTune {
  const found = TUNE_PRESETS.find((p) => p.id === presetId);
  return found ? { ...found.tune } : { ...DEFAULT_PRO_TUNE };
}

export function isStockProTune(tune: VehicleProTune): boolean {
  return (
    Math.abs(tune.springStiffness) < 0.001 &&
    Math.abs(tune.damperStrength) < 0.001 &&
    Math.abs(tune.rideHeight) < 0.001 &&
    Math.abs(tune.finalDrive) < 0.001 &&
    Math.abs(tune.tirePressure) < 0.001 &&
    Math.abs(tune.cogBias) < 0.001
  );
}

/**
 * Pure deterministic mapping from normalized VehicleProTune [-1, +1] to physical multipliers.
 * Returns exact 1.0 / 0.0 identity values when stock (all sliders 0) so stock physics stay bit-identical.
 */
export function resolveProTuneMultipliers(tune: VehicleProTune): ResolvedTuneMultipliers {
  if (isStockProTune(tune)) {
    return { ...NEUTRAL_TUNE_MULTIPLIERS };
  }

  const springMult = piecewiseLerp(tune.springStiffness, 0.65, 1.45);
  const damperMult = piecewiseLerp(tune.damperStrength, 0.6, 1.5);
  const rideHeightMult = piecewiseLerp(tune.rideHeight, 0.75, 1.3);
  const finalDriveRatio = piecewiseLerp(tune.finalDrive, 0.75, 1.3);
  const pressureMult = piecewiseLerp(tune.tirePressure, 0.75, 1.25);

  // Higher finalDriveRatio = shorter gearing = stronger torque, lower top speed
  const torqueMult = finalDriveRatio;
  const maxSpeedMult = 1 / Math.pow(finalDriveRatio, 0.78);

  // Lower tire pressure improves off-road bite (+14% at -1) at slight rolling drag penalty (+28%)
  // Higher tire pressure reduces rolling drag (-14% at +1) with slightly firmer/slicker bite (-8%)
  const tireGripMult =
    tune.tirePressure < 0
      ? 1.0 + Math.abs(tune.tirePressure) * 0.14
      : 1.0 - tune.tirePressure * 0.08;
  const rollingDragMult =
    tune.tirePressure < 0
      ? 1.0 + Math.abs(tune.tirePressure) * 0.28
      : 1.0 - tune.tirePressure * 0.14;

  // Landing shock absorption multiplier (lower = less suspension damage on hard drops)
  const travelBonus = (rideHeightMult - 1) * 0.45;
  const dampBonus = (damperMult - 1) * 0.28;
  const softTireBonus = (1 - pressureMult) * 0.22;
  const springPenalty = tune.springStiffness < -0.45 ? (-0.45 - tune.springStiffness) * 0.25 : 0;
  const bumpAbsorbMult = Math.max(
    0.62,
    Math.min(1.42, 1.0 - travelBonus - dampBonus - softTireBonus + springPenalty)
  );

  const cogOffsetX = Math.max(-0.35, Math.min(0.35, tune.cogBias * 0.35));

  return {
    springMult,
    damperMult,
    rideHeightMult,
    finalDriveRatio,
    torqueMult,
    maxSpeedMult,
    pressureMult,
    tireGripMult,
    rollingDragMult,
    bumpAbsorbMult,
    cogOffsetX,
  };
}

export interface DynoCurvePoint {
  speedKmh: number;
  rpm: number;
  wheelTorqueNorm: number; // 0..1.8 relative scale
  wheelPowerNorm: number;  // 0..1.8 relative scale
}

export interface DynoMetrics {
  peakTorqueNm: number;
  peakPowerHp: number;
  topSpeedKmh: number;
  natFreqHz: number;
  dampingRatio: number;
  clearanceMm: number;
  climbScore: number;     // 0..100
  jumpScore: number;      // 0..100
  speedScore: number;     // 0..100
  stabilityScore: number; // 0..100
  curve: DynoCurvePoint[];
}

function sampleDrivetrainCurve(drivetrain: VehicleSpec['drivetrain'], speedRatio: number): number {
  const sr = Math.max(0, Math.min(1, speedRatio));
  if (drivetrain === 'ev') {
    return sr < 0.78 ? 0.95 : Math.max(0.22, 0.95 - (sr - 0.78) * 3.1);
  }
  if (drivetrain === 'twin-turbo') {
    const spool = Math.max(0, Math.min(1, (sr - 0.14) / 0.28));
    return sr < 0.8 ? 0.84 + spool * 0.4 : Math.max(0.24, 1.24 - (sr - 0.8) * 4.2);
  }
  return sr < 0.75 ? 1.0 : Math.max(0.15, 1.0 - (sr - 0.75) * 3.2);
}

export function computeDynoMetrics(
  spec: VehicleSpec,
  upgrades: UpgradeMultipliers,
  tune: VehicleProTune
): DynoMetrics {
  const m = resolveProTuneMultipliers(tune);
  const effTorque = spec.engineTorque * upgrades.torqueMult * m.torqueMult;
  const effMaxSpeedMs = spec.maxSpeed * upgrades.maxSpeedMult * m.maxSpeedMult;
  const topSpeedKmh = Math.round(effMaxSpeedMs * 3.6);

  const avgK =
    (spec.wheels.reduce((s, w) => s + w.stiffness, 0) / Math.max(1, spec.wheels.length)) *
    upgrades.stiffnessMult *
    m.springMult;
  const avgC =
    (spec.wheels.reduce((s, w) => s + w.damping, 0) / Math.max(1, spec.wheels.length)) *
    upgrades.dampingMult *
    m.damperMult;
  const avgRest =
    (spec.wheels.reduce((s, w) => s + w.restLength, 0) / Math.max(1, spec.wheels.length)) *
    m.rideHeightMult;

  const cornerMass = Math.max(0.18, spec.mass / Math.max(2, spec.wheels.length));
  const natFreqHz = Math.round((Math.sqrt(avgK / cornerMass) / (2 * Math.PI)) * 100) / 100;
  const dampingRatio =
    Math.round((avgC / (2 * Math.sqrt(avgK * cornerMass))) * 100) / 100;
  const clearanceMm = Math.round(avgRest * 1000);

  const curve: DynoCurvePoint[] = [];
  let maxTorqueVal = 0;
  let maxPowerVal = 0;
  const steps = 28;
  for (let i = 0; i <= steps; i++) {
    const sr = i / steps;
    const shape = sampleDrivetrainCurve(spec.drivetrain, sr);
    const tVal = (effTorque * shape) / 28;
    const speedMs = sr * effMaxSpeedMs;
    const pVal = tVal * (speedMs / 24);
    if (tVal > maxTorqueVal) maxTorqueVal = tVal;
    if (pVal > maxPowerVal) maxPowerVal = pVal;
    curve.push({
      speedKmh: Math.round(speedMs * 3.6 * 10) / 10,
      rpm: Math.round(1150 + sr * 6450),
      wheelTorqueNorm: tVal,
      wheelPowerNorm: pVal,
    });
  }

  const peakTorqueNm = Math.round(effTorque * 24.5);
  const peakPowerHp = Math.round(maxPowerVal * 320);

  const clamp100 = (x: number) => Math.max(5, Math.min(100, Math.round(x)));
  const climbScore = clamp100(
    (effTorque / 46) * 58 +
      (spec.tireGrip * upgrades.gripMult * m.tireGripMult / 1.9) * 28 +
      Math.max(0, tune.cogBias) * 14
  );
  const jumpScore = clamp100(
    (avgRest / 0.72) * 42 +
      (1 / m.bumpAbsorbMult) * 38 +
      (Math.min(1.1, dampingRatio) / 1.1) * 20
  );
  const speedScore = clamp100(
    (topSpeedKmh / 195) * 86 + (1.15 - m.rollingDragMult) * 28
  );
  const stabilityScore = clamp100(
    72 -
      Math.max(0, tune.rideHeight) * 18 +
      Math.min(0.8, dampingRatio) * 24 +
      (1 - Math.abs(tune.cogBias) * 0.35) * 10
  );

  return {
    peakTorqueNm,
    peakPowerHp,
    topSpeedKmh,
    natFreqHz,
    dampingRatio,
    clearanceMm,
    climbScore,
    jumpScore,
    speedScore,
    stabilityScore,
    curve,
  };
}

// --- Compact Shareable Tune Codec (`TUNE1-...`) ---
const TUNE_PREFIX = 'TUNE1-';

function fnv16(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ((h >>> 16) ^ (h & 0xffff)) & 0xffff;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(str: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  try {
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function encodeTuneCode(vehicleId: VehicleId, tune: VehicleProTune): string {
  const clean = sanitizeProTune(tune);
  const vIdx = Math.max(0, VEHICLE_ORDER.indexOf(vehicleId)) & 0xff;
  // 1 byte version/vehicle + 6 bytes quantized [-100..+100] offset by +100 + 2 bytes FNV-16 checksum
  const payload = new Uint8Array(7);
  payload[0] = (1 << 4) | (vIdx & 0x0f);
  payload[1] = Math.round((clean.springStiffness + 1) * 100);
  payload[2] = Math.round((clean.damperStrength + 1) * 100);
  payload[3] = Math.round((clean.rideHeight + 1) * 100);
  payload[4] = Math.round((clean.finalDrive + 1) * 100);
  payload[5] = Math.round((clean.tirePressure + 1) * 100);
  payload[6] = Math.round((clean.cogBias + 1) * 100);
  const csum = fnv16(payload);
  const full = new Uint8Array(9);
  full.set(payload, 0);
  full[7] = (csum >>> 8) & 0xff;
  full[8] = csum & 0xff;
  return `${TUNE_PREFIX}${toBase64Url(full)}`;
}

export type DecodeTuneResult =
  | { ok: true; vehicleId: VehicleId; tune: VehicleProTune }
  | { ok: false; error: string };

export function decodeTuneCode(raw: string): DecodeTuneResult {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(TUNE_PREFIX)) {
    return { ok: false, error: 'Tune code must start with TUNE1-.' };
  }
  const body = trimmed.slice(TUNE_PREFIX.length);
  const bytes = fromBase64Url(body);
  if (!bytes || bytes.length !== 9) {
    return { ok: false, error: 'Invalid tune code length or characters.' };
  }
  const payload = bytes.subarray(0, 7);
  const expected = fnv16(payload);
  const actual = ((bytes[7] << 8) | bytes[8]) & 0xffff;
  if (expected !== actual) {
    return { ok: false, error: 'Tune code checksum failed — check for typos.' };
  }
  const version = (payload[0] >>> 4) & 0x0f;
  if (version !== 1) {
    return { ok: false, error: `Unsupported tune code version (${version}).` };
  }
  const vIdx = payload[0] & 0x0f;
  const vehicleId: VehicleId = VEHICLE_ORDER[vIdx] ?? 'baja-truck';
  for (let i = 1; i <= 6; i++) {
    if (payload[i] > 200) {
      return { ok: false, error: 'Tune parameter out of valid range.' };
    }
  }
  const tune = sanitizeProTune({
    springStiffness: payload[1] / 100 - 1,
    damperStrength: payload[2] / 100 - 1,
    rideHeight: payload[3] / 100 - 1,
    finalDrive: payload[4] / 100 - 1,
    tirePressure: payload[5] / 100 - 1,
    cogBias: payload[6] / 100 - 1,
  });
  return { ok: true, vehicleId, tune };
}

// --- Safe LocalStorage Store (Dedicated key, zero mutation of existing keys) ---
export interface TuneStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export class TuneStore {
  private readonly storage: TuneStorageLike | null;
  private tunes: Record<VehicleId, VehicleProTune>;

  constructor(storage?: TuneStorageLike | null) {
    if (storage !== undefined) {
      this.storage = storage;
    } else {
      try {
        this.storage =
          typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
      } catch {
        this.storage = null;
      }
    }
    this.tunes = this.createDefaultMap();
    this.load();
  }

  private createDefaultMap(): Record<VehicleId, VehicleProTune> {
    return {
      'baja-truck': { ...DEFAULT_PRO_TUNE },
      'rally-buggy': { ...DEFAULT_PRO_TUNE },
      'armored-6x6': { ...DEFAULT_PRO_TUNE },
      'cyber-rover': { ...DEFAULT_PRO_TUNE },
      'sand-rail': { ...DEFAULT_PRO_TUNE },
    };
  }

  public load(): void {
    this.tunes = this.createDefaultMap();
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(PRO_TUNES_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') return;
      const bag =
        (parsed as { tunes?: Record<string, unknown> }).tunes &&
        typeof (parsed as { tunes?: Record<string, unknown> }).tunes === 'object'
          ? (parsed as { tunes: Record<string, unknown> }).tunes
          : (parsed as Record<string, unknown>);
      for (const vid of VEHICLE_ORDER) {
        if (bag[vid]) {
          this.tunes[vid] = sanitizeProTune(bag[vid]);
        }
      }
    } catch {
      this.tunes = this.createDefaultMap();
    }
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(
        PRO_TUNES_STORAGE_KEY,
        JSON.stringify({ version: 1, tunes: this.tunes })
      );
    } catch {
      // Ignore storage quota/privacy mode failures
    }
  }

  public getTune(vehicleId: VehicleId): VehicleProTune {
    return { ...(this.tunes[vehicleId] ?? DEFAULT_PRO_TUNE) };
  }

  public setTune(vehicleId: VehicleId, tune: VehicleProTune): VehicleProTune {
    const clean = sanitizeProTune(tune);
    this.tunes[vehicleId] = clean;
    this.persist();
    return { ...clean };
  }

  public resetVehicle(vehicleId: VehicleId): VehicleProTune {
    return this.setTune(vehicleId, DEFAULT_PRO_TUNE);
  }
}

/**
 * Evaluates a damped harmonic drop-test offset (in meters, negative = compressed downward)
 * at elapsed time `tSec` after release for both the 2D Dyno rig diagram and live 3D garage bounce.
 */
export function evaluateDropTestDisplacement(
  tSec: number,
  natFreqHz: number,
  dampingRatio: number,
  initialDropM = 0.24
): number {
  if (tSec <= 0 || tSec > 3.2) return 0;
  const wn = Math.max(4, Math.min(24, natFreqHz * 2 * Math.PI));
  const zeta = Math.max(0.14, Math.min(1.4, dampingRatio));
  const env = Math.exp(-zeta * wn * tSec);
  if (zeta < 0.98) {
    const wd = wn * Math.sqrt(1 - zeta * zeta);
    // Drop hits bottom around first quarter-cycle, then rebounds & settles
    return -initialDropM * env * Math.sin(wd * tSec);
  }
  return -initialDropM * env * (wn * tSec);
}

/**
 * Renders the crisp live 2D Torque/Power Dyno curve (left ~64%) + interactive Suspension Drop-Test
 * stance visualizer (right ~36%) onto a high-DPI HTMLCanvasElement inside the Garage Dyno tab.
 */
export function drawDynoWorkshopCanvas(
  canvas: HTMLCanvasElement,
  spec: VehicleSpec,
  upgrades: UpgradeMultipliers,
  tune: VehicleProTune,
  dropTestAgeSec: number | null
): void {
  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(280, Math.round(rect.width || 380));
  const cssH = Math.max(124, Math.round(rect.height || 144));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  // Midnight steel workshop backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, cssH);
  bg.addColorStop(0, '#090d1f');
  bg.addColorStop(1, '#0d132b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cssW, cssH);

  const stockMetrics = computeDynoMetrics(spec, upgrades, DEFAULT_PRO_TUNE);
  const tunedMetrics = computeDynoMetrics(spec, upgrades, tune);
  const mults = resolveProTuneMultipliers(tune);

  const splitX = Math.round(cssW * 0.63);
  const padL = 26;
  const padR = 10;
  const padT = 18;
  const padB = 20;
  const plotW = Math.max(80, splitX - padL - padR);
  const plotH = Math.max(48, cssH - padT - padB);

  // Subtle divider between Dyno chart & Stance/Drop-Test bay
  ctx.strokeStyle = 'rgba(148,163,184,0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(splitX + 0.5, 8);
  ctx.lineTo(splitX + 0.5, cssH - 8);
  ctx.stroke();

  // Grid lines
  ctx.strokeStyle = 'rgba(148,163,184,0.1)';
  for (let i = 0; i <= 4; i++) {
    const gy = padT + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(padL + plotW, gy);
    ctx.stroke();
  }
  for (let i = 0; i <= 4; i++) {
    const gx = padL + (plotW * i) / 4;
    ctx.beginPath();
    ctx.moveTo(gx, padT);
    ctx.lineTo(gx, padT + plotH);
    ctx.stroke();
  }

  const maxSpeedAxis = Math.max(stockMetrics.topSpeedKmh, tunedMetrics.topSpeedKmh, 120) * 1.06;
  let maxY = 1.6;
  for (const pt of stockMetrics.curve) {
    if (pt.wheelTorqueNorm > maxY) maxY = pt.wheelTorqueNorm;
    if (pt.wheelPowerNorm > maxY) maxY = pt.wheelPowerNorm;
  }
  for (const pt of tunedMetrics.curve) {
    if (pt.wheelTorqueNorm > maxY) maxY = pt.wheelTorqueNorm;
    if (pt.wheelPowerNorm > maxY) maxY = pt.wheelPowerNorm;
  }
  maxY *= 1.12;

  const toX = (kmh: number) => padL + (kmh / maxSpeedAxis) * plotW;
  const toY = (val: number) => padT + plotH - (val / maxY) * plotH;

  const plotCurve = (
    pts: readonly DynoCurvePoint[],
    pick: (p: DynoCurvePoint) => number,
    stroke: string,
    lineW: number,
    dashed: boolean
  ) => {
    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineW;
    if (dashed) ctx.setLineDash([3, 3]);
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = toX(p.speedKmh);
      const y = toY(pick(p));
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  };

  // Stock dashed baselines
  plotCurve(stockMetrics.curve, (p) => p.wheelTorqueNorm, 'rgba(251,191,36,0.32)', 1.25, true);
  plotCurve(stockMetrics.curve, (p) => p.wheelPowerNorm, 'rgba(34,211,238,0.30)', 1.25, true);

  // Active tuned curves
  plotCurve(tunedMetrics.curve, (p) => p.wheelTorqueNorm, '#fbbf24', 2.2, false);
  plotCurve(tunedMetrics.curve, (p) => p.wheelPowerNorm, '#22d3ee', 2.2, false);

  // Header legend
  ctx.font = '700 9px ui-sans-serif, system-ui, sans-serif';
  ctx.fillStyle = '#fbbf24';
  ctx.fillText('TRQ', padL, 11);
  ctx.fillStyle = '#22d3ee';
  ctx.fillText('PWR', padL + 28, 11);
  ctx.fillStyle = 'rgba(148,163,184,0.75)';
  ctx.fillText('--- STOCK', padL + 58, 11);

  ctx.fillStyle = '#cbd5e1';
  ctx.textAlign = 'right';
  ctx.fillText(`${tunedMetrics.topSpeedKmh} KM/H`, padL + plotW, cssH - 6);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(148,163,184,0.65)';
  ctx.fillText('0', padL, cssH - 6);
  ctx.fillText('DYNO', 4, padT + 6);

  // --- Right Panel: Stance & Suspension Drop-Test Visualizer ---
  const bayX = splitX + 10;
  const bayW = cssW - bayX - 10;
  const groundY = cssH - 22;
  const cx = bayX + bayW * 0.5;

  ctx.fillStyle = 'rgba(148,163,184,0.85)';
  ctx.font = '700 8.5px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(
    dropTestAgeSec !== null ? 'DROP TEST LIVE' : 'STANCE / CoG',
    cx,
    11
  );

  // Ground line
  ctx.strokeStyle = 'rgba(165,102,139,0.55)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(bayX, groundY);
  ctx.lineTo(bayX + bayW, groundY);
  ctx.stroke();

  const bounceM =
    dropTestAgeSec !== null
      ? evaluateDropTestDisplacement(
          dropTestAgeSec,
          tunedMetrics.natFreqHz,
          tunedMetrics.dampingRatio,
          0.26
        )
      : 0;

  // Body elevation scales visibly with rideHeightMult + CoG pitch + bounce
  const wheelR = Math.max(9, Math.min(13, bayW * 0.105));
  const halfTrack = Math.min(bayW * 0.34, 42);
  const wheelCY = groundY - wheelR;
  const restStrokePx = 10 + (mults.rideHeightMult - 0.75) * 38; // ~10px slammed .. ~31px lifted
  const bouncePx = bounceM * 52;
  const bodyCenterY = Math.min(
    wheelCY - 5,
    wheelCY - restStrokePx - bouncePx
  );
  const pitchRad = tune.cogBias * 0.08 + bounceM * tune.cogBias * 0.16;

  // Draw coilover springs between axles and chassis
  const axleXs =
    spec.wheels.length >= 3
      ? [cx - halfTrack, cx, cx + halfTrack]
      : [cx - halfTrack, cx + halfTrack];

  for (const ax of axleXs) {
    const relX = ax - cx;
    const mountY = bodyCenterY + Math.sin(pitchRad) * relX;
    // Spring zigzag
    ctx.strokeStyle =
      tune.springStiffness > 0.2
        ? '#f97316'
        : tune.springStiffness < -0.2
          ? '#34d399'
          : '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const coils = 5;
    for (let c = 0; c <= coils; c++) {
      const t = c / coils;
      const sy = mountY + (wheelCY - mountY) * t;
      const sx = ax + (c === 0 || c === coils ? 0 : c % 2 === 0 ? -3.2 : 3.2);
      if (c === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();

    // Tire circle (slightly wider/flatter visual bulge when aired down)
    const squash = tune.tirePressure < 0 ? 1 - Math.abs(tune.tirePressure) * 0.09 : 1;
    ctx.save();
    ctx.translate(ax, groundY - wheelR * squash);
    ctx.scale(1 / squash, squash);
    ctx.fillStyle = '#0f172a';
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, wheelR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = spec.rimColor;
    ctx.beginPath();
    ctx.arc(0, 0, wheelR * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Chassis silhouette
  ctx.save();
  ctx.translate(cx, bodyCenterY);
  ctx.rotate(pitchRad);
  const bodyW = halfTrack * 2.28;
  const bodyH = 14;
  ctx.fillStyle = spec.paintColor;
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(-bodyW * 0.5, -bodyH, bodyW, bodyH, 3);
  ctx.fill();
  ctx.stroke();
  // Cabin roof cap
  ctx.fillStyle = 'rgba(15,23,42,0.75)';
  ctx.beginPath();
  ctx.roundRect(-bodyW * 0.24, -bodyH - 8, bodyW * 0.44, 9, 2);
  ctx.fill();

  // Center-of-Gravity crosshair dot
  const cogPx = (mults.cogOffsetX / 0.35) * (halfTrack * 0.65);
  ctx.fillStyle = '#f2d7ee';
  ctx.strokeStyle = '#0e103d';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(cogPx, -bodyH * 0.5, 3.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Bottom readout (frequency + damping ratio)
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '700 8.5px ui-monospace, SFMono-Regular, monospace';
  ctx.textAlign = 'center';
  ctx.fillText(
    `${tunedMetrics.natFreqHz.toFixed(1)}Hz · ζ${tunedMetrics.dampingRatio.toFixed(2)}`,
    cx,
    cssH - 6
  );

  ctx.restore();
}
