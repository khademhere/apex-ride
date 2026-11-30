export type BiomeId = 'alpine' | 'volcanic' | 'glacial';
export type VehicleId = 'trophy' | 'buggy' | 'crawler';
export type CameraMode = 'action' | 'chase' | 'side' | 'director';
export type GraphicsPreset = 'high' | 'ultra' | 'cinema';
export type ResolutionScale = 1.0 | 1.5 | 2.0;
export type WeatherMode = 'clear' | 'dynamic';
export type TimeOfDayMode = 'dynamic' | 'dawn' | 'golden' | 'twilight' | 'midnight';
export type UpgradeStatKey = 'engine' | 'suspension' | 'tires' | 'turbo';
export type ReplayCameraMode = 'recorded' | CameraMode;
export type GamePhase = 'title' | 'playing' | 'paused' | 'gameover';
export type GameOverReason = 'wreck' | 'fuel' | null;

export type VehicleUpgrades = Record<UpgradeStatKey, number>;

export interface GarageSaveData {
  version: 1;
  coins: number;
  selectedVehicle: VehicleId;
  bestByBiome: Record<BiomeId, number>;
  upgrades: Record<VehicleId, VehicleUpgrades>;
}

export interface UpgradeMultipliers {
  torqueMult: number;
  maxSpeedMult: number;
  stiffnessMult: number;
  dampingMult: number;
  gripMult: number;
  fuelCapMult: number;
  nitroCapMult: number;
  nitroRegenMult: number;
}

export type AIStateLabel =
  | 'CRUISE'
  | 'MOMENTUM CHARGE'
  | 'CREST FEATHER'
  | 'AIR ALIGN'
  | 'FUEL TARGET'
  | 'FULL SEND'
  | 'TIP RECOVERY'
  | `RUN-UP BACKUP (${number}/3)`
  | 'MANUAL';

export interface BiomeConfig {
  id: BiomeId;
  name: string;
  subtitle: string;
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
  surfaceTint: string;
  surfaceRoughnessBase: number;
  shoulderColor: string;
  cliffBaseColor: string;
  cliffStrataColor: string;
  emissiveColor: string;
  emissiveIntensity: number;
  mountainColors: [string, string, string, string];
  foliagePrimary: string;
  foliageSecondary: string;
  rockColor: string;
  dustColor: string;
  ambientParticleColor: string;
  ambientParticleMode: 'pollen' | 'embers' | 'snow';
  hasAurora: boolean;
  isNight: boolean;
}

export interface WheelSpec {
  id: string;
  localX: number;
  localY: number;
  radius: number;
  restLength: number;
  maxCompression: number;
  stiffness: number;
  damping: number;
  driven: boolean;
}

export interface VehicleSpec {
  id: VehicleId;
  name: string;
  tagline: string;
  mass: number;
  inertia: number;
  paintColor: string;
  accentColor: string;
  rimColor: string;
  caliperColor: string;
  engineTorque: number;
  brakeTorque: number;
  maxSpeed: number;
  airPitchTorque: number;
  tireGrip: number;
  fuelCapacity: number;
  fuelBurnIdle: number;
  fuelBurnThrottle: number;
  chassisWidth: number;
  chassisLength: number;
  chassisHeight: number;
  roofLocalPoints: Array<{ x: number; y: number }>;
  bumperLocalPoints: Array<{ x: number; y: number }>;
  wheels: WheelSpec[];
}

export interface WheelState {
  spec: WheelSpec;
  worldX: number;
  worldY: number;
  compression: number;
  prevCompression: number;
  grounded: boolean;
  groundY: number;
  groundSlope: number;
  spinAngle: number;
  angularVel: number;
  slipRatio: number;
  skidIntensity: number;
  normalForce: number;
}

export interface CollectibleItem {
  id: number;
  type: 'coin' | 'fuel';
  x: number;
  y: number;
  collected: boolean;
}

export interface ControlInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  lean: number; // -1 (nose down) .. +1 (nose up)
  nitro?: boolean;
}

