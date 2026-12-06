export type BiomeId = 'alpine' | 'volcanic' | 'aurora' | 'cyber-canyon' | 'monsoon';
export type VehicleId =
  | 'baja-truck'
  | 'rally-buggy'
  | 'armored-6x6'
  | 'cyber-rover'
  | 'sand-rail';
export type CameraMode = 'action' | 'chase' | 'side' | 'director';
export type GraphicsPreset = 'high' | 'ultra' | 'cinema';
export type ResolutionScale = 1.0 | 1.5 | 2.0;
export type HazardIntensity = 'off' | 'standard' | 'extreme';
export type WeatherModeId = 'clear' | 'dynamic-fronts' | 'storm-lock';
export type WeatherMode = WeatherModeId | 'dynamic';
export type StormStageId = 'clear' | 'overcast' | 'peak-storm' | 'sunbreak';

export interface HazardConfig {
  intensity: HazardIntensity;
  weatherMode: WeatherModeId;
  photosensitivitySafe: boolean;
}

export interface BoulderState {
  active: boolean;
  zoneId: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  omega: number;
  radius: number;
  bouncedOnce: boolean;
}

export interface CollapsingBridgePlank {
  index: number;
  x: number;
  baseY: number;
  slope: number;
  y: number;
  vy: number;
  rot: number;
  vRot: number;
  loadTimer: number;
  detached: boolean;
  restoreTimer: number;
}

export interface GeyserVentState {
  id: number;
  x: number;
  y: number;
  phase: 'dormant' | 'telegraph' | 'erupting';
  phaseTimer: number;
  intensity: number;
}

export interface WindGustState {
  active: boolean;
  direction: -1 | 0 | 1;
  speedMs: number;
  targetSpeedMs: number;
  remainingSec: number;
}

export interface BlackIceZone {
  id: number;
  startX: number;
  endX: number;
}

export interface HazardTelemetryForAI {
  boulderAheadDist: number | null;
  boulderSpeedVx: number;
  onCollapsingBridge: boolean;
  collapsingBridgeAheadDist: number | null;
  onBlackIce: boolean;
  blackIceAheadDist: number | null;
  geyserAheadDist: number | null;
  geyserPhase: 'dormant' | 'telegraph' | 'erupting' | null;
  windSpeedMs: number;
  windDirection: -1 | 0 | 1;
}

export interface DynamicWeatherState {
  mode: WeatherModeId;
  stage: StormStageId;
  stormIntensity: number; // 0..1
  cloudDensityMult: number;
  cloudDarken: number;
  puddleRoughness: number;
  puddleOpacity: number;
  globalGripMult: number;
  precipDensity: number;
  windSpeedMs: number;
  windDirection: -1 | 0 | 1;
  lightningFlashDue: boolean;
  lightningGlow: number;
  thunderDelaySec: number;
}

export interface ReplayBoulderSnapshot {
  active: boolean;
  x: number;
  y: number;
  rot: number;
  radius: number;
}

export interface ReplayHazardSnapshot {
  stormIntensity: number;
  lightningGlow: number;
  windSpeedMs: number;
  windDirection: -1 | 0 | 1;
  geyserPulse: number;
  boulders: ReplayBoulderSnapshot[];
  collapsedPlankBits: number;
  collapsedSpanStartX: number;
}

export type TimeOfDayMode = 'dynamic' | 'dawn' | 'golden' | 'twilight' | 'midnight';
export type UpgradeStatKey = 'engine' | 'suspension' | 'tires' | 'turbo';
export type ReplayCameraMode = 'recorded' | CameraMode;
export type GamePhase = 'title' | 'playing' | 'paused' | 'gameover';
export type GameOverReason = 'wreck' | 'fuel' | null;

export type DrivetrainType = 'combustion' | 'ev' | 'twin-turbo';
export type PaintFinishId =
  | 'gloss-clearcoat'
  | 'satin-metallic'
  | 'matte-carbon'
  | 'anodized-chrome';