export interface TelemetrySnapshot {
  phase: GamePhase;
  gameOverReason: GameOverReason;
  distance: number;
  bestDistance: number;
  speedKmh: number;
  peakSpeedKmh: number;
  rpm: number;
  rpmNorm: number;
  fuel: number;
  nitro: number;
  nitroActive: boolean;
  coins: number;
  runCoins: number;
  airTime: number;
  bestAirTime: number;
  flips: number;
  lastComboText: string;
  lastComboAge: number;
  autoplay: boolean;
  autoRestart: boolean;
  aiState: AIStateLabel;
  biomeId: BiomeId;
  vehicleId: VehicleId;
  cameraMode: CameraMode;
  graphicsPreset: GraphicsPreset;
  resolutionScale: ResolutionScale;
  weatherMode: WeatherMode;
  timeOfDayMode: TimeOfDayMode;
  timeOfDayLabel: string;
  slowMoEnabled: boolean;
  slowMoActive: boolean;
  directorShotName: string;
  garageOpen: boolean;
  photoMode: boolean;
  fps: number;
  renderWidth: number;
  renderHeight: number;
  muted: boolean;
  ghostEnabled: boolean;
  ghostActive: boolean;
  ghostDeltaMeters: number | null;
  ghostRecordDistance: number;
  proTelemetryOpen: boolean;
  replayActive: boolean;
  replayPlaying: boolean;
  replaySpeed: 0.25 | 0.5 | 1.0;
  replayOffsetSec: number;
  replayMinOffsetSec: number;
  replayCameraMode: ReplayCameraMode;
  replayFromGameOver: boolean;
}

export type TelemetrySurfaceTag = 'DRY' | 'WET' | 'ICE' | 'AIR';

export interface ProAxleTelemetry {
  id: string;
  compression: number; // 0..1 normalized
  grounded: boolean;
  slipRatio: number;
  normalForce: number;
  surface: TelemetrySurfaceTag;
}

export interface LookAheadSample {
  dx: number;
  x: number;
  y: number;
  slope: number;
}

export interface ProTelemetryFrame {
  axles: ProAxleTelemetry[];
  maxSlip: number;
  tractionPct: number;
  surfaceTag: TelemetrySurfaceTag;
  torquePct: number;
  nitroActive: boolean;
  nitroPct: number;
  gLong: number;
  gVert: number;
  speedKmh: number;
  rpmNorm: number;
  vehicleX: number;
  vehicleY: number;
  vehicleAngle: number;
  aiState: AIStateLabel;
  lookAhead: LookAheadSample[];
  upcomingFuels: Array<{ dx: number; y: number }>;
}

export const BIOMES: Record<BiomeId, BiomeConfig> = {
  alpine: {
    id: 'alpine',
    name: 'Golden Alpine Ridge',
    subtitle: 'Sunlit high-altitude pine pass & stratified granite',
    skyZenith: '#16325b',
    skyHorizon: '#f49b56',
    sunColor: '#ffd59a',
    sunElevation: 0.24,
    sunAzimuth: 0.42,
    fogColor: '#d79066',
    fogDensity: 0.0046,
    keyLightColor: '#ffcf96',
    keyLightIntensity: 3.1,
    hemiSkyColor: '#7eb2e8',
    hemiGroundColor: '#5c4128',
    hemiIntensity: 1.05,
    rimLightColor: '#ffe2b8',
    rimLightIntensity: 1.4,
    surfaceTint: '#c8b49c',
    surfaceRoughnessBase: 0.78,
    shoulderColor: '#3f5a2c',
    cliffBaseColor: '#3c312b',
    cliffStrataColor: '#6b5748',
    emissiveColor: '#000000',
    emissiveIntensity: 0.0,
    mountainColors: ['#6e616b', '#4d4859', '#323846', '#212c33'],
    foliagePrimary: '#244729',
    foliageSecondary: '#315e35',
    rockColor: '#6b6763',
    dustColor: '#cfa57a',
    ambientParticleColor: '#ffe4ad',
    ambientParticleMode: 'pollen',
    hasAurora: false,
    isNight: false,
  },
  volcanic: {
    id: 'volcanic',
    name: 'Obsidian Volcanic Canyon',
    subtitle: 'Basalt switchbacks over glowing magma fissures',
    skyZenith: '#100c1c',
    skyHorizon: '#78261e',
    sunColor: '#ff6f3c',
    sunElevation: 0.14,
    sunAzimuth: 0.6,
    fogColor: '#3b191b',
    fogDensity: 0.0058,
    keyLightColor: '#ff8e61',
    keyLightIntensity: 2.3,
    hemiSkyColor: '#503d66',
    hemiGroundColor: '#42160d',
    hemiIntensity: 0.9,
    rimLightColor: '#ff5222',
    rimLightIntensity: 2.1,
    surfaceTint: '#7a7274',
    surfaceRoughnessBase: 0.85,
    shoulderColor: '#2a2224',
    cliffBaseColor: '#1e191b',
    cliffStrataColor: '#3b2421',
    emissiveColor: '#ff4800',
    emissiveIntensity: 2.2,
    mountainColors: ['#2a1a22', '#201319', '#170f14', '#110b0e'],
    foliagePrimary: '#2e2524',
    foliageSecondary: '#47312c',
    rockColor: '#302a2e',
    dustColor: '#594641',
    ambientParticleColor: '#ff7024',
    ambientParticleMode: 'embers',
    hasAurora: false,
    isNight: true,
  },
  glacial: {
    id: 'glacial',
    name: 'Glacial Aurora Pass',
    subtitle: 'Arctic ice ridges beneath shimmering aurora curtains',
    skyZenith: '#050d1c',
    skyHorizon: '#163854',
    sunColor: '#a8e4ff',
    sunElevation: 0.36,
    sunAzimuth: -0.45,
    fogColor: '#122b40',
    fogDensity: 0.0055,
    keyLightColor: '#9edbff',
    keyLightIntensity: 2.1,
    hemiSkyColor: '#46b89f',
    hemiGroundColor: '#1b2b3d',
    hemiIntensity: 0.95,
    rimLightColor: '#59f2c8',
    rimLightIntensity: 1.7,
    surfaceTint: '#dbeaf5',
    surfaceRoughnessBase: 0.42,
    shoulderColor: '#c4e0f2',
    cliffBaseColor: '#25394d',
    cliffStrataColor: '#486c8a',
    emissiveColor: '#176c82',
    emissiveIntensity: 0.28,
    mountainColors: ['#203b54', '#182f45', '#122436', '#0c1926'],
    foliagePrimary: '#1d4045',
    foliageSecondary: '#86b5cc',
    rockColor: '#4b6478',
    dustColor: '#d9f0ff',
    ambientParticleColor: '#eaf7ff',
    ambientParticleMode: 'snow',
    hasAurora: true,
    isNight: true,
  },
};