export type RimFinishId = 'brushed-alloy' | 'gold-bronze' | 'gloss-black' | 'neon-trim';
export type HeadlightTintId = 'rally-amber' | 'xenon-white' | 'ice-cyan' | 'neon-violet';

export interface VehicleLivery {
  bodyColor: string;
  paintFinish: PaintFinishId;
  rimFinish: RimFinishId;
  headlightTint: HeadlightTintId;
  underglowEnabled: boolean;
  underglowColor: string;
}

export type LiverySaveData = {
  version: 1;
  vehicles: Record<VehicleId, VehicleLivery>;
};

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

export function normalizeBiomeId(raw: unknown): BiomeId {
  if (raw === 'glacial' || raw === 'aurora') return 'aurora';
  if (raw === 'volcanic') return 'volcanic';
  if (raw === 'cyber-canyon') return 'cyber-canyon';
  if (raw === 'monsoon') return 'monsoon';
  return 'alpine';
}

export function normalizeVehicleId(raw: unknown): VehicleId {
  if (raw === 'trophy' || raw === 'baja-truck') return 'baja-truck';
  if (raw === 'buggy' || raw === 'rally-buggy') return 'rally-buggy';
  if (raw === 'crawler' || raw === 'armored-6x6') return 'armored-6x6';
  if (raw === 'cyber-rover') return 'cyber-rover';
  if (raw === 'sand-rail') return 'sand-rail';
  return 'baja-truck';
}

export type AIStateLabel =
  | 'CRUISE'
  | 'MOMENTUM CHARGE'
  | 'CREST FEATHER'
  | 'AIR ALIGN'
  | 'FUEL TARGET'
  | 'FULL SEND'
  | 'TIP RECOVERY'
  | 'BRIDGE CROSS'
  | 'STUNT FLIP'
  | 'SLIPSTREAM PASS'
  | 'BRIDGE SPRINT'
  | 'BOULDER EVADE'
  | 'ICE FEATHER'
  | `RUN-UP BACKUP (${number}/3)`
  | 'MANUAL';

export type AiPersonalityId = 'safe-explorer' | 'stunt-showman' | 'speedrunner';

export interface UserAppPrefs {
  version: 1;
  skipIntroScreen: boolean;
  showGpuMemory: boolean;
  aiPersonality: AiPersonalityId;
  damageModel?: DamageModelId;
}

export interface BenchmarkRecommendation {
  recommendedPreset: GraphicsPreset;
  recommendedScale: ResolutionScale;
  reason: string;
}

export interface BenchmarkReport {
  timestamp: number;
  durationSec: number;
  seedCode: string;
  gpuName: string;
  isSoftwareGl: boolean;
  preset: GraphicsPreset;
  scale: ResolutionScale;
  renderWidth: number;
  renderHeight: number;
  totalFrames: number;
  avgFps: number;
  onePercentLowFps: number;
  pointOnePercentLowFps: number;
  minFrameMs: number;
  maxFrameMs: number;
  drawCalls: number;
  triangles: number;
  sparklineFps: number[];
  recommendation: BenchmarkRecommendation;
}

export interface MemorySnapshot {
  geometries: number;
  textures: number;
  programs: number;
  calls: number;
  triangles: number;
}

export type RivalCount = 0 | 1 | 2 | 3;
export type RivalCollisionMode = 'parallel-lanes' | 'same-lane-contact';
export type PackPacingMode = 'pure-sim' | 'close-pack';

export interface PackRaceConfig {
  version: 1;
  rivalCount: RivalCount;
  collisionMode: RivalCollisionMode;
  pacingMode: PackPacingMode;
  showRivalTags: boolean;
}

export interface RivalIdentity {
  slot: number;
  id: string;
  name: string;
  colorHex: string;
  vehicleId: VehicleId;
  personality: AiPersonalityId;
  laneZ: number;
}

export interface RivalRuntimeState {
  slot: number;
  identity: RivalIdentity;
  x: number;
  y: number;
  vx: number;
  vy: number;
  speedKmh: number;
  angle: number;
  nitroActive: boolean;
  brakeInput: number;
  aiState: AIStateLabel;
  distance: number;
  gapToPlayerMeters: number;
  wrecked: boolean;
  respawning: boolean;
  fadeAlpha: number;
  overtakeCount: number;
  peakSpeedKmh: number;
  airTimeTotal: number;
  bridgesCrossed: number;
  wheelCount: number;
  wheelOffsets: [number, number, number];
  wheelSpins: [number, number, number];
}

export interface SlipstreamTelemetry {
  active: boolean;
  charge: number;
  targetName: string | null;
  distanceMeters: number | null;
}

export interface BridgeLoadPoint {
  x: number;
  weight: number;
}

export interface RaceStandingsEntry {
  isPlayer: boolean;
  slot: number;
  rank: number;
  name: string;
  colorHex: string;
  vehicleName: string;
  distance: number;
  gapMeters: number;
  gapSec: number | null;
  speedKmh: number;
  peakSpeedKmh: number;
  airTimeTotal: number;
  bridgesCrossed: number;
  overtakes: number;
  nitroActive: boolean;
  statusTag: string;
  finished: boolean;
  finishTimeSec: number | null;
}

export interface ReplayRivalSnapshot {
  active: boolean;
  vehicleId: VehicleId;
  colorHex: string;
  x: number;
  y: number;
  rot: number;
  laneZ: number;
  wheelCount: number;
  wheelOffsets: [number, number, number];
  wheelSpins: [number, number, number];
  nitroIntensity: number;
}

export interface PackTelemetrySummary {
  playerRank: number;
  totalCars: number;
  slipstream: SlipstreamTelemetry;
  standings: RaceStandingsEntry[];
  overtakes: number;
  peakSpeedKmh: number;
  airTimeTotal: number;
  bridgesCrossed: number;
}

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
  ambientParticleMode: 'pollen' | 'embers' | 'snow' | 'dust-motes' | 'rain';
  hasAurora: boolean;
  hasWaterfalls?: boolean;
  isNight: boolean;
}

export interface WheelSpec {
  id: string;
  localX: number;
  localY: number;
  radius: number;
  widthScale?: number;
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
  drivetrain: DrivetrainType;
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
  // Prompt 8 additions
  wearLevel: number;
  wetnessLevel: number;
  wearKind: WearKind;
  casEnabled: boolean;
  audioMixer: AudioMixerConfig;
  // Prompt 9 additions
  gameMode: GameModeId;
  seedCode: string;
  sprintElapsedSec: number;
  sprintFinished: boolean;
  sprintMedal: MedalTier;
  sprintBestSec: number | null;
  sprintSplits: SprintSplit[];
  ecoEfficiencyMPerPct: number;
  fuelBurnedTotalPct: number;
  combo: ComboState;
  activeToast: ToastNotification | null;
  // Prompt 10, 11 & 11.1 additions
  aiPersonality: AiPersonalityId;
  skipIntroScreen: boolean;
  showGpuMemory: boolean;
  gpuMemory: MemorySnapshot;
  benchmarkRunning: boolean;
  benchmarkProgressSec: number;
  packConfig: PackRaceConfig;
  packSummary: PackTelemetrySummary;
  photoFocusLabel: string;
  // Prompt 12 additions
  hazardConfig: HazardConfig;
  stormStage: StormStageId;
  stormIntensity: number;
  windSpeedMs: number;
  windDirection: -1 | 0 | 1;
  rockslideWarningActive: boolean;
  activeHazardTag: string;
  // Prompt 13 additions
  trackEditorOpen?: boolean;
  activeCustomTrackName?: string | null;
  activeCustomTrackGoalX?: number | null;
  // Prompt 14 additions
  damageModel?: DamageModelId;
  damageState?: VehicleDamageSnapshot;
  activeTunePreset?: TunePresetId;
  activeFieldRepairCost?: number;
}

export type WearKind = 'mud' | 'ash' | 'canyon-dust' | 'frost';