export const VEHICLES: Record<VehicleId, VehicleSpec> = {
  trophy: {
    id: 'trophy',
    name: 'Baja Trophy Truck',
    tagline: 'Long-travel coilovers · Balanced torque & suspension',
    mass: 1.0,
    inertia: 1.75,
    paintColor: '#e84a27',
    accentColor: '#f8fafc',
    rimColor: '#c7a45a',
    caliperColor: '#ef4444',
    engineTorque: 27.5,
    brakeTorque: 26.0,
    maxSpeed: 31.0,
    airPitchTorque: 4.9,
    tireGrip: 1.28,
    fuelCapacity: 100,
    fuelBurnIdle: 0.45,
    fuelBurnThrottle: 2.15,
    chassisWidth: 2.05,
    chassisLength: 4.25,
    chassisHeight: 1.08,
    roofLocalPoints: [
      { x: -0.55, y: 1.08 },
      { x: 0.45, y: 1.05 },
      { x: -1.65, y: 0.72 },
    ],
    bumperLocalPoints: [
      { x: 2.12, y: 0.08 },
      { x: 2.02, y: 0.36 },
      { x: -2.12, y: 0.12 },
      { x: -2.02, y: 0.42 },
    ],
    wheels: [
      {
        id: 'rear',
        localX: -1.48,
        localY: -0.22,
        radius: 0.54,
        restLength: 0.50,
        maxCompression: 0.42,
        stiffness: 84,
        damping: 9.4,
        driven: true,
      },
      {
        id: 'front',
        localX: 1.48,
        localY: -0.22,
        radius: 0.54,
        restLength: 0.50,
        maxCompression: 0.42,
        stiffness: 86,
        damping: 9.6,
        driven: true,
      },
    ],
  },
  buggy: {
    id: 'buggy',
    name: 'Carbon Rally Buggy',
    tagline: 'Ultralight chromoly frame · Agile mid-air rotation',
    mass: 0.78,
    inertia: 1.18,
    paintColor: '#0ea5e9',
    accentColor: '#facc15',
    rimColor: '#e2e8f0',
    caliperColor: '#f97316',
    engineTorque: 24.0,
    brakeTorque: 22.0,
    maxSpeed: 34.0,
    airPitchTorque: 5.8,
    tireGrip: 1.24,
    fuelCapacity: 100,
    fuelBurnIdle: 0.4,
    fuelBurnThrottle: 1.95,
    chassisWidth: 1.92,
    chassisLength: 3.75,
    chassisHeight: 0.96,
    roofLocalPoints: [
      { x: -0.45, y: 0.98 },
      { x: 0.35, y: 0.94 },
      { x: -1.55, y: 0.78 },
    ],
    bumperLocalPoints: [
      { x: 1.84, y: 0.06 },
      { x: 1.65, y: 0.26 },
      { x: -1.82, y: 0.12 },
      { x: -1.76, y: 0.36 },
    ],
    wheels: [
      {
        id: 'rear',
        localX: -1.34,
        localY: -0.20,
        radius: 0.48,
        restLength: 0.48,
        maxCompression: 0.40,
        stiffness: 70,
        damping: 7.9,
        driven: true,
      },
      {
        id: 'front',
        localX: 1.34,
        localY: -0.20,
        radius: 0.46,
        restLength: 0.48,
        maxCompression: 0.40,
        stiffness: 68,
        damping: 7.7,
        driven: true,
      },
    ],
  },
  crawler: {
    id: 'crawler',
    name: '6×6 Armored Crawler',
    tagline: 'Triple independent axles · Relentless hill-climb grip',
    mass: 1.62,
    inertia: 3.1,
    paintColor: '#4b5c43',
    accentColor: '#f59e0b',
    rimColor: '#475569',
    caliperColor: '#f59e0b',
    engineTorque: 39.0,
    brakeTorque: 36.0,
    maxSpeed: 26.5,
    airPitchTorque: 6.4,
    tireGrip: 1.48,
    fuelCapacity: 115,
    fuelBurnIdle: 0.55,
    fuelBurnThrottle: 2.3,
    chassisWidth: 2.25,
    chassisLength: 5.05,
    chassisHeight: 1.28,
    roofLocalPoints: [
      { x: -0.1, y: 1.26 },
      { x: 1.05, y: 1.24 },
      { x: -1.95, y: 0.78 },
    ],
    bumperLocalPoints: [
      { x: 2.46, y: 0.12 },
      { x: 2.35, y: 0.45 },
      { x: -2.52, y: 0.14 },
      { x: -2.45, y: 0.32 },
    ],
    wheels: [
      {
        id: 'rear',
        localX: -1.86,
        localY: -0.24,
        radius: 0.59,
        restLength: 0.50,
        maxCompression: 0.42,
        stiffness: 90,
        damping: 10.8,
        driven: true,
      },
      {
        id: 'mid',
        localX: -0.15,
        localY: -0.24,
        radius: 0.59,
        restLength: 0.50,
        maxCompression: 0.42,
        stiffness: 94,
        damping: 11.2,
        driven: true,
      },
      {
        id: 'front',
        localX: 1.72,
        localY: -0.24,
        radius: 0.59,
        restLength: 0.50,
        maxCompression: 0.42,
        stiffness: 98,
        damping: 11.6,
        driven: true,
      },
    ],
  },
};