export interface WearTelemetry {
  wearLevel: number;
  wetnessLevel: number;
  kind: WearKind;
}

export interface PostFxConfig {
  casEnabled: boolean;
  casStrength: number;
  vignetteIntensity: number;
  filmGrainIntensity: number;
  anamorphicIntensity: number;
}

export interface AudioMixerConfig {
  version: 1;
  master: number; // 0..1
  sfx: number; // 0..1
  ambient: number; // 0..1
  muted: boolean;
}

export type GameModeId = 'endless' | 'time-attack' | 'eco-fuel';
export type MedalTier = 'none' | 'bronze' | 'silver' | 'gold' | 'platinum';

export type StuntType =
  | 'BIG_AIR'
  | 'FRONT_FLIP'
  | 'BACK_FLIP'
  | 'PERFECT_TOUCHDOWN'
  | 'BRIDGE_FLYER'
  | 'WRECKING_BALL'
  | 'CLOSE_CALL';

export interface StuntEvent {
  type: StuntType;
  label: string;
  basePoints: number;
  baseCoins: number;
  nitroGain: number;
  timestamp: number;
}

export interface ComboState {
  active: boolean;
  multiplier: number;
  maxMultiplier: number;
  chainCount: number;
  timer: number;
  maxTimer: number;
  bankCoins: number;
  totalStuntPoints: number;
  recentStunts: StuntEvent[];
  lastBankBanner: string;
  lastBankAge: number;
}

export interface SprintSplit {
  gateMeters: 250 | 500 | 750 | 1000;
  elapsedSec: number;
  deltaSec: number | null;
}

export interface TimeAttackRecord {
  bestTimeSec: number;
  medal: MedalTier;
  splits: number[];
  vehicleId: VehicleId;
  seedCode: string;
}

export type AchievementId =
  | 'first-milestone'
  | 'ridge-conqueror'
  | 'apex-legend'
  | 'zero-gravity'
  | 'acrobat'
  | 'butter-landing'
  | 'bridge-runner'
  | 'demolition-crew'
  | 'gold-sprinter'
  | 'world-traveler'
  | 'master-mechanic'
  | 'shutterbug';

export interface AchievementDef {
  id: AchievementId;
  title: string;
  description: string;
  target: number;
  badgeColor: string;
}

export interface AchievementProgressItem {
  unlocked: boolean;
  progress: number;
  unlockedAt: number | null;
}

export interface ToastNotification {
  id: number;
  kind: 'achievement' | 'combo' | 'mode';
  title: string;
  subtitle: string;
  accent: string;
}

export interface ChallengeProgressSave {
  version: 1;
  seedCode: string;
  lastMode: GameModeId;
  sprintRecords: Partial<Record<string, TimeAttackRecord>>;
  ecoBestByBiome: Record<BiomeId, number>;
  visitedBiomes: BiomeId[];
  achievements: Record<AchievementId, AchievementProgressItem>;
  totalPropsShattered: number;
  totalBridgesCrossed: number;
  totalFlips: number;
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
  aurora: {
    id: 'aurora',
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
  'cyber-canyon': {
    id: 'cyber-canyon',
    name: 'Cyber-Neon Red Rock Canyon',
    subtitle: 'Terracotta mesa gorges & obsidian basalt under neon dusk',
    skyZenith: '#0E103D',
    skyHorizon: '#69306D',
    sunColor: '#F2D7EE',
    sunElevation: 0.16,
    sunAzimuth: 0.52,
    fogColor: '#422052',
    fogDensity: 0.0049,
    keyLightColor: '#F2D7EE',
    keyLightIntensity: 2.45,
    hemiSkyColor: '#A5668B',
    hemiGroundColor: '#3a1b18',
    hemiIntensity: 0.96,
    rimLightColor: '#c084fc',
    rimLightIntensity: 2.0,
    surfaceTint: '#252438',
    surfaceRoughnessBase: 0.46,
    shoulderColor: '#9e472b',
    cliffBaseColor: '#5c2618',
    cliffStrataColor: '#b34c29',
    emissiveColor: '#A5668B',
    emissiveIntensity: 0.72,
    mountainColors: ['#3b1d45', '#512442', '#3a1a28', '#22111d'],
    foliagePrimary: '#69306D',
    foliageSecondary: '#c45a36',
    rockColor: '#7a3322',
    dustColor: '#d87c54',
    ambientParticleColor: '#ffb570',
    ambientParticleMode: 'dust-motes',
    hasAurora: false,
    isNight: true,
  },
  monsoon: {
    id: 'monsoon',
    name: 'Emerald Monsoon Highlands',
    subtitle: 'Rain-drenched moss cliffs, waterfalls & slick peat tracks',
    skyZenith: '#0B2420',
    skyHorizon: '#2D6A4F',
    sunColor: '#95D5B2',
    sunElevation: 0.22,
    sunAzimuth: -0.32,
    fogColor: '#1b4332',
    fogDensity: 0.0062,
    keyLightColor: '#b7e4c7',
    keyLightIntensity: 2.25,
    hemiSkyColor: '#52b788',
    hemiGroundColor: '#12261c',
    hemiIntensity: 1.05,
    rimLightColor: '#74c69d',
    rimLightIntensity: 1.65,
    surfaceTint: '#484f46',
    surfaceRoughnessBase: 0.34,
    shoulderColor: '#2d6a4f',
    cliffBaseColor: '#1b4332',
    cliffStrataColor: '#3c5e4c',
    emissiveColor: '#000000',
    emissiveIntensity: 0.0,
    mountainColors: ['#1b4332', '#143628', '#0e291e', '#091c14'],
    foliagePrimary: '#1b4332',
    foliageSecondary: '#40916c',
    rockColor: '#2f3d36',
    dustColor: '#6f8572',
    ambientParticleColor: '#b8f2e6',
    ambientParticleMode: 'rain',
    hasAurora: false,
    hasWaterfalls: true,
    isNight: false,
  },
};

export const VEHICLES: Record<VehicleId, VehicleSpec> = {
  'baja-truck': {
    id: 'baja-truck',
    name: 'Baja Trophy Truck',
    tagline: 'Long-travel coilovers · Balanced torque & suspension',
    drivetrain: 'combustion',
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
  'rally-buggy': {
    id: 'rally-buggy',
    name: 'Carbon Rally Buggy',
    tagline: 'Ultralight chromoly frame · Agile mid-air rotation',
    drivetrain: 'combustion',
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
  'armored-6x6': {
    id: 'armored-6x6',
    name: '6×6 Armored Crawler',
    tagline: 'Triple independent axles · Relentless hill-climb grip',
    drivetrain: 'combustion',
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
  'cyber-rover': {
    id: 'cyber-rover',
    name: 'Cyber-Rover Electric 4×4',
    tagline: 'Flat 0-RPM EV torque · Cantilevered rockers & regen',
    drivetrain: 'ev',
    mass: 0.92,
    inertia: 1.56,
    paintColor: '#312e81',
    accentColor: '#22d3ee',
    rimColor: '#cbd5e1',
    caliperColor: '#06b6d4',
    engineTorque: 27.2,
    brakeTorque: 29.0,
    maxSpeed: 33.5,
    airPitchTorque: 5.5,
    tireGrip: 1.39,
    fuelCapacity: 105,
    fuelBurnIdle: 0.25,
    fuelBurnThrottle: 1.8,
    chassisWidth: 2.08,
    chassisLength: 4.1,
    chassisHeight: 1.04,
    roofLocalPoints: [
      { x: -0.45, y: 1.06 },
      { x: 0.25, y: 1.08 },
      { x: -1.68, y: 0.72 },
    ],
    bumperLocalPoints: [
      { x: 2.04, y: 0.08 },
      { x: 1.94, y: 0.34 },
      { x: -2.02, y: 0.1 },
      { x: -1.94, y: 0.42 },
    ],
    wheels: [
      {
        id: 'rear',
        localX: -1.44,
        localY: -0.22,
        radius: 0.52,
        widthScale: 1.08,
        restLength: 0.50,
        maxCompression: 0.41,
        stiffness: 82,
        damping: 9.2,
        driven: true,
      },
      {
        id: 'front',
        localX: 1.44,
        localY: -0.22,
        radius: 0.52,
        widthScale: 1.08,
        restLength: 0.50,
        maxCompression: 0.41,
        stiffness: 84,
        damping: 9.4,
        driven: true,
      },
    ],
  },
  'sand-rail': {
    id: 'sand-rail',
    name: 'Twin-Turbo Sand Rail Monster',
    tagline: 'Staggered paddle tires · Explosive mid-RPM turbo surge',
    drivetrain: 'twin-turbo',
    mass: 0.78,
    inertia: 1.24,
    paintColor: '#d946ef',
    accentColor: '#facc15',
    rimColor: '#e2e8f0',
    caliperColor: '#f43f5e',
    engineTorque: 31.2,
    brakeTorque: 24.5,
    maxSpeed: 37.5,
    airPitchTorque: 6.15,
    tireGrip: 1.34,
    fuelCapacity: 100,
    fuelBurnIdle: 0.45,
    fuelBurnThrottle: 2.2,
    chassisWidth: 2.12,
    chassisLength: 4.05,
    chassisHeight: 1.02,
    roofLocalPoints: [
      { x: -0.52, y: 1.04 },
      { x: 0.36, y: 0.98 },
      { x: -1.62, y: 0.66 },
    ],
    bumperLocalPoints: [
      { x: 1.98, y: 0.06 },
      { x: 1.78, y: 0.25 },
      { x: -2.04, y: 0.14 },
      { x: -1.9, y: 0.42 },
    ],
    wheels: [
      {
        id: 'rear',
        localX: -1.42,
        localY: -0.24,
        radius: 0.59,
        widthScale: 1.55,
        restLength: 0.54,
        maxCompression: 0.44,
        stiffness: 76,
        damping: 8.6,
        driven: true,
      },
      {
        id: 'front',
        localX: 1.46,
        localY: -0.20,
        radius: 0.44,
        widthScale: 0.65,
        restLength: 0.52,
        maxCompression: 0.42,
        stiffness: 70,
        damping: 7.9,
        driven: true,
      },
    ],
  },
};

export const BIOME_ORDER: readonly BiomeId[] = [
  'alpine',
  'volcanic',
  'aurora',
  'cyber-canyon',
  'monsoon',
];

export const VEHICLE_ORDER: readonly VehicleId[] = [
  'baja-truck',
  'rally-buggy',
  'armored-6x6',
  'cyber-rover',
  'sand-rail',
];

export const AI_PERSONALITIES: Record<
  AiPersonalityId,
  { id: AiPersonalityId; label: string; shortLabel: string }
> = {
  'safe-explorer': {
    id: 'safe-explorer',
    label: 'Safe Explorer',
    shortLabel: 'SAFE',
  },
  'stunt-showman': {
    id: 'stunt-showman',
    label: 'Stunt Showman',
    shortLabel: 'STUNT',
  },
  speedrunner: {
    id: 'speedrunner',
    label: 'Speedrunner',
    shortLabel: 'SPEED',
  },
};

// Prompt 13 — Interactive 2D Spline Track Studio contracts
export interface TrackSplineNode {
  id: string;
  x: number;
  y: number;
}

export type CustomObjectKind =
  | 'suspension-bridge'
  | 'collapsing-bridge'
  | 'launch-ramp'
  | 'fuel-canister'
  | 'coin-arc'
  | 'prop-cluster'
  | 'hazard-boulder'
  | 'hazard-geyser'
  | 'hazard-black-ice'
  | 'finish-arch';

export interface CustomTrackObject {
  id: string;
  kind: CustomObjectKind;
  x: number;
  spanM?: number;       // 20–36m for bridges
  angleDeg?: number;    // 10–26° for launch-ramp
  lengthM?: number;     // 6–14m for launch-ramp
  coinCount?: number;   // 5–10 for coin-arc
  arcHeightM?: number;  // 0.8–4.0m for coin-arc
  zoneWidthM?: number;  // 20–40m for hazard-black-ice
}

export interface CustomTrackBlueprint {
  version: 1;
  id: string;
  name: string;
  biomeId: BiomeId;
  weatherMode: WeatherModeId;
  timeOfDay: TimeOfDayMode;
  goalX: number;
  nodes: TrackSplineNode[];
  objects: CustomTrackObject[];
  updatedAt: number;
  builtIn?: boolean;
}

export interface CompiledCustomTrack {
  blueprint: CustomTrackBlueprint;
  stepM: 0.5;
  maxX: number;
  heightLut: Float32Array;
  slopeLut: Float32Array;
  ravineCarves: Array<{ startX: number; endX: number; depthM: number }>;
}

// Prompt 14 — Pro Suspension & Drivetrain Dyno Tuning + Mechanical Damage contracts
export type DamageModelId = 'arcade' | 'simulation';

export type TunePresetId =
  | 'stock'
  | 'hill-climber'
  | 'big-air-stunt'
  | 'high-speed-baja'
  | 'custom';

export interface VehicleProTune {
  springStiffness: number; // normalized [-1.0, +1.0], 0 = stock (maps to k mult 0.65x – 1.45x)
  damperStrength: number;  // normalized [-1.0, +1.0], 0 = stock (maps to c mult 0.60x – 1.50x)
  rideHeight: number;      // normalized [-1.0, +1.0], 0 = stock (maps to travel/rest -25% – +30%)
  finalDrive: number;      // normalized [-1.0, +1.0], 0 = stock (maps to ratio 0.75x – 1.30x)
  tirePressure: number;    // normalized [-1.0, +1.0], 0 = stock (maps to pressure 0.75x – 1.25x)
  cogBias: number;         // normalized [-1.0, +1.0], 0 = stock (maps to -0.35m Rear – +0.35m Front)
  presetId: TunePresetId;
}

export interface ResolvedTuneMultipliers {
  springMult: number;      // 0.65 – 1.45
  damperMult: number;      // 0.60 – 1.50
  rideHeightMult: number;  // 0.75 – 1.30
  finalDriveRatio: number; // 0.75 – 1.30
  torqueMult: number;      // derived from finalDriveRatio
  maxSpeedMult: number;    // derived inversely from finalDriveRatio
  pressureMult: number;    // 0.75 – 1.25
  tireGripMult: number;    // derived from tirePressure
  rollingDragMult: number; // derived from tirePressure
  bumpAbsorbMult: number;  // landing damage mitigation from spring/damper/pressure balance
  cogOffsetX: number;      // -0.35m (Rear) to +0.35m (Front)
}

export type DamageSubsystemId = 'engine' | 'suspension' | 'tires' | 'chassis';

export interface VehicleDamageSnapshot {
  model: DamageModelId;
  engine: number;          // 0..100
  suspension: number;      // 0..100
  tires: number;           // 0..100
  chassis: number;         // 0..100
  overall: number;         // weighted 0..100
  lastHitSubsystem: DamageSubsystemId | null;
  lastHitTimer: number;    // seconds remaining for impact pulse highlight
  pitStopFlashTimer: number; // seconds remaining for pit-stop repair glow
  totalRepairs: number;
  smokeIntensity: number;  // 0..1 hood/engine smoke intensity
  sputtering: boolean;
  limpActive: boolean;
}

export interface DamagePhysicsModifiers {
  torqueMult: number;
  maxSpeedMult: number;
  fuelBurnMult: number;
  springMult: number;
  damperMult: number;
  rideHeightMult: number;
  gripMult: number;
  chassisBleedMult: number;
  sputterDrop: number;     // 0..0.38 momentary torque cut when critically damaged
}

export interface AutoplayDamageContext {
  simulationActive: boolean;
  engine: number;
  suspension: number;
  tires: number;
  chassis: number;
  overall: number;
}

