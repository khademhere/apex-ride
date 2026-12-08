import {
  AchievementDef,
  AchievementProgressItem,
  AiPersonalityId,
  AudioMixerConfig,
  BIOMES,
  BiomeId,
  CameraMode,
  DamageModelId,
  DamageSubsystemId,
  GameModeId,
  GarageSaveData,
  GraphicsPreset,
  HazardConfig,
  HazardIntensity,
  HeadlightTintId,
  MedalTier,
  PackPacingMode,
  PackRaceConfig,
  PaintFinishId,
  ResolutionScale,
  RimFinishId,
  RivalCollisionMode,
  RivalCount,
  TelemetrySnapshot,
  TimeOfDayMode,
  TunePresetId,
  UpgradeMultipliers,
  UpgradeStatKey,
  VEHICLES,
  VehicleDamageSnapshot,
  VehicleId,
  VehicleLivery,
  VehicleProTune,
  WeatherModeId,
} from './types';
import {
  DEFAULT_UPGRADE_MULTIPLIERS,
  MAX_UPGRADE_LEVEL,
  UPGRADE_DEFINITIONS,
  computeUpgradeMultipliers,
  computeVehicleStatBars,
  getUpgradeCost,
} from './garage';
import {
  BODY_PAINT_SWATCHES,
  HEADLIGHT_TINT_SPECS,
  PAINT_FINISH_SPECS,
  RIM_FINISH_SPECS,
  UNDERGLOW_SWATCHES,
} from './liveries';
import {
  DEFAULT_PRO_TUNE,
  TUNE_PRESETS,
  TUNE_SLIDER_META,
  TuneSliderKey,
  computeDynoMetrics,
  decodeTuneCode,
  drawDynoWorkshopCanvas,
  encodeTuneCode,
  getPresetTune,
  resolveProTuneMultipliers,
  sanitizeProTune,
} from './tuningDyno';

export interface HudCallbacks {
  onStart: (withAutoplay: boolean) => void;
  onRestart: () => void;
  onResume: () => void;
  onReturnTitle: () => void;
  onTogglePause: () => void;
  onToggleAutoplay: () => void;
  onSelectAiPersonality: (id: AiPersonalityId) => void;
  onToggleAutoRestart: () => void;
  onToggleSlowMo: () => void;
  onCycleCamera: () => void;
  onToggleWeather: () => void;
  onTogglePhotoMode: () => void;
  onToggleGarage: (force?: boolean) => void;
  onToggleGhost: () => void;
  onToggleTelemetry: () => void;
  onEnterReplay: (fromGameOver: boolean) => void;
  onToggleMute: () => void;
  onSelectVehicle: (id: VehicleId) => void;
  onSelectBiome: (id: BiomeId) => void;
  onSelectPreset: (preset: GraphicsPreset) => void;
  onSelectScale: (scale: ResolutionScale) => void;
  onSelectTimeOfDay: (mode: TimeOfDayMode) => void;
  onPurchaseUpgrade: (vehicleId: VehicleId, stat: UpgradeStatKey) => void;
  onUpdateLivery: (vehicleId: VehicleId, patch: Partial<VehicleLivery>) => void;
  onResetLivery: (vehicleId: VehicleId) => void;
  onGarageTabChange?: (tab: 'upgrades' | 'dyno' | 'customize' | 'achievements') => void;
  onWashVehicle: () => void;
  onSelectMode: (mode: GameModeId) => void;
  onApplySeed: (seed: string) => void;
  onRandomSeed: () => void;
  onCopySeed: () => void;
  onToggleCas: () => void;
  onToggleSkipIntro: () => void;
  onToggleShowGpuMemory: () => void;
  onStartBenchmark: () => void;
  onUpdatePackConfig: (patch: Partial<PackRaceConfig>) => void;
  onUpdateHazardConfig: (patch: Partial<HazardConfig>) => void;
  onUpdateAudioMixer: (patch: Partial<AudioMixerConfig>) => void;
  onResetSave: () => void;
  onOpenTrackEditor?: () => void;
  onExitCustomTrack?: () => void;
  onUpdateProTune?: (vehicleId: VehicleId, tune: VehicleProTune) => void;
  onResetProTune?: (vehicleId: VehicleId) => void;
  onTriggerDropTest?: () => void;
  onSelectDamageModel?: (model: DamageModelId) => void;
  onFieldRepair?: () => void;
  onPedalChange: (pedal: 'gas' | 'brake' | 'nitro', pressed: boolean) => void;
}

export class GameHud {
  private readonly root: HTMLElement;
  private readonly cb: HudCallbacks;

  private titleOverlay!: HTMLElement;
  private playOverlay!: HTMLElement;
  private pauseModal!: HTMLElement;
  private gameOverModal!: HTMLElement;
  private settingsDrawer!: HTMLElement;
  private garageModal!: HTMLElement;
  private drawerOpen = false;
  private resetConfirmArmed = false;

  // Dynamic HUD element refs (mutated directly for zero-overhead 60-120Hz updates)
  private distEl!: HTMLElement;
  private bestEl!: HTMLElement;
  private coinsEl!: HTMLElement;
  private ghostDeltaEl!: HTMLElement;
  private customTrackBannerEl!: HTMLElement;
  private customTrackNameEl!: HTMLElement;
  private comboEl!: HTMLElement;
  private autoplayBtn!: HTMLButtonElement;
  private aiBadgeEl!: HTMLElement;
  private cameraBtn!: HTMLButtonElement;
  private directorTagEl!: HTMLElement;
  private weatherBtn!: HTMLButtonElement;
  private garageBtn!: HTMLButtonElement;
  private telemetryBtn!: HTMLButtonElement;
  private replayBtn!: HTMLButtonElement;
  private photoBtn!: HTMLButtonElement;
  private muteBtn!: HTMLButtonElement;
  private perfEl!: HTMLElement;
  private speedEl!: HTMLElement;
  private speedArcEl!: SVGPathElement;
  private fuelFillEl!: HTMLElement;
  private fuelTextEl!: HTMLElement;
  private nitroFillEl!: HTMLElement;
  private nitroTextEl!: HTMLElement;
  private brakePedal!: HTMLButtonElement;
  private gasPedal!: HTMLButtonElement;
  private nitroPedal!: HTMLButtonElement;

  private goTitleEl!: HTMLElement;
  private goReasonEl!: HTMLElement;
  private goDistEl!: HTMLElement;
  private goBestEl!: HTMLElement;
  private goCoinsEl!: HTMLElement;
  private goSpeedEl!: HTMLElement;
  private goAirEl!: HTMLElement;
  private goAutoRestartNote!: HTMLElement;
  private goSprintCard!: HTMLElement;
  private goSprintMedalEl!: HTMLElement;
  private goSprintTimeEl!: HTMLElement;
  private goSprintSplitsEl!: HTMLElement;

  // Prompt 8 & 9 HUD refs
  private toastBannerEl!: HTMLElement;
  private toastTitleEl!: HTMLElement;
  private toastSubEl!: HTMLElement;
  private sprintHudEl!: HTMLElement;
  private sprintClockEl!: HTMLElement;
  private sprintSplitDeltaEl!: HTMLElement;
  private sprintProgressFillEl!: HTMLElement;
  private ecoHudEl!: HTMLElement;
  private comboWidgetEl!: HTMLElement;
  private comboRingEl!: SVGCircleElement;
  private comboMultEl!: HTMLElement;
  private comboCoinsEl!: HTMLElement;
  private comboFeedEl!: HTMLElement;

  private autoRestartToggleBtn!: HTMLButtonElement;
  private slowMoToggleBtn!: HTMLButtonElement;
  private ghostToggleBtn!: HTMLButtonElement;
  private casToggleBtn!: HTMLButtonElement;
  private skipIntroToggleBtn!: HTMLButtonElement;
  private gpuMemToggleBtn!: HTMLButtonElement;
  private startBenchmarkBtn!: HTMLButtonElement;
  private todStatusEl!: HTMLElement;
  private seedInput!: HTMLInputElement;
  private audioMasterSlider!: HTMLInputElement;
  private audioSfxSlider!: HTMLInputElement;
  private audioAmbientSlider!: HTMLInputElement;
  private audioMasterVal!: HTMLElement;
  private audioSfxVal!: HTMLElement;
  private audioAmbientVal!: HTMLElement;
  private modeBtns = new Map<GameModeId, HTMLButtonElement>();
  private vehicleBtns = new Map<VehicleId, HTMLButtonElement>();
  private biomeBtns = new Map<BiomeId, HTMLButtonElement>();
  private presetBtns = new Map<GraphicsPreset, HTMLButtonElement>();
  private scaleBtns = new Map<ResolutionScale, HTMLButtonElement>();
  private todBtns = new Map<TimeOfDayMode, HTMLButtonElement>();

  // Prompt 10 & 11 dynamic refs
  private titleBiomeBtns = new Map<BiomeId, HTMLButtonElement>();
  private titleVehicleBtns = new Map<VehicleId, HTMLButtonElement>();
  private titleSkipIntroCheckbox!: HTMLInputElement;
  private aiStyleGroupEl!: HTMLElement;
  private aiStyleBtns = new Map<AiPersonalityId, HTMLButtonElement>();
  private gpuMemEl!: HTMLElement;
  private controlsModal!: HTMLElement;
  private controlsOpen = false;
  private goPackSummaryEl!: HTMLElement;
  private packRivalsBtns = new Map<RivalCount, HTMLButtonElement>();
  private packCollisionBtns = new Map<RivalCollisionMode, HTMLButtonElement>();
  private packPacingBtns = new Map<PackPacingMode, HTMLButtonElement>();
  private packTagsBtn!: HTMLButtonElement;
  private packEcoNoticeEl!: HTMLElement;

  // Prompt 12 dynamic refs
  private windBadgeEl!: HTMLElement;
  private rockslideWarnEl!: HTMLElement;
  private hazardIntensityBtns = new Map<HazardIntensity, HTMLButtonElement>();
  private hazardWeatherBtns = new Map<WeatherModeId, HTMLButtonElement>();
  private hazardSafeToggleBtn!: HTMLButtonElement;
  private lastHazardConfigKey = '';

  // Garage modal dynamic refs
  private garageCoinsEl!: HTMLElement;
  private garageBestSummaryEl!: HTMLElement;
  private garageVehicleBtns = new Map<VehicleId, HTMLButtonElement>();
  private garageStatFills = new Map<string, HTMLElement>();
  private garageStatVals = new Map<string, HTMLElement>();
  private garageUpgradeBtns = new Map<UpgradeStatKey, HTMLButtonElement>();
  private garageUpgradeLevels = new Map<UpgradeStatKey, HTMLElement>();
  private garageWashBtn!: HTMLButtonElement;
  private garageResetBtn!: HTMLButtonElement;
  private garageResetCancelBtn!: HTMLButtonElement;
  private garageTabUpgradesBtn!: HTMLButtonElement;
  private garageTabDynoBtn!: HTMLButtonElement;
  private garageTabCustomizeBtn!: HTMLButtonElement;
  private garageTabAchievementsBtn!: HTMLButtonElement;
  private garageUpgradesPanel!: HTMLElement;
  private garageDynoPanel!: HTMLElement;
  private garageCustomizePanel!: HTMLElement;
  private garageAchievementsPanel!: HTMLElement;

  // Prompt 14 Dyno Tuning & Mechanical Damage refs
  private damageModelDrawerBtns = new Map<DamageModelId, HTMLButtonElement>();
  private damageModelDynoBtns = new Map<DamageModelId, HTMLButtonElement>();
  private damageHudCardEl!: HTMLElement;
  private damageHudOverallEl!: HTMLElement;
  private damageHudStatusEl!: HTMLElement;
  private damageHudBars = new Map<DamageSubsystemId, HTMLElement>();
  private damageHudVals = new Map<DamageSubsystemId, HTMLElement>();
  private damageHudRows = new Map<DamageSubsystemId, HTMLElement>();
  private damageHudRepairBtn!: HTMLButtonElement;
  private dynoCanvas!: HTMLCanvasElement;
  private dynoPresetBtns = new Map<Exclude<TunePresetId, 'custom'>, HTMLButtonElement>();
  private dynoCustomBadgeEl!: HTMLElement;
  private dynoSliders = new Map<TuneSliderKey, HTMLInputElement>();
  private dynoSliderVals = new Map<TuneSliderKey, HTMLElement>();
  private dynoKpiTorqueEl!: HTMLElement;
  private dynoKpiPowerEl!: HTMLElement;
  private dynoKpiSpeedEl!: HTMLElement;
  private dynoKpiClearEl!: HTMLElement;
  private dynoCodeInput!: HTMLInputElement;
  private dynoCodeStatusEl!: HTMLElement;
  private dynoRepairBtn!: HTMLButtonElement;
  private lastDamageModel: DamageModelId | null = null;
  private activeGarageTab: 'upgrades' | 'dyno' | 'customize' | 'achievements' = 'upgrades';
  private activeDynoTune: VehicleProTune = { ...DEFAULT_PRO_TUNE };
  private activeDynoUpgrades: UpgradeMultipliers = { ...DEFAULT_UPGRADE_MULTIPLIERS };
  private activeDynoVehicle: VehicleId = 'baja-truck';
  private lastDynoKey = '';
  private achievementsSummaryEl!: HTMLElement;
  private achievementsListEl!: HTMLElement;
  private achievementFilterBtns = new Map<'all' | 'unlocked' | 'locked', HTMLButtonElement>();
  private achievementFilter: 'all' | 'unlocked' | 'locked' = 'all';
  private paintSwatchBtns = new Map<string, HTMLButtonElement>();
  private paintFinishBtns = new Map<PaintFinishId, HTMLButtonElement>();
  private rimFinishBtns = new Map<RimFinishId, HTMLButtonElement>();
  private headlightTintBtns = new Map<HeadlightTintId, HTMLButtonElement>();
  private underglowToggleBtn!: HTMLButtonElement;
  private underglowSwatchBtns = new Map<string, HTMLButtonElement>();
  private resetLiveryBtn!: HTMLButtonElement;

  private lastPhase = '';
  private lastPhotoMode = false;
  private lastGarageOpen = false;
  private lastVehicle: VehicleId | '' = '';
  private lastBiome: BiomeId | '' = '';
  private lastMode: GameModeId | '' = '';
  private lastPreset: GraphicsPreset | '' = '';
  private lastScale: ResolutionScale | 0 = 0;
  private lastTodMode: TimeOfDayMode | '' = '';
  private lastAiPersonality: AiPersonalityId | '' = '';
  private lastPackConfigKey = '';
  private lastSeed = '';
  private lastSaveData: GarageSaveData | null = null;
  private lastLiveryData: VehicleLivery | null = null;
  private lastAchievements: Array<{ def: AchievementDef; item: AchievementProgressItem }> = [];

  constructor(container: HTMLElement, callbacks: HudCallbacks) {
    this.root = container;
    this.cb = callbacks;
    this.buildDom();
  }

  private buildDom(): void {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-10 pointer-events-none select-none';
    overlay.innerHTML = `
      <!-- TITLE SCREEN (Live Attract Showcase: Top 65% unobstructed) -->
      <section data-hud="title" class="fixed inset-0 flex flex-col justify-end p-3 sm:p-8 overflow-y-auto pointer-events-none">
        <div class="w-full max-w-6xl mx-auto flex flex-col gap-2.5 sm:gap-3">
          <div class="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <!-- Bottom-Left Brand Crest & Primary CTA -->
            <div class="hud-glass-strong rounded-2xl p-4 sm:p-5 pointer-events-auto max-w-md shadow-2xl">
              <svg viewBox="0 0 460 112" class="w-[240px] sm:w-[310px] h-auto drop-shadow-[0_6px_18px_rgba(0,0,0,0.75)]" aria-label="APEX RIDGE">
                <defs>
                  <linearGradient id="crestGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stop-color="#fbbf24"/>
                    <stop offset="100%" stop-color="#ea580c"/>
                  </linearGradient>
                </defs>
                <path d="M8 78 L38 22 L62 56 L82 14 L112 78 Z" fill="url(#crestGrad)" stroke="#0f172a" stroke-width="3" stroke-linejoin="round"/>
                <path d="M26 78 L54 44 L76 66 L94 40 L108 78 Z" fill="rgba(15,23,42,0.45)"/>
                <text x="128" y="54" fill="#f8fafc" font-family="Inter,system-ui,sans-serif" font-weight="900" font-size="46" letter-spacing="3">APEX</text>
                <text x="128" y="92" fill="#f59e0b" font-family="Inter,system-ui,sans-serif" font-weight="800" font-size="34" letter-spacing="8">RIDGE</text>
                <rect x="128" y="61" width="236" height="3" rx="1.5" fill="rgba(255,255,255,0.28)"/>
              </svg>

              <div class="mt-3.5 flex flex-wrap items-center gap-2.5">
                <button data-start="true" type="button" class="cursor-pointer px-6 py-3 rounded-lg bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 font-extrabold tracking-wider text-xs sm:text-sm uppercase shadow-[0_10px_28px_rgba(245,158,11,0.38)] transition">
                  Drive Now
                </button>
                <button data-action="start-autoplay" type="button" class="cursor-pointer hud-glass px-4 py-3 rounded-lg hover:bg-slate-800/90 active:scale-[0.98] text-slate-100 font-bold tracking-wider text-xs uppercase transition">
                  Watch Autoplay
                </button>
                <button data-action="open-track-studio-title" type="button" class="cursor-pointer hud-glass px-3.5 py-3 rounded-lg hover:bg-slate-800/90 active:scale-[0.98] text-pink-200 border-pink-300/35 font-bold tracking-wider text-xs uppercase transition" title="Open 2D Spline Track Studio [B]">
                  Track Studio
                </button>
                <button data-action="title-controls" type="button" aria-label="Controls Guide" class="cursor-pointer hud-glass px-3 py-3 rounded-lg hover:bg-slate-800/90 text-slate-200 font-bold text-xs uppercase transition" title="Controls Cheat Sheet [?]">
                  ?
                </button>
              </div>

              <label class="mt-3 inline-flex items-center gap-2 cursor-pointer text-[11px] font-semibold text-slate-300 hover:text-white">
                <input data-pref="skip-intro" type="checkbox" class="accent-amber-400 w-3.5 h-3.5 cursor-pointer" />
                <span>Skip intro on next launch</span>
              </label>
            </div>

            <!-- Bottom-Right Live Biome & Rig Selectors -->
            <div class="hud-glass-strong rounded-2xl p-3.5 sm:p-4 pointer-events-auto flex flex-col gap-2.5 max-w-xl shadow-2xl">
              <div>
                <div class="text-[10px] font-extrabold tracking-[0.16em] uppercase text-amber-400 mb-1.5">Select Ridge Biome</div>
                <div data-title-group="biomes" class="flex flex-wrap gap-1.5"></div>
              </div>
              <div>
                <div class="text-[10px] font-extrabold tracking-[0.16em] uppercase text-cyan-300 mb-1.5">Select Off-Road Rig</div>
                <div data-title-group="vehicles" class="flex flex-wrap gap-1.5"></div>
              </div>
            </div>
          </div>

          <div class="flex justify-center">
            <p class="text-[10px] sm:text-xs font-medium tracking-wider uppercase text-slate-200/90 text-stroke text-center">
              D / W / &rarr; Gas &nbsp;&middot;&nbsp; A / S / &larr; Brake &nbsp;&middot;&nbsp; Q Lean Up &nbsp;&middot;&nbsp; Shift / Space Nitro &nbsp;&middot;&nbsp; E / Tab Autoplay &nbsp;&middot;&nbsp; B Track Studio &nbsp;&middot;&nbsp; ? Controls
            </p>
          </div>
        </div>
      </section>

      <!-- PLAYING HUD -->
      <section data-hud="playing" class="fixed inset-0 hidden flex-col justify-between p-2.5 sm:p-5 pointer-events-none">
        <!-- TOP ROW -->
        <div class="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1.5 sm:gap-3 w-full">
          <!-- TOP LEFT TELEMETRY -->
          <div class="flex flex-col gap-1.5 sm:gap-2 pointer-events-auto self-start">
            <div class="hud-glass rounded-xl px-2.5 sm:px-4 py-1.5 sm:py-2.5 flex items-center gap-3 sm:gap-5">
              <div>
                <div class="text-[9px] sm:text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Distance</div>
                <div data-el="dist" class="text-lg sm:text-3xl font-black tracking-tight tabular-nums text-white leading-none mt-0.5">0<span class="text-xs sm:text-sm font-bold text-amber-400 ml-0.5">m</span></div>
              </div>
              <div class="h-6 sm:h-8 w-px bg-white/12"></div>
              <div>
                <div class="text-[9px] sm:text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Best</div>
                <div data-el="best" class="text-xs sm:text-lg font-bold tabular-nums text-slate-200 leading-none mt-1">0m</div>
              </div>
              <div class="h-6 sm:h-8 w-px bg-white/12"></div>
              <div class="flex items-center gap-1.5 sm:gap-2">
                <svg viewBox="0 0 24 24" class="w-4 h-4 sm:w-5 sm:h-5 shrink-0" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" fill="#f59e0b" stroke="#0f172a" stroke-width="2"/>
                  <circle cx="12" cy="12" r="6.5" fill="#fde047"/>
                  <rect x="10.8" y="8" width="2.4" height="8" rx="1" fill="#b45309"/>
                </svg>
                <div data-el="coins" class="text-xs sm:text-lg font-extrabold tabular-nums text-amber-300 leading-none">0</div>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <div data-el="custom-track-banner" class="hidden self-start hud-glass rounded-lg px-2.5 py-1 items-center gap-2 text-[10px] sm:text-[11px] font-bold tracking-wider uppercase border-pink-300/45 text-pink-100 whitespace-nowrap">
                <span class="w-2 h-2 rounded-xs rotate-45 bg-pink-200 shrink-0"></span>
                <span data-el="custom-track-name" class="truncate max-w-[220px]">Custom Track</span>
                <button data-action="edit-custom-track" type="button" class="cursor-pointer whitespace-nowrap shrink-0 px-1.5 py-0.5 rounded bg-pink-300/20 hover:bg-pink-300/35 text-pink-100 text-[9px] font-black uppercase">Edit [B]</button>
                <button data-action="exit-custom-track" type="button" class="cursor-pointer whitespace-nowrap shrink-0 px-1.5 py-0.5 rounded bg-white/10 hover:bg-rose-500/35 text-slate-200 text-[9px] font-black uppercase">Exit</button>
              </div>
              <div data-el="ghost-delta" class="hidden self-start hud-glass rounded-lg px-2.5 py-1 text-[11px] font-extrabold tracking-wider uppercase tabular-nums"></div>
              <div data-el="eco-hud" class="hidden self-start hud-glass rounded-lg px-2.5 py-1 text-[11px] font-extrabold tracking-wider uppercase text-emerald-300 border-emerald-400/40 tabular-nums"></div>
              <div data-el="wind-badge" class="hidden self-start hud-glass rounded-lg px-2.5 py-1 text-[10px] sm:text-[11px] font-extrabold tracking-wider uppercase text-cyan-200 border-cyan-400/40 tabular-nums"></div>
              <div data-el="rockslide-warning" class="hidden self-start hud-glass rounded-lg px-2.5 py-1 text-[10px] sm:text-[11px] font-black tracking-widest uppercase text-amber-200 bg-amber-500/20 border-amber-400/65 animate-pulse">ROCKSLIDE AHEAD</div>
              <div data-el="combo" class="hidden self-start hud-glass rounded-lg px-3 py-1.5 text-xs font-extrabold tracking-widest uppercase text-amber-300 border-amber-400/40"></div>
            </div>

            <!-- TIME ATTACK SPRINT STOPWATCH & PROGRESS -->
            <div data-el="sprint-hud" class="hidden hud-glass rounded-xl px-3.5 py-2 flex-col gap-1.5 w-64">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] font-extrabold tracking-[0.16em] uppercase text-amber-400">1,000m Sprint</span>
                <span data-el="sprint-clock" class="text-sm font-black tabular-nums text-white">00:00.00</span>
              </div>
              <div class="h-1.5 w-full rounded-full bg-slate-900 overflow-hidden border border-white/10">
                <div data-el="sprint-progress" class="h-full bg-amber-400 transition-all" style="width: 0%"></div>
              </div>
              <div data-el="sprint-split-delta" class="text-[10px] font-bold tracking-wider uppercase text-slate-300 tabular-nums">Next split: 250m</div>
            </div>

            <!-- STUNT COMBO RING & FEED -->
            <div data-el="combo-widget" class="hidden hud-glass rounded-xl px-3 py-2 items-center gap-3 self-start border-amber-400/35">
              <div class="relative w-11 h-11 shrink-0 flex items-center justify-center">
                <svg viewBox="0 0 44 44" class="w-11 h-11 -rotate-90">
                  <circle cx="22" cy="22" r="18" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="3.5"/>
                  <circle data-el="combo-ring" cx="22" cy="22" r="18" fill="none" stroke="#f59e0b" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="0"/>
                </svg>
                <span data-el="combo-mult" class="absolute text-xs font-black text-amber-300">×1</span>
              </div>
              <div class="flex flex-col min-w-[120px]">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[10px] font-extrabold tracking-widest uppercase text-amber-400">Stunt Chain</span>
                  <span data-el="combo-coins" class="text-[11px] font-black text-emerald-300 tabular-nums">+0</span>
                </div>
                <div data-el="combo-feed" class="text-[11px] font-extrabold text-white tracking-wide uppercase truncate">BIG AIR</div>
              </div>
            </div>
          </div>

          <!-- TOP-CENTER SEQUENTIAL ACHIEVEMENT / MODE TOAST -->
          <div data-el="toast-banner" class="hidden fixed top-48 sm:top-[118px] left-1/2 -translate-x-1/2 z-30 max-w-[90vw] sm:max-w-md hud-glass-strong rounded-xl px-4 py-2.5 items-center gap-3 border-amber-400/50 shadow-[0_12px_32px_rgba(0,0,0,0.55)] pointer-events-none">
            <span class="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0"></span>
            <div>
              <div data-el="toast-title" class="text-xs font-black tracking-wider uppercase text-amber-300">Achievement Unlocked</div>
              <div data-el="toast-sub" class="text-[11px] text-slate-200 font-medium">First Milestone</div>
            </div>
          </div>

          <!-- TOP RIGHT CONTROLS -->
          <div class="flex flex-col items-start sm:items-end gap-1.5 sm:gap-2 pointer-events-auto w-full sm:w-auto">
            <div class="flex flex-wrap items-center justify-start sm:justify-end gap-1 sm:gap-2 w-full sm:w-auto">
              <button data-action="autoplay" type="button" aria-label="Toggle Autoplay" class="cursor-pointer hud-glass rounded-full px-2.5 sm:px-3.5 py-1 sm:py-2 flex items-center gap-1.5 sm:gap-2 text-[10px] sm:text-xs font-extrabold tracking-wider uppercase transition">
                <span class="text-cyan-300">AI</span>
                <span>Autoplay</span>
                <span data-el="ai-badge" class="px-1.5 sm:px-2 py-0.5 rounded bg-slate-800 text-[9px] sm:text-[10px] font-bold tracking-widest text-slate-300">MANUAL</span>
              </button>

              <div data-group="ai-style" class="hidden hud-glass rounded-full p-0.5 items-center gap-0.5" role="group" aria-label="Autoplay AI Style">
                <button data-ai-style="safe-explorer" type="button" class="cursor-pointer px-1.5 sm:px-2 py-0.5 sm:py-1 rounded-full text-[9px] sm:text-[10px] font-extrabold uppercase tracking-wider text-slate-300 hover:text-white transition">Safe</button>
                <button data-ai-style="stunt-showman" type="button" class="cursor-pointer px-1.5 sm:px-2 py-0.5 sm:py-1 rounded-full text-[9px] sm:text-[10px] font-extrabold uppercase tracking-wider text-slate-300 hover:text-white transition">Stunt</button>
                <button data-ai-style="speedrunner" type="button" class="cursor-pointer px-1.5 sm:px-2 py-0.5 sm:py-1 rounded-full text-[9px] sm:text-[10px] font-extrabold uppercase tracking-wider text-slate-300 hover:text-white transition">Speed</button>
              </div>

              <button data-action="camera" type="button" aria-label="Cycle Camera Mode" class="cursor-pointer hud-glass rounded-lg px-2 sm:px-3 py-1 sm:py-2 text-[10px] sm:text-xs font-bold tracking-wider uppercase text-slate-200 hover:text-white hover:border-white/30 transition whitespace-nowrap">
                2.5D Action
              </button>

              <button data-action="weather" type="button" aria-label="Toggle Dynamic Weather" class="cursor-pointer hud-glass rounded-lg px-2 sm:px-3 py-1 sm:py-2 text-[10px] sm:text-xs font-bold tracking-wider uppercase text-cyan-200 hover:text-white hover:border-white/30 transition whitespace-nowrap" title="Toggle Weather">
                Weather: Dynamic
              </button>

              <button data-action="garage" type="button" aria-label="Open Garage Upgrades" class="cursor-pointer hud-glass rounded-lg px-2 sm:px-3 py-1 sm:py-2 text-[10px] sm:text-xs font-extrabold tracking-wider uppercase text-amber-300 hover:text-amber-200 hover:border-amber-400/50 transition whitespace-nowrap" title="Garage & Upgrades [G]">
                Garage [G]
              </button>

              <button data-action="telemetry" type="button" aria-label="Toggle Pro Telemetry" class="cursor-pointer hud-glass rounded-lg p-1.5 sm:p-2 text-slate-200 hover:text-cyan-300 hover:border-cyan-400/40 transition" title="Pro Telemetry HUD [T]">
                <svg viewBox="0 0 24 24" class="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-none stroke-current" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 14l4-4"/>
                  <path d="M3.34 19a10 10 0 1 1 17.32 0"/>
                </svg>
              </button>

              <button data-action="replay" type="button" aria-label="Watch Instant Replay" class="cursor-pointer hud-glass rounded-lg p-1.5 sm:p-2 text-slate-200 hover:text-cyan-300 hover:border-cyan-400/40 transition" title="Instant 10s Replay [V]">
                <svg viewBox="0 0 24 24" class="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-none stroke-current" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 12a9 9 0 1 0 3-6.7L3 8"/>
                  <path d="M3 3v5h5"/>
                  <polygon points="10 9 15 12 10 15 10 9" fill="currentColor" stroke="none"/>
                </svg>
              </button>

              <button data-action="photo" type="button" aria-label="Toggle Photo Mode" class="cursor-pointer hud-glass rounded-lg p-1.5 sm:p-2 text-slate-200 hover:text-amber-300 hover:border-amber-400/40 transition" title="360° Photo Mode [P]">
                <svg viewBox="0 0 24 24" class="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-none stroke-current" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                  <circle cx="12" cy="13" r="4"/>
                </svg>
              </button>

              <button data-action="settings" type="button" aria-label="Open Graphics and World Settings" class="cursor-pointer hud-glass rounded-lg px-2 sm:px-3 py-1.5 sm:py-2 text-[10px] sm:text-xs font-bold tracking-wider uppercase text-slate-200 hover:text-white hover:border-white/30 transition flex items-center gap-1.5">
                <svg viewBox="0 0 24 24" class="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-none stroke-current" stroke-width="2">
                  <circle cx="12" cy="12" r="3"/>
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>
                </svg>
                <span class="hidden sm:inline">Setup</span>
              </button>

              <button data-action="controls" type="button" aria-label="Open Controls Cheat Sheet" class="cursor-pointer hud-glass rounded-lg px-2 sm:px-2.5 py-1 sm:py-2 text-[10px] sm:text-xs font-black text-slate-200 hover:text-amber-300 transition" title="Controls Cheat Sheet [?]">
                ?
              </button>

              <button data-action="mute" type="button" aria-label="Toggle Sound" class="cursor-pointer hud-glass rounded-lg p-1.5 sm:p-2 text-slate-200 hover:text-white transition" title="Mute [M]">
                <svg viewBox="0 0 24 24" class="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-none stroke-current" stroke-width="2">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
                  <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
                </svg>
              </button>

              <button data-action="pause" type="button" aria-label="Pause Game" class="cursor-pointer hud-glass rounded-lg p-1.5 sm:p-2 text-slate-200 hover:text-white transition" title="Pause [Esc]">
                <svg viewBox="0 0 24 24" class="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-current">
                  <rect x="6" y="4" width="4" height="16" rx="1"/>
                  <rect x="14" y="4" width="4" height="16" rx="1"/>
                </svg>
              </button>
            </div>

            <div class="hidden sm:flex flex-col items-end gap-0.5 px-1">
              <div class="flex items-center gap-2.5">
                <div data-el="director-tag" class="hidden text-[10px] font-extrabold tracking-widest uppercase text-cyan-300 text-stroke"></div>
                <div data-el="perf" class="text-[10px] font-semibold tracking-wider uppercase text-slate-300/80 text-stroke tabular-nums">
                  1440×900 &bull; 60 FPS
                </div>
              </div>
              <div data-el="gpu-mem" class="hidden text-[9px] font-bold tracking-wider uppercase text-cyan-300/90 text-stroke tabular-nums">
                GEO 0 &middot; TEX 0 &middot; CALLS 0 &middot; TRIS 0
              </div>
            </div>

            <!-- COLLAPSIBLE BIOME / TIME-OF-DAY / GRAPHICS DRAWER -->
            <div data-el="drawer" class="hidden hud-glass-strong rounded-2xl p-4 w-[min(340px,calc(100vw-1.25rem))] sm:w-[350px] max-h-[70vh] overflow-y-auto flex-col gap-3.5 text-left">
              <div class="flex items-center justify-between border-b border-white/10 pb-2">
                <span class="text-xs font-extrabold tracking-[0.16em] uppercase text-amber-400">World &amp; Render Pipeline</span>
                <button data-action="close-drawer" type="button" aria-label="Close Settings" class="cursor-pointer text-xs font-bold text-slate-400 hover:text-white px-2 py-0.5 rounded bg-white/5">Close</button>
              </div>

              <div>
                <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase mb-1.5">Vehicle</div>
                <div data-group="vehicles" class="grid grid-cols-1 gap-1.5"></div>
              </div>

              <div>
                <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase mb-1.5">Biome</div>
                <div data-group="biomes" class="grid grid-cols-1 gap-1.5"></div>
              </div>

              <div>
                <div class="flex items-center justify-between mb-1.5">
                  <span class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Time of Day</span>
                  <span data-el="tod-status" class="text-[10px] font-bold tracking-wider uppercase text-amber-300">Golden Hour</span>
                </div>
                <div data-group="tod" class="grid grid-cols-3 gap-1"></div>
              </div>

              <div class="grid grid-cols-2 gap-2.5">
                <div>
                  <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase mb-1.5">Graphics</div>
                  <div data-group="presets" class="flex flex-col gap-1"></div>
                </div>
                <div>
                  <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase mb-1.5">Res Scale</div>
                  <div data-group="scales" class="flex flex-col gap-1"></div>
                </div>
              </div>

              <div class="pt-2 border-t border-white/10 flex flex-col gap-2">
                <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Game Mode</div>
                <div data-group="modes" class="grid grid-cols-3 gap-1"></div>
                <button data-action="open-track-studio-drawer" type="button" class="cursor-pointer w-full mt-1 px-3 py-2 rounded-lg border border-pink-300/45 bg-pink-500/18 hover:bg-pink-500/28 text-pink-100 text-[11px] font-extrabold tracking-wider uppercase flex items-center justify-between transition">
                  <span>Open Track Studio</span>
                  <span class="text-[10px] font-black opacity-80">[B]</span>
                </button>
              </div>

              <div class="pt-2 border-t border-white/10 flex flex-col gap-1.5">
                <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Deterministic Track Seed</div>
                <div class="flex items-center gap-1.5">
                  <input data-seed="input" type="text" maxlength="10" value="APEX-2026" aria-label="Track Seed Code" class="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-slate-950/90 border border-white/15 text-xs font-extrabold tracking-widest uppercase text-amber-300 focus:outline-none focus:border-amber-400" />
                  <button data-seed="apply" type="button" class="cursor-pointer px-2.5 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-black uppercase">Apply</button>
                  <button data-seed="random" type="button" class="cursor-pointer px-2 py-1.5 rounded-md bg-white/10 hover:bg-white/15 text-slate-200 text-[11px] font-bold uppercase" title="Random Seed">Rnd</button>
                  <button data-seed="copy" type="button" class="cursor-pointer px-2 py-1.5 rounded-md bg-white/10 hover:bg-white/15 text-slate-200 text-[11px] font-bold uppercase" title="Copy Seed">Copy</button>
                </div>
              </div>

              <div class="pt-2 border-t border-white/10 flex flex-col gap-2">
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-200">Post-FX Sharpness (CAS)</span>
                  <button data-action="cas-toggle" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-cyan-500 text-slate-950 border border-white/15">
                    ON
                  </button>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-200">Ghost Car</span>
                  <button data-action="ghost-toggle" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-cyan-500 text-slate-950 border border-white/15">
                    ON
                  </button>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-200">Big-Air Slow-Mo</span>
                  <button data-action="slowmo" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-cyan-500 text-slate-950 border border-white/15">
                    ON
                  </button>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-200">Auto-Restart Showcase</span>
                  <button data-action="auto-restart" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-slate-800 text-slate-300 border border-white/15">
                    OFF
                  </button>
                </div>
              </div>

              <div class="pt-2 border-t border-white/10 flex flex-col gap-2">
                <div class="flex items-center justify-between">
                  <span class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Pack Race (4 Cars)</span>
                  <span data-pack="eco-notice" class="hidden text-[9px] font-bold uppercase tracking-wider text-amber-300">Auto-Disabled</span>
                </div>
                <div>
                  <div class="text-[10px] font-semibold text-slate-300 mb-1">Rivals</div>
                  <div data-group="pack-rivals" class="grid grid-cols-4 gap-1">
                    <button data-pack-rivals="0" type="button" class="cursor-pointer py-1 rounded border border-white/10 bg-white/5 text-[11px] font-bold text-slate-200">0</button>
                    <button data-pack-rivals="1" type="button" class="cursor-pointer py-1 rounded border border-white/10 bg-white/5 text-[11px] font-bold text-slate-200">1</button>
                    <button data-pack-rivals="2" type="button" class="cursor-pointer py-1 rounded border border-white/10 bg-white/5 text-[11px] font-bold text-slate-200">2</button>
                    <button data-pack-rivals="3" type="button" class="cursor-pointer py-1 rounded border border-white/10 bg-white/5 text-[11px] font-bold text-slate-200">3</button>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-1.5">
                  <div>
                    <div class="text-[10px] font-semibold text-slate-300 mb-1">Collision</div>
                    <div class="grid grid-cols-2 gap-1">
                      <button data-pack-collision="parallel-lanes" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Lanes</button>
                      <button data-pack-collision="same-lane-contact" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Contact</button>
                    </div>
                  </div>
                  <div>
                    <div class="text-[10px] font-semibold text-slate-300 mb-1">Pacing</div>
                    <div class="grid grid-cols-2 gap-1">
                      <button data-pack-pacing="pure-sim" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Pure</button>
                      <button data-pack-pacing="close-pack" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Pack</button>
                    </div>
                  </div>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-200">Floating Rival Tags</span>
                  <button data-pack-tags="toggle" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-cyan-500 text-slate-950 border border-white/15">ON</button>
                </div>
              </div>

              <div class="pt-2 border-t border-white/10 flex flex-col gap-2">
                <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Dynamic Hazards &amp; Storms</div>
                <div>
                  <div class="text-[10px] font-semibold text-slate-300 mb-1">Hazards</div>
                  <div class="grid grid-cols-3 gap-1">
                    <button data-hazard-intensity="off" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Off</button>
                    <button data-hazard-intensity="standard" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Standard</button>
                    <button data-hazard-intensity="extreme" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Extreme</button>
                  </div>
                </div>
                <div>
                  <div class="text-[10px] font-semibold text-slate-300 mb-1">Weather</div>
                  <div class="grid grid-cols-3 gap-1">
                    <button data-hazard-weather="clear" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Clear</button>
                    <button data-hazard-weather="dynamic-fronts" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Fronts</button>
                    <button data-hazard-weather="storm-lock" type="button" class="cursor-pointer px-1.5 py-1 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Storm</button>
                  </div>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-200">Photosensitivity Safe</span>
                  <button data-action="hazard-safe-toggle" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-slate-800 text-slate-300 border border-white/15">
                    OFF
                  </button>
                </div>
              </div>

              <div class="pt-2 border-t border-white/10 flex flex-col gap-2">
                <div class="flex items-center justify-between">
                  <span class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Mechanical Damage</span>
                  <button data-action="open-dyno-drawer" type="button" class="cursor-pointer text-[10px] font-extrabold uppercase tracking-wider text-cyan-300 hover:text-cyan-200">Dyno [U] &rarr;</button>
                </div>
                <div class="grid grid-cols-2 gap-1">
                  <button data-damage-model="arcade" type="button" class="cursor-pointer px-2 py-1.5 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Arcade (Off)</button>
                  <button data-damage-model="simulation" type="button" class="cursor-pointer px-2 py-1.5 rounded border border-white/10 bg-white/5 text-[10px] font-bold uppercase text-slate-200">Simulation</button>
                </div>
                <p class="text-[10px] leading-snug text-slate-400">Simulation tracks Engine, Suspension, Tires &amp; Chassis wear with automatic 250m Checkpoint Pit-Stop repairs.</p>
              </div>

              <div class="pt-2 border-t border-white/10 flex flex-col gap-2">
                <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Diagnostics &amp; Showcase</div>
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-200">Skip Intro Screen</span>
                  <button data-action="skip-intro-toggle" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-slate-800 text-slate-300 border border-white/15">
                    OFF
                  </button>
                </div>
                <div class="flex items-center justify-between">
                  <span class="text-xs font-semibold text-slate-200">Show GPU Memory</span>
                  <button data-action="gpu-mem-toggle" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-slate-800 text-slate-300 border border-white/15">
                    OFF
                  </button>
                </div>
                <button data-action="start-benchmark" type="button" class="cursor-pointer w-full py-2 rounded-lg border border-amber-400/45 bg-amber-500/18 hover:bg-amber-500/28 text-amber-200 text-xs font-black tracking-wider uppercase transition">
                  Run 60s Benchmark
                </button>
              </div>

              <div class="pt-2 border-t border-white/10 flex flex-col gap-2">
                <div class="text-[10px] font-bold tracking-[0.16em] text-slate-400 uppercase">Spatial Audio Mixer</div>
                <label class="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-200">
                  <span class="w-20">Master</span>
                  <input data-audio="master" type="range" min="0" max="100" value="78" class="flex-1 accent-amber-400 cursor-pointer" />
                  <span data-audio="master-val" class="w-8 text-right tabular-nums text-amber-300 font-bold">78%</span>
                </label>
                <label class="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-200">
                  <span class="w-20">Engine/SFX</span>
                  <input data-audio="sfx" type="range" min="0" max="100" value="85" class="flex-1 accent-amber-400 cursor-pointer" />
                  <span data-audio="sfx-val" class="w-8 text-right tabular-nums text-amber-300 font-bold">85%</span>
                </label>
                <label class="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-200">
                  <span class="w-20">Ambient</span>
                  <input data-audio="ambient" type="range" min="0" max="100" value="62" class="flex-1 accent-amber-400 cursor-pointer" />
                  <span data-audio="ambient-val" class="w-8 text-right tabular-nums text-amber-300 font-bold">62%</span>
                </label>
              </div>
            </div>
          </div>
        </div>

        <!-- BOTTOM ROW: PEDALS + MINIMALIST GAUGES -->
        <div class="flex items-end justify-between gap-1.5 sm:gap-3 pb-1 w-full">
          <!-- LEFT STACK: OPTIONAL SIMULATION DAMAGE WIDGET (FLOATING ABOVE BRAKE) + BRAKE PEDAL -->
          <div class="relative pointer-events-auto shrink-0 flex flex-col items-start">
            <div data-el="damage-hud-card" class="hidden absolute bottom-[calc(100%+0.5rem)] left-0 z-10 hud-glass rounded-xl px-2.5 py-2 w-40 sm:w-48 border border-white/15 flex-col gap-1.5 transition-colors">
              <div class="flex items-center justify-between gap-1.5">
                <span class="text-[9px] font-black tracking-[0.14em] uppercase text-slate-300">Mech Health</span>
                <div class="flex items-center gap-1.5">
                  <span data-dmg="status" class="hidden text-[8px] font-black tracking-wider uppercase px-1 py-0.5 rounded bg-emerald-500/25 text-emerald-200">PIT OK</span>
                  <span data-dmg="overall" class="text-[11px] font-black tabular-nums text-emerald-300">100%</span>
                </div>
              </div>
              <div class="grid grid-cols-2 gap-x-2.5 gap-y-1">
                ${(['engine', 'suspension', 'tires', 'chassis'] as const)
                  .map((sub) => {
                    const short = sub === 'engine' ? 'ENG' : sub === 'suspension' ? 'SUS' : sub === 'tires' ? 'TIR' : 'CHS';
                    return `<div data-dmg-row="${sub}" class="flex flex-col gap-0.5 rounded px-0.5 transition-colors">
                      <div class="flex items-center justify-between text-[8.5px] font-extrabold uppercase tracking-wider">
                        <span class="text-slate-400">${short}</span>
                        <span data-dmg-val="${sub}" class="tabular-nums text-emerald-300">100</span>
                      </div>
                      <div class="h-1 w-full rounded-full bg-slate-900 overflow-hidden">
                        <div data-dmg-bar="${sub}" class="h-full bg-emerald-400 transition-all" style="width:100%"></div>
                      </div>
                    </div>`;
                  })
                  .join('')}
              </div>
              <button data-action="field-repair" type="button" class="hidden cursor-pointer w-full mt-0.5 py-1 px-2 rounded-md border border-emerald-400/45 bg-emerald-500/18 hover:bg-emerald-500/30 text-emerald-200 text-[9px] font-black tracking-wider uppercase transition">
                Pit Repair [F] &middot; 20c
              </button>
            </div>
            <button data-pedal="brake" type="button" aria-label="Brake Pedal" class="cursor-pointer hud-glass rounded-xl w-16 h-16 sm:w-24 sm:h-24 flex flex-col items-center justify-center gap-0.5 sm:gap-1 border border-white/15 active:scale-95 transition">
              <div class="w-6 sm:w-8 h-1.5 sm:h-2 rounded-full bg-rose-500/80"></div>
              <span class="text-[10px] sm:text-xs font-black tracking-widest uppercase text-slate-100 mt-0.5 sm:mt-1">Brake</span>
              <span class="hidden sm:inline text-[10px] font-bold text-slate-400">A / S / &larr;</span>
            </button>
          </div>

          <!-- SPEED + FUEL + NITRO + NITRO PEDAL + GAS PEDAL -->
          <div class="flex items-end gap-1.5 sm:gap-3 pointer-events-auto">
            <!-- MINIMALIST ARC SPEEDOMETER, FUEL & NITRO GAUGES -->
            <div class="hud-glass rounded-xl px-2 sm:px-3.5 py-1.5 sm:py-2.5 flex items-center gap-2 sm:gap-3.5">
              <div class="relative w-11 h-11 sm:w-16 sm:h-14 flex flex-col items-center justify-end">
                <svg viewBox="0 0 80 54" class="w-11 h-8 sm:w-16 sm:h-11 overflow-visible">
                  <path d="M 8 46 A 32 32 0 1 1 72 46" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="6" stroke-linecap="round"/>
                  <path data-el="speed-arc" d="M 8 46 A 32 32 0 1 1 72 46" fill="none" stroke="#f59e0b" stroke-width="6" stroke-linecap="round" stroke-dasharray="142" stroke-dashoffset="142"/>
                </svg>
                <div class="absolute bottom-0 text-center">
                  <div data-el="speed" class="text-sm sm:text-lg font-black tabular-nums leading-none text-white">0</div>
                  <div class="text-[8px] sm:text-[9px] font-bold tracking-widest text-slate-400">KM/H</div>
                </div>
              </div>

              <div class="w-[66px] sm:w-28 flex flex-col gap-1.5 sm:gap-2">
                <div class="flex flex-col gap-0.5 sm:gap-1">
                  <div class="flex items-center justify-between text-[9px] sm:text-[10px] font-bold tracking-wider uppercase">
                    <span class="text-slate-400">Fuel</span>
                    <span data-el="fuel-text" class="tabular-nums text-emerald-400">100%</span>
                  </div>
                  <div class="h-1.5 sm:h-2 w-full rounded-full bg-slate-900/90 border border-white/10 overflow-hidden">
                    <div data-el="fuel-fill" class="h-full bg-emerald-400 transition-colors" style="width: 100%"></div>
                  </div>
                </div>

                <div class="flex flex-col gap-0.5 sm:gap-1">
                  <div class="flex items-center justify-between text-[9px] sm:text-[10px] font-bold tracking-wider uppercase">
                    <span class="text-cyan-300">Nitro</span>
                    <span data-el="nitro-text" class="tabular-nums text-cyan-300">65%</span>
                  </div>
                  <div class="h-1.5 sm:h-2 w-full rounded-full bg-slate-900/90 border border-cyan-400/20 overflow-hidden">
                    <div data-el="nitro-fill" class="h-full bg-cyan-400 transition-colors" style="width: 65%"></div>
                  </div>
                </div>
              </div>
            </div>

            <button data-pedal="nitro" type="button" aria-label="Nitro Boost Pedal" class="cursor-pointer hud-glass rounded-xl w-14 h-16 sm:w-22 sm:h-24 flex flex-col items-center justify-center gap-0.5 sm:gap-1 border border-cyan-400/25 active:scale-95 transition shrink-0">
              <div class="w-6 sm:w-8 h-1.5 sm:h-2 rounded-full bg-cyan-400/85"></div>
              <span class="text-[10px] sm:text-xs font-black tracking-widest uppercase text-cyan-200 mt-0.5 sm:mt-1">Nitro</span>
              <span class="hidden sm:inline text-[10px] font-bold text-slate-400">Shift</span>
            </button>

            <button data-pedal="gas" type="button" aria-label="Gas Pedal" class="cursor-pointer hud-glass rounded-xl w-16 h-16 sm:w-24 sm:h-24 flex flex-col items-center justify-center gap-0.5 sm:gap-1 border border-white/15 active:scale-95 transition shrink-0">
              <div class="w-6 sm:w-8 h-1.5 sm:h-2 rounded-full bg-emerald-400/85"></div>
              <span class="text-[10px] sm:text-xs font-black tracking-widest uppercase text-slate-100 mt-0.5 sm:mt-1">Gas</span>
              <span class="hidden sm:inline text-[10px] font-bold text-slate-400">D / &rarr;</span>
            </button>
          </div>
        </div>
      </section>

      <!-- GARAGE UPGRADE & LIVERY STUDIO MODAL (SIDE-DOCKED FOR LIVE 3D SHOWCASE) -->
      <section data-el="garage-modal" class="fixed inset-0 z-20 hidden items-center justify-start pointer-events-none p-2.5 sm:p-4">
        <div class="hud-glass-strong rounded-2xl p-3.5 sm:p-4 w-full max-w-[505px] max-h-[94vh] flex flex-col gap-2.5 pointer-events-auto shadow-[0_24px_64px_rgba(0,0,0,0.65)] overflow-hidden">
          <div class="flex items-center justify-between border-b border-white/12 pb-2.5 shrink-0">
            <div>
              <div class="text-[10px] font-extrabold tracking-[0.2em] uppercase text-amber-400">Workshop &amp; Paint Studio</div>
              <h2 class="text-lg sm:text-xl font-black tracking-tight text-white leading-tight">GARAGE SHOWCASE</h2>
            </div>
            <div class="flex items-center gap-2.5">
              <div class="rounded-lg bg-amber-500/15 border border-amber-400/35 px-2.5 py-1.5 flex items-center gap-1.5">
                <svg viewBox="0 0 24 24" class="w-4 h-4 shrink-0" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" fill="#f59e0b" stroke="#0f172a" stroke-width="2"/>
                  <circle cx="12" cy="12" r="6" fill="#fde047"/>
                </svg>
                <span data-garage="coins" class="text-sm font-black tabular-nums text-amber-300">0</span>
              </div>
              <button data-action="close-garage" type="button" aria-label="Close Garage" class="cursor-pointer px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-extrabold uppercase tracking-wider text-white transition">
                Close [G]
              </button>
            </div>
          </div>

          <!-- Garage Mode Tabs: UPGRADES | DYNO | PAINT | BADGES (Pinned above scroll area) -->
          <div role="tablist" aria-label="Garage Sections" class="grid grid-cols-4 gap-1 rounded-xl bg-slate-950/75 p-1 border border-white/10 shrink-0">
            <button data-garage-tab="upgrades" type="button" role="tab" aria-selected="true" class="cursor-pointer py-1.5 rounded-lg text-[10.5px] font-black tracking-wider uppercase transition bg-amber-500 text-slate-950">
              Upgrades
            </button>
            <button data-garage-tab="dyno" type="button" role="tab" aria-selected="false" class="cursor-pointer py-1.5 rounded-lg text-[10.5px] font-black tracking-wider uppercase transition text-slate-300 hover:text-white">
              Dyno [U]
            </button>
            <button data-garage-tab="customize" type="button" role="tab" aria-selected="false" class="cursor-pointer py-1.5 rounded-lg text-[10.5px] font-black tracking-wider uppercase transition text-slate-300 hover:text-white">
              Paint
            </button>
            <button data-garage-tab="achievements" type="button" role="tab" aria-selected="false" class="cursor-pointer py-1.5 rounded-lg text-[10.5px] font-black tracking-wider uppercase transition text-slate-300 hover:text-white">
              Badges
            </button>
          </div>

          <!-- UNIFIED SCROLLABLE BODY (gives full vertical space to Dyno curves, sliders & Paint controls at 720p+) -->
          <div class="flex-1 min-h-0 overflow-y-auto pr-1 flex flex-col gap-2.5 pb-1">
            <!-- Vehicle Switcher -->
            <div class="shrink-0">
              <div class="flex items-center justify-between mb-1 gap-2">
                <span class="text-[9.5px] font-bold tracking-[0.16em] uppercase text-slate-400 shrink-0">Select Rig</span>
                <span data-garage="best-summary" class="text-[9.5px] font-bold tracking-wide uppercase text-slate-300 tabular-nums text-right truncate">Best: Alpine 0m</span>
              </div>
              <div data-garage="vehicles" class="grid grid-cols-1 sm:grid-cols-2 gap-1.5"></div>
            </div>
            <!-- UPGRADES TAB PANEL -->
            <div data-garage-panel="upgrades" class="flex flex-col gap-3">
              <!-- Live Stat Bars -->
              <div class="rounded-xl bg-white/5 border border-white/10 p-3 grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300 mb-1">
                    <span>Power</span>
                    <span data-stat-val="power" class="tabular-nums text-amber-300">50</span>
                  </div>
                  <div class="h-1.5 rounded-full bg-slate-900 overflow-hidden">
                    <div data-stat-fill="power" class="h-full bg-amber-400 transition-all" style="width: 50%"></div>
                  </div>
                </div>
                <div>
                  <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300 mb-1">
                    <span>Susp</span>
                    <span data-stat-val="suspension" class="tabular-nums text-emerald-300">50</span>
                  </div>
                  <div class="h-1.5 rounded-full bg-slate-900 overflow-hidden">
                    <div data-stat-fill="suspension" class="h-full bg-emerald-400 transition-all" style="width: 50%"></div>
                  </div>
                </div>
                <div>
                  <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300 mb-1">
                    <span>Grip</span>
                    <span data-stat-val="traction" class="tabular-nums text-sky-300">50</span>
                  </div>
                  <div class="h-1.5 rounded-full bg-slate-900 overflow-hidden">
                    <div data-stat-fill="traction" class="h-full bg-sky-400 transition-all" style="width: 50%"></div>
                  </div>
                </div>
                <div>
                  <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300 mb-1">
                    <span>Turbo</span>
                    <span data-stat-val="turboTank" class="tabular-nums text-cyan-300">50</span>
                  </div>
                  <div class="h-1.5 rounded-full bg-slate-900 overflow-hidden">
                    <div data-stat-fill="turboTank" class="h-full bg-cyan-400 transition-all" style="width: 50%"></div>
                  </div>
                </div>
              </div>

              <!-- 4 Upgrade Cards -->
              <div data-garage="upgrades" class="grid grid-cols-1 sm:grid-cols-2 gap-2"></div>
            </div>

            <!-- PRO DYNO TUNING WORKSHOP TAB PANEL -->
            <div data-garage-panel="dyno" class="hidden flex-col gap-2.5">
              <!-- Live Dyno Curve + Stance Drop-Test Visualizer -->
              <div class="rounded-xl border border-white/12 overflow-hidden bg-slate-950">
                <canvas data-dyno="canvas" class="block w-full h-[122px]"></canvas>
                <div class="grid grid-cols-4 divide-x divide-white/10 border-t border-white/10 bg-slate-900/90 text-center py-1.5">
                  <div>
                    <div class="text-[8.5px] font-bold uppercase tracking-wider text-slate-400">Peak Trq</div>
                    <div data-dyno-kpi="torque" class="text-[11px] font-black tabular-nums text-amber-300">710 Nm</div>
                  </div>
                  <div>
                    <div class="text-[8.5px] font-bold uppercase tracking-wider text-slate-400">Wheel Pwr</div>
                    <div data-dyno-kpi="power" class="text-[11px] font-black tabular-nums text-cyan-300">420 HP</div>
                  </div>
                  <div>
                    <div class="text-[8.5px] font-bold uppercase tracking-wider text-slate-400">Top Speed</div>
                    <div data-dyno-kpi="speed" class="text-[11px] font-black tabular-nums text-white">126 km/h</div>
                  </div>
                  <div>
                    <div class="text-[8.5px] font-bold uppercase tracking-wider text-slate-400">Travel</div>
                    <div data-dyno-kpi="clearance" class="text-[11px] font-black tabular-nums text-emerald-300">520 mm</div>
                  </div>
                </div>
              </div>

              <!-- Presets + Drop Test / Reset -->
              <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5">
                    <span class="text-[10px] font-bold tracking-[0.14em] uppercase text-slate-400">Tune Presets</span>
                    <span data-dyno="custom-badge" class="hidden text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-pink-400/20 text-pink-200 border border-pink-300/35">Custom</span>
                  </div>
                  <div class="flex items-center gap-1.5">
                    <button data-dyno="drop-test" type="button" class="cursor-pointer px-2 py-1 rounded border border-cyan-400/45 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 text-[9.5px] font-black uppercase tracking-wider transition">
                      Drop Test
                    </button>
                    <button data-dyno="reset" type="button" class="cursor-pointer px-2 py-1 rounded border border-white/15 bg-white/5 hover:bg-white/12 text-slate-200 text-[9.5px] font-bold uppercase tracking-wider transition">
                      Reset
                    </button>
                  </div>
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-1">
                  ${TUNE_PRESETS.map(
                    (p) => `<button data-dyno-preset="${p.id}" type="button" title="${p.tagline}" class="cursor-pointer px-1.5 py-1.5 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 text-[9.5px] font-extrabold uppercase tracking-wide text-slate-200 truncate transition">${p.label}</button>`
                  ).join('')}
                </div>
              </div>

              <!-- 6 Pro Engineering Sliders (2x3 console grid for glanceable tuning) -->
              <div class="rounded-xl bg-white/5 border border-white/10 p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-x-3.5 gap-y-2">
                ${TUNE_SLIDER_META.map(
                  (s) => `<div class="flex flex-col gap-0.5" title="${s.hint}">
                    <div class="flex items-center justify-between gap-1 text-[9.5px]">
                      <span class="font-extrabold uppercase tracking-wider text-slate-200 truncate">${s.label}</span>
                      <span data-dyno-val="${s.key}" class="font-mono font-bold tabular-nums text-amber-300 shrink-0">1.00&times;</span>
                    </div>
                    <input data-dyno-slider="${s.key}" type="range" min="-100" max="100" step="2" value="0" aria-label="${s.label}" class="w-full h-1.5 accent-amber-400 cursor-pointer" />
                    <div class="flex items-center justify-between text-[8px] font-semibold text-slate-400">
                      <span>${s.leftLabel}</span>
                      <span>${s.rightLabel}</span>
                    </div>
                  </div>`
                ).join('')}
              </div>

              <!-- Damage Mode Quick Switch & Quick Pit Repair -->
              <div class="rounded-xl bg-white/5 border border-white/10 p-2.5 flex flex-col gap-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-300">Damage Model</span>
                  <div class="grid grid-cols-2 gap-1">
                    <button data-dyno-dmg="arcade" type="button" class="cursor-pointer px-2.5 py-1 rounded border border-white/10 bg-white/5 text-[9.5px] font-extrabold uppercase text-slate-200">Arcade</button>
                    <button data-dyno-dmg="simulation" type="button" class="cursor-pointer px-2.5 py-1 rounded border border-white/10 bg-white/5 text-[9.5px] font-extrabold uppercase text-slate-200">Simulation</button>
                  </div>
                </div>
                <button data-dyno="pit-repair" type="button" class="hidden cursor-pointer w-full py-1.5 rounded-lg border border-emerald-400/50 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[10px] font-black uppercase tracking-wider transition">
                  Quick Pit-Stop Repair &middot; 25 Coins
                </button>
              </div>

              <!-- Shareable TUNE1 Blueprint Code -->
              <div class="rounded-xl bg-slate-950/75 border border-white/10 p-2 flex flex-col gap-1.5">
                <div class="flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-slate-400">
                  <span>Share Tune Code</span>
                  <span data-dyno="code-status" class="text-cyan-300"></span>
                </div>
                <div class="flex items-center gap-1.5">
                  <input data-dyno="code-input" type="text" aria-label="Pro Tune Share Code" placeholder="TUNE1-..." class="flex-1 min-w-0 px-2 py-1 rounded bg-slate-900 border border-white/12 text-[10px] font-mono text-slate-100 outline-none focus:border-amber-400/60" />
                  <button data-dyno="code-copy" type="button" class="cursor-pointer px-2 py-1 rounded border border-white/15 bg-white/8 hover:bg-white/15 text-[9.5px] font-extrabold uppercase text-slate-100 shrink-0">Copy</button>
                  <button data-dyno="code-apply" type="button" class="cursor-pointer px-2 py-1 rounded bg-amber-500/90 hover:bg-amber-400 text-slate-950 text-[9.5px] font-black uppercase shrink-0">Apply</button>
                </div>
              </div>
            </div>

            <!-- CUSTOMIZE TAB PANEL (PBR LIVERY STUDIO) -->
            <div data-garage-panel="customize" class="hidden flex-col gap-3">
              <div>
                <div class="text-[10px] font-bold tracking-[0.16em] uppercase text-slate-400 mb-1.5">Body Paint Color</div>
                <div data-livery="paint-swatches" class="grid grid-cols-4 sm:grid-cols-8 gap-1.5"></div>
              </div>

              <div>
                <div class="text-[10px] font-bold tracking-[0.16em] uppercase text-slate-400 mb-1.5">Paint Finish</div>
                <div data-livery="paint-finishes" class="grid grid-cols-2 gap-1.5"></div>
              </div>

              <div>
                <div class="text-[10px] font-bold tracking-[0.16em] uppercase text-slate-400 mb-1.5">Wheel Rim Style</div>
                <div data-livery="rim-finishes" class="grid grid-cols-2 gap-1.5"></div>
              </div>

              <div>
                <div class="text-[10px] font-bold tracking-[0.16em] uppercase text-slate-400 mb-1.5">Headlight Tint</div>
                <div data-livery="headlight-tints" class="grid grid-cols-2 gap-1.5"></div>
              </div>

              <div class="rounded-xl bg-white/5 border border-white/10 p-2.5 flex flex-col gap-2">
                <div class="flex items-center justify-between">
                  <span class="text-[10px] font-bold tracking-[0.16em] uppercase text-slate-300">Chassis Underglow</span>
                  <button data-livery="underglow-toggle" type="button" class="cursor-pointer px-3 py-1 rounded-md text-[11px] font-extrabold tracking-wider uppercase bg-slate-800 text-slate-300 border border-white/15 transition">
                    OFF
                  </button>
                </div>
                <div data-livery="underglow-swatches" class="grid grid-cols-6 gap-1.5"></div>
              </div>

              <div class="flex items-center justify-between pt-0.5">
                <span class="text-[10px] text-slate-400 uppercase tracking-wider">Saved automatically per rig</span>
                <button data-garage="reset-livery" type="button" class="cursor-pointer px-3 py-1.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-[11px] font-bold uppercase tracking-wider text-slate-200 transition">
                  Reset Livery
                </button>
              </div>
            </div>

            <!-- ACHIEVEMENTS TAB PANEL -->
            <div data-garage-panel="achievements" class="hidden flex-col gap-2.5">
              <div class="flex items-center justify-between gap-2">
                <span data-ach="summary" class="text-[11px] font-black tracking-wider uppercase text-amber-300">0 / 12 UNLOCKED</span>
                <div class="flex items-center gap-1">
                  <button data-ach-filter="all" type="button" class="cursor-pointer px-2 py-1 rounded text-[10px] font-bold uppercase bg-amber-500 text-slate-950">All</button>
                  <button data-ach-filter="unlocked" type="button" class="cursor-pointer px-2 py-1 rounded text-[10px] font-bold uppercase bg-white/5 text-slate-300">Unlocked</button>
                  <button data-ach-filter="locked" type="button" class="cursor-pointer px-2 py-1 rounded text-[10px] font-bold uppercase bg-white/5 text-slate-300">Locked</button>
                </div>
              </div>
              <div data-ach="list" class="flex flex-col gap-1.5"></div>
            </div>
          </div>

          <!-- Footer: Wash + Reset Save + Apply -->
          <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10 shrink-0">
            <div class="flex items-center gap-1.5">
              <button data-garage="wash" type="button" class="cursor-pointer px-2.5 py-1.5 rounded-lg border border-cyan-400/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-[11px] font-extrabold uppercase tracking-wider text-cyan-200 transition">
                Wash · 0%
              </button>
              <button data-garage="reset-save" type="button" class="cursor-pointer px-2.5 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] font-bold uppercase tracking-wider text-rose-300 transition">
                Reset
              </button>
              <button data-garage="reset-cancel" type="button" class="hidden cursor-pointer px-2 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-bold uppercase tracking-wider text-slate-300 transition">
                Cancel
              </button>
            </div>
            <button data-action="apply-garage" type="button" class="cursor-pointer px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black uppercase tracking-wider transition">
              Back to Ridge [G]
            </button>
          </div>
        </div>

        <!-- Non-blocking turntable hint positioned over open 3D showcase area on desktop -->
        <div class="hidden md:flex fixed bottom-5 right-6 hud-glass rounded-full px-4 py-1.5 text-[11px] font-bold tracking-wider uppercase text-slate-200 pointer-events-none">
          Drag 3D Rig to Spin &nbsp;&middot;&nbsp; Scroll to Zoom
        </div>
      </section>

      <!-- PAUSE MODAL -->
      <section data-hud="paused" class="fixed inset-0 hidden items-center justify-center bg-slate-950/55 pointer-events-auto p-4">
        <div class="hud-glass-strong rounded-2xl p-6 sm:p-8 w-full max-w-sm text-center">
          <div class="text-[11px] font-extrabold tracking-[0.22em] uppercase text-amber-400">Race Paused</div>
          <h2 class="text-2xl font-black tracking-tight text-white mt-1">APEX RIDGE</h2>
          <div class="mt-6 flex flex-col gap-2.5">
            <button data-action="resume" type="button" class="cursor-pointer w-full py-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold uppercase tracking-wider text-sm transition">
              Resume Race
            </button>
            <button data-action="restart" type="button" class="cursor-pointer w-full py-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-white font-bold uppercase tracking-wider text-xs transition">
              Instant Restart [R]
            </button>
            <button data-action="title" type="button" class="cursor-pointer w-full py-2.5 rounded-lg bg-transparent hover:bg-white/5 text-slate-300 font-semibold uppercase tracking-wider text-xs transition">
              Return to Title
            </button>
          </div>
        </div>
      </section>

      <!-- GAME OVER / RUN SUMMARY MODAL -->
      <section data-hud="gameover" class="fixed inset-0 hidden items-center justify-center bg-slate-950/60 pointer-events-auto p-4">
        <div class="hud-glass-strong rounded-2xl p-6 sm:p-7 w-full max-w-lg max-h-[90vh] overflow-y-auto text-center">
          <div data-el="go-reason" class="text-[11px] font-extrabold tracking-[0.22em] uppercase text-rose-400">Chassis Wrecked</div>
          <h2 data-el="go-title" class="text-2xl sm:text-3xl font-black tracking-tight text-white mt-1">Run Complete</h2>

          <div class="grid grid-cols-2 gap-3 mt-5 text-left">
            <div class="rounded-xl bg-white/5 border border-white/10 p-3">
              <div class="text-[10px] font-bold tracking-widest text-slate-400 uppercase">Distance</div>
              <div data-el="go-dist" class="text-xl font-black tabular-nums text-white mt-0.5">0m</div>
            </div>
            <div class="rounded-xl bg-white/5 border border-white/10 p-3">
              <div class="text-[10px] font-bold tracking-widest text-slate-400 uppercase">Best Ridge</div>
              <div data-el="go-best" class="text-xl font-black tabular-nums text-amber-400 mt-0.5">0m</div>
            </div>
            <div class="rounded-xl bg-white/5 border border-white/10 p-3">
              <div class="text-[10px] font-bold tracking-widest text-slate-400 uppercase">Coins</div>
              <div data-el="go-coins" class="text-lg font-extrabold tabular-nums text-amber-300 mt-0.5">0</div>
            </div>
            <div class="rounded-xl bg-white/5 border border-white/10 p-3">
              <div class="text-[10px] font-bold tracking-widest text-slate-400 uppercase">Peak Speed / Air</div>
              <div class="text-sm font-bold tabular-nums text-slate-200 mt-1">
                <span data-el="go-speed">0 km/h</span> &middot; <span data-el="go-air">0.0s</span>
              </div>
            </div>
          </div>

          <!-- SPRINT COMPLETE SUMMARY CARD -->
          <div data-el="go-sprint-card" class="hidden mt-4 rounded-xl bg-amber-500/10 border border-amber-400/35 p-3 text-left">
            <div class="flex items-center justify-between">
              <span data-el="go-sprint-medal" class="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-black tracking-widest uppercase">GOLD MEDAL</span>
              <span data-el="go-sprint-time" class="text-base font-black tabular-nums text-white">00:48.20</span>
            </div>
            <div data-el="go-sprint-splits" class="grid grid-cols-4 gap-1.5 mt-2 text-[10px] font-bold text-slate-200 tabular-nums"></div>
          </div>

          <!-- 4-CAR PACK FINISH STANDINGS & TELEMETRY BREAKDOWN -->
          <div data-el="go-pack-summary" class="hidden mt-4 flex-col gap-2 text-left"></div>

          <div data-el="go-autorestart-note" class="hidden mt-4 text-xs font-bold tracking-wider uppercase text-cyan-300">
            Autoplay restarting run&hellip;
          </div>

          <div class="mt-6 flex flex-wrap items-center gap-2.5">
            <button data-restart="true" data-action="go-restart" type="button" class="cursor-pointer flex-1 min-w-[140px] py-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold uppercase tracking-wider text-sm transition">
              Instant Restart [R]
            </button>
            <button data-action="go-replay" type="button" class="cursor-pointer px-4 py-3.5 rounded-lg border border-cyan-400/45 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200 font-extrabold uppercase tracking-wider text-xs transition whitespace-nowrap">
              Watch Replay [V]
            </button>
            <button data-action="go-title" type="button" class="cursor-pointer px-4 py-3.5 rounded-lg bg-white/10 hover:bg-white/15 text-slate-200 font-bold uppercase tracking-wider text-xs transition">
              Title
            </button>
          </div>
        </div>
      </section>

      <!-- CONTROLS CHEAT-SHEET MODAL [?] -->
      <section data-el="controls-modal" class="fixed inset-0 z-40 hidden items-center justify-center bg-slate-950/75 pointer-events-auto p-4" role="dialog" aria-modal="true" aria-label="Controls Cheat Sheet">
        <div class="hud-glass-strong rounded-3xl p-5 sm:p-6 w-full max-w-3xl max-h-[88vh] overflow-y-auto shadow-2xl">
          <div class="flex items-center justify-between border-b border-white/12 pb-3 mb-4">
            <div>
              <div class="text-[10px] font-extrabold tracking-[0.2em] uppercase text-amber-400">Input Reference</div>
              <h2 class="text-xl font-black tracking-tight text-white">CONTROLS &amp; SHORTCUTS</h2>
            </div>
            <button data-action="close-controls" type="button" class="cursor-pointer px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-extrabold uppercase tracking-wider text-white transition">
              Close [Esc]
            </button>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div class="rounded-2xl bg-white/5 border border-white/10 p-3.5 flex flex-col gap-2">
              <div class="text-[10px] font-black tracking-widest uppercase text-amber-300">Driving &amp; Stunts</div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Gas / Pitch Up</span><span class="font-bold text-white">D / W / &rarr; / &uarr;</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Brake / Pitch Down</span><span class="font-bold text-white">A / S / &larr; / &darr;</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Lean Nose Up</span><span class="font-bold text-white">Q</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Nitro Boost</span><span class="font-bold text-cyan-300">Shift / Space</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Autoplay Toggle</span><span class="font-bold text-cyan-300">E / Tab</span></div>
            </div>
            <div class="rounded-2xl bg-white/5 border border-white/10 p-3.5 flex flex-col gap-2">
              <div class="text-[10px] font-black tracking-widest uppercase text-cyan-300">Cameras &amp; Replay</div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Cycle Camera</span><span class="font-bold text-white">C</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">10s Instant Replay</span><span class="font-bold text-white">V</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Replay Speed</span><span class="font-bold text-white">1 / 2 / 3</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Step Paused Frames</span><span class="font-bold text-white">&larr; / &rarr;</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">360&deg; Photo / Hide UI</span><span class="font-bold text-white">P / H</span></div>
            </div>
            <div class="rounded-2xl bg-white/5 border border-white/10 p-3.5 flex flex-col gap-2">
              <div class="text-[10px] font-black tracking-widest uppercase text-emerald-300">Garage, Pack &amp; Tools</div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Garage &amp; Paint Studio</span><span class="font-bold text-white">G</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Pro Dyno Tuning</span><span class="font-bold text-amber-300">U</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Field Pit-Stop Repair</span><span class="font-bold text-emerald-300">F</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">2D Spline Track Studio</span><span class="font-bold text-pink-200">B</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Telemetry &amp; Pack Tower</span><span class="font-bold text-white">T</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Instant Restart</span><span class="font-bold text-white">R</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Mute Audio</span><span class="font-bold text-white">M</span></div>
              <div class="flex justify-between gap-2"><span class="text-slate-300">Controls / Close Stack</span><span class="font-bold text-white">? / Esc</span></div>
            </div>
          </div>
        </div>
      </section>
    `;

    this.root.appendChild(overlay);

    // Grab refs
    this.titleOverlay = overlay.querySelector('[data-hud="title"]')!;
    this.playOverlay = overlay.querySelector('[data-hud="playing"]')!;
    this.pauseModal = overlay.querySelector('[data-hud="paused"]')!;
    this.gameOverModal = overlay.querySelector('[data-hud="gameover"]')!;
    this.settingsDrawer = overlay.querySelector('[data-el="drawer"]')!;
    this.garageModal = overlay.querySelector('[data-el="garage-modal"]')!;

    this.distEl = overlay.querySelector('[data-el="dist"]')!;
    this.bestEl = overlay.querySelector('[data-el="best"]')!;
    this.coinsEl = overlay.querySelector('[data-el="coins"]')!;
    this.ghostDeltaEl = overlay.querySelector('[data-el="ghost-delta"]')!;
    this.customTrackBannerEl = overlay.querySelector('[data-el="custom-track-banner"]')!;
    this.customTrackNameEl = overlay.querySelector('[data-el="custom-track-name"]')!;
    this.comboEl = overlay.querySelector('[data-el="combo"]')!;
    this.autoplayBtn = overlay.querySelector('[data-action="autoplay"]')!;
    this.aiBadgeEl = overlay.querySelector('[data-el="ai-badge"]')!;
    this.cameraBtn = overlay.querySelector('[data-action="camera"]')!;
    this.directorTagEl = overlay.querySelector('[data-el="director-tag"]')!;
    this.weatherBtn = overlay.querySelector('[data-action="weather"]')!;
    this.garageBtn = overlay.querySelector('[data-action="garage"]')!;
    this.telemetryBtn = overlay.querySelector('[data-action="telemetry"]')!;
    this.replayBtn = overlay.querySelector('[data-action="replay"]')!;
    this.photoBtn = overlay.querySelector('[data-action="photo"]')!;
    this.muteBtn = overlay.querySelector('[data-action="mute"]')!;
    this.perfEl = overlay.querySelector('[data-el="perf"]')!;
    this.speedEl = overlay.querySelector('[data-el="speed"]')!;
    this.speedArcEl = overlay.querySelector('[data-el="speed-arc"]')!;
    this.fuelFillEl = overlay.querySelector('[data-el="fuel-fill"]')!;
    this.fuelTextEl = overlay.querySelector('[data-el="fuel-text"]')!;
    this.nitroFillEl = overlay.querySelector('[data-el="nitro-fill"]')!;
    this.nitroTextEl = overlay.querySelector('[data-el="nitro-text"]')!;
    this.brakePedal = overlay.querySelector('[data-pedal="brake"]')!;
    this.gasPedal = overlay.querySelector('[data-pedal="gas"]')!;
    this.nitroPedal = overlay.querySelector('[data-pedal="nitro"]')!;

    this.goTitleEl = overlay.querySelector('[data-el="go-title"]')!;
    this.goReasonEl = overlay.querySelector('[data-el="go-reason"]')!;
    this.goDistEl = overlay.querySelector('[data-el="go-dist"]')!;
    this.goBestEl = overlay.querySelector('[data-el="go-best"]')!;
    this.goCoinsEl = overlay.querySelector('[data-el="go-coins"]')!;
    this.goSpeedEl = overlay.querySelector('[data-el="go-speed"]')!;
    this.goAirEl = overlay.querySelector('[data-el="go-air"]')!;
    this.goAutoRestartNote = overlay.querySelector('[data-el="go-autorestart-note"]')!;
    this.goSprintCard = overlay.querySelector('[data-el="go-sprint-card"]')!;
    this.goSprintMedalEl = overlay.querySelector('[data-el="go-sprint-medal"]')!;
    this.goSprintTimeEl = overlay.querySelector('[data-el="go-sprint-time"]')!;
    this.goSprintSplitsEl = overlay.querySelector('[data-el="go-sprint-splits"]')!;

    this.toastBannerEl = overlay.querySelector('[data-el="toast-banner"]')!;
    this.toastTitleEl = overlay.querySelector('[data-el="toast-title"]')!;
    this.toastSubEl = overlay.querySelector('[data-el="toast-sub"]')!;
    this.sprintHudEl = overlay.querySelector('[data-el="sprint-hud"]')!;
    this.sprintClockEl = overlay.querySelector('[data-el="sprint-clock"]')!;
    this.sprintSplitDeltaEl = overlay.querySelector('[data-el="sprint-split-delta"]')!;
    this.sprintProgressFillEl = overlay.querySelector('[data-el="sprint-progress"]')!;
    this.ecoHudEl = overlay.querySelector('[data-el="eco-hud"]')!;
    this.comboWidgetEl = overlay.querySelector('[data-el="combo-widget"]')!;
    this.comboRingEl = overlay.querySelector('[data-el="combo-ring"]')!;
    this.comboMultEl = overlay.querySelector('[data-el="combo-mult"]')!;
    this.comboCoinsEl = overlay.querySelector('[data-el="combo-coins"]')!;
    this.comboFeedEl = overlay.querySelector('[data-el="combo-feed"]')!;

    this.autoRestartToggleBtn = overlay.querySelector('[data-action="auto-restart"]')!;
    this.slowMoToggleBtn = overlay.querySelector('[data-action="slowmo"]')!;
    this.ghostToggleBtn = overlay.querySelector('[data-action="ghost-toggle"]')!;
    this.casToggleBtn = overlay.querySelector('[data-action="cas-toggle"]')!;
    this.skipIntroToggleBtn = overlay.querySelector('[data-action="skip-intro-toggle"]')!;
    this.gpuMemToggleBtn = overlay.querySelector('[data-action="gpu-mem-toggle"]')!;
    this.startBenchmarkBtn = overlay.querySelector('[data-action="start-benchmark"]')!;
    this.todStatusEl = overlay.querySelector('[data-el="tod-status"]')!;
    this.seedInput = overlay.querySelector('[data-seed="input"]')!;
    this.audioMasterSlider = overlay.querySelector('[data-audio="master"]')!;
    this.audioSfxSlider = overlay.querySelector('[data-audio="sfx"]')!;
    this.audioAmbientSlider = overlay.querySelector('[data-audio="ambient"]')!;
    this.audioMasterVal = overlay.querySelector('[data-audio="master-val"]')!;
    this.audioSfxVal = overlay.querySelector('[data-audio="sfx-val"]')!;
    this.audioAmbientVal = overlay.querySelector('[data-audio="ambient-val"]')!;

    this.controlsModal = overlay.querySelector('[data-el="controls-modal"]')!;
    this.titleSkipIntroCheckbox = overlay.querySelector('[data-pref="skip-intro"]')!;
    this.aiStyleGroupEl = overlay.querySelector('[data-group="ai-style"]')!;
    this.gpuMemEl = overlay.querySelector('[data-el="gpu-mem"]')!;
    this.goPackSummaryEl = overlay.querySelector('[data-el="go-pack-summary"]')!;
    this.packTagsBtn = overlay.querySelector('[data-pack-tags="toggle"]')!;
    this.packEcoNoticeEl = overlay.querySelector('[data-pack="eco-notice"]')!;
    this.windBadgeEl = overlay.querySelector('[data-el="wind-badge"]')!;
    this.rockslideWarnEl = overlay.querySelector('[data-el="rockslide-warning"]')!;
    this.hazardSafeToggleBtn = overlay.querySelector('[data-action="hazard-safe-toggle"]')!;

    // Garage refs
    this.garageCoinsEl = this.garageModal.querySelector('[data-garage="coins"]')!;
    this.garageBestSummaryEl = this.garageModal.querySelector('[data-garage="best-summary"]')!;
    this.garageWashBtn = this.garageModal.querySelector('[data-garage="wash"]')!;
    this.garageResetBtn = this.garageModal.querySelector('[data-garage="reset-save"]')!;
    this.garageResetCancelBtn = this.garageModal.querySelector('[data-garage="reset-cancel"]')!;
    this.garageTabUpgradesBtn = this.garageModal.querySelector('[data-garage-tab="upgrades"]')!;
    this.garageTabDynoBtn = this.garageModal.querySelector('[data-garage-tab="dyno"]')!;
    this.garageTabCustomizeBtn = this.garageModal.querySelector('[data-garage-tab="customize"]')!;
    this.garageTabAchievementsBtn = this.garageModal.querySelector('[data-garage-tab="achievements"]')!;
    this.garageUpgradesPanel = this.garageModal.querySelector('[data-garage-panel="upgrades"]')!;
    this.garageDynoPanel = this.garageModal.querySelector('[data-garage-panel="dyno"]')!;
    this.garageCustomizePanel = this.garageModal.querySelector('[data-garage-panel="customize"]')!;
    this.garageAchievementsPanel = this.garageModal.querySelector('[data-garage-panel="achievements"]')!;
    this.achievementsSummaryEl = this.garageModal.querySelector('[data-ach="summary"]')!;
    this.achievementsListEl = this.garageModal.querySelector('[data-ach="list"]')!;
    this.underglowToggleBtn = this.garageModal.querySelector('[data-livery="underglow-toggle"]')!;
    this.resetLiveryBtn = this.garageModal.querySelector('[data-garage="reset-livery"]')!;

    this.garageTabUpgradesBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.setGarageTab('upgrades');
    });
    this.garageTabDynoBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.setGarageTab('dyno');
    });
    this.garageTabCustomizeBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.setGarageTab('customize');
    });
    this.garageTabAchievementsBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.setGarageTab('achievements');
    });

    // Prompt 14: Dyno Workshop & Mechanical Damage DOM refs + listeners
    this.damageHudCardEl = overlay.querySelector('[data-el="damage-hud-card"]')!;
    this.damageHudOverallEl = this.damageHudCardEl.querySelector('[data-dmg="overall"]')!;
    this.damageHudStatusEl = this.damageHudCardEl.querySelector('[data-dmg="status"]')!;
    this.damageHudRepairBtn = this.damageHudCardEl.querySelector('[data-action="field-repair"]')!;
    (['engine', 'suspension', 'tires', 'chassis'] as const).forEach((sub) => {
      this.damageHudBars.set(sub, this.damageHudCardEl.querySelector(`[data-dmg-bar="${sub}"]`)!);
      this.damageHudVals.set(sub, this.damageHudCardEl.querySelector(`[data-dmg-val="${sub}"]`)!);
      this.damageHudRows.set(sub, this.damageHudCardEl.querySelector(`[data-dmg-row="${sub}"]`)!);
    });
    this.damageHudRepairBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onFieldRepair?.();
    });

    this.dynoCanvas = this.garageDynoPanel.querySelector('[data-dyno="canvas"]')!;
    this.dynoCustomBadgeEl = this.garageDynoPanel.querySelector('[data-dyno="custom-badge"]')!;
    this.dynoKpiTorqueEl = this.garageDynoPanel.querySelector('[data-dyno-kpi="torque"]')!;
    this.dynoKpiPowerEl = this.garageDynoPanel.querySelector('[data-dyno-kpi="power"]')!;
    this.dynoKpiSpeedEl = this.garageDynoPanel.querySelector('[data-dyno-kpi="speed"]')!;
    this.dynoKpiClearEl = this.garageDynoPanel.querySelector('[data-dyno-kpi="clearance"]')!;
    this.dynoCodeInput = this.garageDynoPanel.querySelector('[data-dyno="code-input"]')!;
    this.dynoCodeStatusEl = this.garageDynoPanel.querySelector('[data-dyno="code-status"]')!;
    this.dynoRepairBtn = this.garageDynoPanel.querySelector('[data-dyno="pit-repair"]')!;

    this.dynoRepairBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onFieldRepair?.();
    });
    this.garageDynoPanel.querySelector('[data-dyno="drop-test"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onTriggerDropTest?.();
    });
    this.garageDynoPanel.querySelector('[data-dyno="reset"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onResetProTune?.(this.activeDynoVehicle);
      this.dynoCodeStatusEl.textContent = 'Reset to stock';
    });

    for (const p of TUNE_PRESETS) {
      const btn = this.garageDynoPanel.querySelector(`[data-dyno-preset="${p.id}"]`) as HTMLButtonElement;
      if (!btn) continue;
      this.dynoPresetBtns.set(p.id, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        const next = getPresetTune(p.id);
        this.activeDynoTune = next;
        this.cb.onUpdateProTune?.(this.activeDynoVehicle, next);
        this.cb.onTriggerDropTest?.();
        this.dynoCodeStatusEl.textContent = `Loaded ${p.label}`;
      });
    }

    for (const meta of TUNE_SLIDER_META) {
      const slider = this.garageDynoPanel.querySelector(
        `[data-dyno-slider="${meta.key}"]`
      ) as HTMLInputElement;
      const valEl = this.garageDynoPanel.querySelector(
        `[data-dyno-val="${meta.key}"]`
      ) as HTMLElement;
      this.dynoSliders.set(meta.key, slider);
      this.dynoSliderVals.set(meta.key, valEl);
      slider.addEventListener('input', () => {
        const norm = Math.max(-1, Math.min(1, Number(slider.value) / 100));
        const next = sanitizeProTune({ ...this.activeDynoTune, [meta.key]: norm });
        this.activeDynoTune = next;
        this.cb.onUpdateProTune?.(this.activeDynoVehicle, next);
      });
    }

    this.garageDynoPanel.querySelector('[data-dyno="code-copy"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      const code = encodeTuneCode(this.activeDynoVehicle, this.activeDynoTune);
      this.dynoCodeInput.value = code;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        void navigator.clipboard.writeText(code).catch(() => {});
      }
      this.dynoCodeStatusEl.textContent = 'Copied!';
    });
    this.garageDynoPanel.querySelector('[data-dyno="code-apply"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      const parsed = decodeTuneCode(this.dynoCodeInput.value);
      if (!parsed.ok) {
        this.dynoCodeStatusEl.textContent = parsed.error;
        this.dynoCodeStatusEl.className = 'text-rose-300';
        return;
      }
      this.dynoCodeStatusEl.className = 'text-emerald-300';
      this.dynoCodeStatusEl.textContent = `Applied (${VEHICLES[parsed.vehicleId].name.split(' ')[0]})`;
      this.activeDynoTune = parsed.tune;
      this.cb.onUpdateProTune?.(this.activeDynoVehicle, parsed.tune);
      this.cb.onTriggerDropTest?.();
    });

    for (const f of ['all', 'unlocked', 'locked'] as const) {
      const btn = this.garageModal.querySelector(`[data-ach-filter="${f}"]`) as HTMLButtonElement;
      this.achievementFilterBtns.set(f, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.achievementFilter = f;
        this.renderAchievementsList();
      });
    }

    for (const statKey of ['power', 'suspension', 'traction', 'turboTank']) {
      this.garageStatFills.set(
        statKey,
        this.garageModal.querySelector(`[data-stat-fill="${statKey}"]`)!
      );
      this.garageStatVals.set(
        statKey,
        this.garageModal.querySelector(`[data-stat-val="${statKey}"]`)!
      );
    }

    // Populate Drawer Option Buttons
    const vGroup = overlay.querySelector('[data-group="vehicles"]')!;
    const gvGroup = this.garageModal.querySelector('[data-garage="vehicles"]')!;
    (Object.keys(VEHICLES) as VehicleId[]).forEach((vid) => {
      const v = VEHICLES[vid];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'cursor-pointer text-left px-3 py-2 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 transition';
      btn.innerHTML = `<div class="text-xs font-extrabold text-white">${v.name}</div><div class="text-[10px] text-slate-400">${v.tagline}</div>`;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectVehicle(vid);
      });
      vGroup.appendChild(btn);
      this.vehicleBtns.set(vid, btn);

      const gBtn = document.createElement('button');
      gBtn.type = 'button';
      gBtn.dataset.garageVehicle = vid;
      gBtn.className =
        'cursor-pointer text-left px-2.5 py-2 rounded-xl border border-white/12 bg-white/5 hover:bg-white/10 transition';
      gBtn.innerHTML = `<div class="text-xs font-extrabold text-white leading-tight">${v.name}</div><div class="text-[10px] text-slate-400 mt-0.5 leading-snug line-clamp-1">${v.tagline}</div>`;
      gBtn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectVehicle(vid);
      });
      gvGroup.appendChild(gBtn);
      this.garageVehicleBtns.set(vid, gBtn);
    });

    // Populate Garage 4 Upgrade Cards
    const gUpgradeGroup = this.garageModal.querySelector('[data-garage="upgrades"]')!;
    for (const def of UPGRADE_DEFINITIONS) {
      const card = document.createElement('div');
      card.className =
        'rounded-xl bg-white/5 border border-white/10 p-3 flex flex-col justify-between gap-2.5';
      card.innerHTML = `
        <div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-black tracking-wide uppercase text-white">${def.label}</span>
            <span data-upg-lv="${def.key}" class="text-[10px] font-extrabold tracking-widest uppercase px-2 py-0.5 rounded bg-slate-800 text-amber-300">Lv. 1/5</span>
          </div>
          <p class="text-[11px] text-slate-400 mt-1 leading-snug">${def.description}</p>
        </div>
        <button data-upg-btn="${def.key}" type="button" class="cursor-pointer w-full py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-slate-950 text-[11px] font-black uppercase tracking-wider transition">
          Upgrade · 120
        </button>
      `;
      const upgBtn = card.querySelector(`[data-upg-btn="${def.key}"]`) as HTMLButtonElement;
      const lvEl = card.querySelector(`[data-upg-lv="${def.key}"]`) as HTMLElement;
      upgBtn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        const vid = (this.lastVehicle || 'baja-truck') as VehicleId;
        this.cb.onPurchaseUpgrade(vid, def.key);
      });
      gUpgradeGroup.appendChild(card);
      this.garageUpgradeBtns.set(def.key, upgBtn);
      this.garageUpgradeLevels.set(def.key, lvEl);
    }

    // Populate Livery Studio Controls
    const paintGroup = this.garageModal.querySelector('[data-livery="paint-swatches"]')!;
    for (const sw of BODY_PAINT_SWATCHES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.ariaLabel = `Body Color ${sw.label}`;
      btn.title = sw.label;
      btn.className =
        'cursor-pointer h-8 w-full rounded-lg border-2 border-white/20 transition hover:scale-105';
      btn.style.backgroundColor = sw.hex;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        const vid = (this.lastVehicle || 'baja-truck') as VehicleId;
        this.cb.onUpdateLivery(vid, { bodyColor: sw.hex });
      });
      paintGroup.appendChild(btn);
      this.paintSwatchBtns.set(sw.hex.toLowerCase(), btn);
    }

    const finishGroup = this.garageModal.querySelector('[data-livery="paint-finishes"]')!;
    (Object.keys(PAINT_FINISH_SPECS) as PaintFinishId[]).forEach((fid) => {
      const spec = PAINT_FINISH_SPECS[fid];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'cursor-pointer px-2.5 py-2 rounded-lg border border-white/12 bg-white/5 hover:bg-white/10 text-[11px] font-bold uppercase tracking-wider text-slate-200 transition';
      btn.textContent = spec.label;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        const vid = (this.lastVehicle || 'baja-truck') as VehicleId;
        this.cb.onUpdateLivery(vid, { paintFinish: fid });
      });
      finishGroup.appendChild(btn);
      this.paintFinishBtns.set(fid, btn);
    });

    const rimGroup = this.garageModal.querySelector('[data-livery="rim-finishes"]')!;
    (Object.keys(RIM_FINISH_SPECS) as RimFinishId[]).forEach((rid) => {
      const spec = RIM_FINISH_SPECS[rid];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'cursor-pointer px-2.5 py-2 rounded-lg border border-white/12 bg-white/5 hover:bg-white/10 text-[11px] font-bold uppercase tracking-wider text-slate-200 transition';
      btn.textContent = spec.label;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        const vid = (this.lastVehicle || 'baja-truck') as VehicleId;
        this.cb.onUpdateLivery(vid, { rimFinish: rid });
      });
      rimGroup.appendChild(btn);
      this.rimFinishBtns.set(rid, btn);
    });

    const hlGroup = this.garageModal.querySelector('[data-livery="headlight-tints"]')!;
    (Object.keys(HEADLIGHT_TINT_SPECS) as HeadlightTintId[]).forEach((hid) => {
      const spec = HEADLIGHT_TINT_SPECS[hid];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'cursor-pointer px-2.5 py-2 rounded-lg border border-white/12 bg-white/5 hover:bg-white/10 text-[11px] font-bold uppercase tracking-wider text-slate-200 transition flex items-center justify-center gap-2';
      btn.innerHTML = `<span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${spec.hex}"></span><span>${spec.label}</span>`;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        const vid = (this.lastVehicle || 'baja-truck') as VehicleId;
        this.cb.onUpdateLivery(vid, { headlightTint: hid });
      });
      hlGroup.appendChild(btn);
      this.headlightTintBtns.set(hid, btn);
    });

    const ugGroup = this.garageModal.querySelector('[data-livery="underglow-swatches"]')!;
    for (const sw of UNDERGLOW_SWATCHES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.ariaLabel = `Underglow ${sw.label}`;
      btn.title = sw.label;
      btn.className =
        'cursor-pointer h-7 w-full rounded-md border-2 border-white/20 transition hover:scale-105';
      btn.style.backgroundColor = sw.hex;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        const vid = (this.lastVehicle || 'baja-truck') as VehicleId;
        this.cb.onUpdateLivery(vid, { underglowEnabled: true, underglowColor: sw.hex });
      });
      ugGroup.appendChild(btn);
      this.underglowSwatchBtns.set(sw.hex.toLowerCase(), btn);
    }

    this.underglowToggleBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      const vid = (this.lastVehicle || 'baja-truck') as VehicleId;
      const next = !(this.lastLiveryData?.underglowEnabled ?? false);
      this.cb.onUpdateLivery(vid, { underglowEnabled: next });
    });

    this.resetLiveryBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      const vid = (this.lastVehicle || 'baja-truck') as VehicleId;
      this.cb.onResetLivery(vid);
    });

    const bGroup = overlay.querySelector('[data-group="biomes"]')!;
    (Object.keys(BIOMES) as BiomeId[]).forEach((bid) => {
      const b = BIOMES[bid];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.biome = bid;
      btn.className =
        'cursor-pointer text-left px-3 py-2 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 transition';
      btn.innerHTML = `<div class="text-xs font-extrabold text-white">${b.name}</div><div class="text-[10px] text-slate-400">${b.subtitle}</div>`;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectBiome(bid);
      });
      bGroup.appendChild(btn);
      this.biomeBtns.set(bid, btn);
    });

    const todGroup = overlay.querySelector('[data-group="tod"]')!;
    const todOptions: Array<{ mode: TimeOfDayMode; label: string }> = [
      { mode: 'dynamic', label: 'Dynamic' },
      { mode: 'dawn', label: 'Dawn' },
      { mode: 'golden', label: 'Golden' },
      { mode: 'twilight', label: 'Twilight' },
      { mode: 'midnight', label: 'Midnight' },
    ];
    for (const opt of todOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.tod = opt.mode;
      btn.className =
        'cursor-pointer px-2 py-1.5 rounded-md border border-white/10 bg-white/5 text-[11px] font-bold uppercase text-slate-200 transition';
      btn.textContent = opt.label;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectTimeOfDay(opt.mode);
      });
      todGroup.appendChild(btn);
      this.todBtns.set(opt.mode, btn);
    }

    const pGroup = overlay.querySelector('[data-group="presets"]')!;
    (['high', 'ultra', 'cinema'] as GraphicsPreset[]).forEach((preset) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'cursor-pointer px-2.5 py-1.5 rounded-md border border-white/10 bg-white/5 text-xs font-bold uppercase text-slate-200 transition';
      btn.textContent = preset;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectPreset(preset);
      });
      pGroup.appendChild(btn);
      this.presetBtns.set(preset, btn);
    });

    const sGroup = overlay.querySelector('[data-group="scales"]')!;
    ([1.0, 1.5, 2.0] as ResolutionScale[]).forEach((scale) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'cursor-pointer px-2.5 py-1.5 rounded-md border border-white/10 bg-white/5 text-xs font-bold tabular-nums text-slate-200 transition';
      btn.textContent = scale === 1.0 ? 'Native 1.0×' : scale === 1.5 ? 'Super 1.5×' : 'Ultra 2.0×';
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectScale(scale);
      });
      sGroup.appendChild(btn);
      this.scaleBtns.set(scale, btn);
    });

    // Populate Title Screen Quick-Select Biome & Vehicle Chips
    const titleBiomeGroup = overlay.querySelector('[data-title-group="biomes"]')!;
    const biomeShortLabels: Record<BiomeId, string> = {
      alpine: 'Alpine',
      volcanic: 'Volcanic',
      aurora: 'Aurora',
      'cyber-canyon': 'Cyber Canyon',
      monsoon: 'Monsoon',
    };
    (Object.keys(BIOMES) as BiomeId[]).forEach((bid) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.titleBiome = bid;
      btn.className =
        'cursor-pointer px-2.5 py-1.5 rounded-lg border border-white/12 bg-white/5 hover:bg-white/12 text-[11px] font-bold uppercase tracking-wider text-slate-200 transition';
      btn.textContent = biomeShortLabels[bid];
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectBiome(bid);
      });
      titleBiomeGroup.appendChild(btn);
      this.titleBiomeBtns.set(bid, btn);
    });

    const titleVehicleGroup = overlay.querySelector('[data-title-group="vehicles"]')!;
    const vehicleShortLabels: Record<VehicleId, string> = {
      'baja-truck': 'Baja Truck',
      'rally-buggy': 'Rally Buggy',
      'armored-6x6': '6x6 Crawler',
      'cyber-rover': 'Cyber Rover',
      'sand-rail': 'Sand Rail',
    };
    (Object.keys(VEHICLES) as VehicleId[]).forEach((vid) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.titleVehicle = vid;
      btn.className =
        'cursor-pointer px-2.5 py-1.5 rounded-lg border border-white/12 bg-white/5 hover:bg-white/12 text-[11px] font-bold uppercase tracking-wider text-slate-200 transition';
      btn.textContent = vehicleShortLabels[vid];
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectVehicle(vid);
      });
      titleVehicleGroup.appendChild(btn);
      this.titleVehicleBtns.set(vid, btn);
    });

    // Wire Title, Modal & HUD buttons
    overlay.querySelector('[data-hud="title"] [data-start="true"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onStart(false);
    });
    overlay.querySelector('[data-action="start-autoplay"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onStart(true);
    });
    overlay.querySelector('[data-action="title-controls"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleControlsModal();
    });
    this.titleSkipIntroCheckbox.addEventListener('change', () => {
      this.cb.onToggleSkipIntro();
    });
    overlay.querySelector('[data-action="controls"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleControlsModal();
    });
    overlay.querySelector('[data-action="close-controls"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleControlsModal(false);
    });
    this.controlsModal.addEventListener('click', (e) => {
      if (e.target === this.controlsModal) {
        this.toggleControlsModal(false);
      }
    });

    (['safe-explorer', 'stunt-showman', 'speedrunner'] as AiPersonalityId[]).forEach((pid) => {
      const btn = overlay.querySelector(`[data-ai-style="${pid}"]`) as HTMLButtonElement;
      this.aiStyleBtns.set(pid, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectAiPersonality(pid);
      });
    });

    this.autoplayBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleAutoplay();
    });
    this.cameraBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onCycleCamera();
    });
    this.weatherBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleWeather();
    });
    this.garageBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleGarage();
    });
    this.telemetryBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleTelemetry();
    });
    this.replayBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onEnterReplay(false);
    });
    this.photoBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onTogglePhotoMode();
    });
    this.muteBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleMute();
    });
    overlay.querySelector('[data-action="pause"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onTogglePause();
    });

    overlay.querySelector('[data-action="settings"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleDrawer();
    });
    overlay.querySelector('[data-action="close-drawer"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleDrawer(false);
    });
    overlay.querySelector('[data-action="close-garage"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleGarage(false);
    });
    overlay.querySelector('[data-action="apply-garage"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleGarage(false);
    });

    this.garageResetBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      if (!this.resetConfirmArmed) {
        this.resetConfirmArmed = true;
        this.garageResetBtn.textContent = 'Confirm Reset?';
        this.garageResetBtn.classList.add('bg-rose-600', 'text-white');
        this.garageResetCancelBtn.classList.remove('hidden');
      } else {
        this.disarmResetConfirm();
        this.cb.onResetSave();
      }
    });
    this.garageResetCancelBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.disarmResetConfirm();
    });

    const modeGroup = overlay.querySelector('[data-group="modes"]')!;
    const modeOpts: Array<{ id: GameModeId; label: string }> = [
      { id: 'endless', label: 'Endless' },
      { id: 'time-attack', label: '1,000m Sprint' },
      { id: 'eco-fuel', label: 'Eco-Fuel' },
    ];
    for (const opt of modeOpts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.mode = opt.id;
      btn.className =
        'cursor-pointer px-2 py-1.5 rounded-md border border-white/10 bg-white/5 text-[10px] font-extrabold uppercase text-slate-200 transition';
      btn.textContent = opt.label;
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onSelectMode(opt.id);
      });
      modeGroup.appendChild(btn);
      this.modeBtns.set(opt.id, btn);
    }

    const bindStudioOpen = (selector: string) => {
      overlay.querySelector(selector)?.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.toggleDrawer(false);
        this.cb.onOpenTrackEditor?.();
      });
    };
    bindStudioOpen('[data-action="open-track-studio-title"]');
    bindStudioOpen('[data-action="open-track-studio-drawer"]');
    bindStudioOpen('[data-action="edit-custom-track"]');
    overlay.querySelector('[data-action="exit-custom-track"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onExitCustomTrack?.();
    });

    overlay.querySelector('[data-seed="apply"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onApplySeed(this.seedInput.value);
    });
    overlay.querySelector('[data-seed="random"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onRandomSeed();
    });
    overlay.querySelector('[data-seed="copy"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onCopySeed();
    });

    this.casToggleBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleCas();
    });

    this.audioMasterSlider.addEventListener('input', () => {
      const val = Number(this.audioMasterSlider.value) / 100;
      this.audioMasterVal.textContent = `${Math.round(val * 100)}%`;
      this.cb.onUpdateAudioMixer({ master: val });
    });
    this.audioSfxSlider.addEventListener('input', () => {
      const val = Number(this.audioSfxSlider.value) / 100;
      this.audioSfxVal.textContent = `${Math.round(val * 100)}%`;
      this.cb.onUpdateAudioMixer({ sfx: val });
    });
    this.audioAmbientSlider.addEventListener('input', () => {
      const val = Number(this.audioAmbientSlider.value) / 100;
      this.audioAmbientVal.textContent = `${Math.round(val * 100)}%`;
      this.cb.onUpdateAudioMixer({ ambient: val });
    });

    this.garageWashBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onWashVehicle();
    });

    this.ghostToggleBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleGhost();
    });

    this.slowMoToggleBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleSlowMo();
    });

    this.autoRestartToggleBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleAutoRestart();
    });

    this.skipIntroToggleBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleSkipIntro();
    });
    this.gpuMemToggleBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onToggleShowGpuMemory();
    });
    this.startBenchmarkBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleDrawer(false);
      this.cb.onStartBenchmark();
    });

    ([0, 1, 2, 3] as RivalCount[]).forEach((cnt) => {
      const btn = overlay.querySelector(`[data-pack-rivals="${cnt}"]`) as HTMLButtonElement;
      this.packRivalsBtns.set(cnt, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onUpdatePackConfig({ rivalCount: cnt });
      });
    });
    (['parallel-lanes', 'same-lane-contact'] as RivalCollisionMode[]).forEach((mode) => {
      const btn = overlay.querySelector(`[data-pack-collision="${mode}"]`) as HTMLButtonElement;
      this.packCollisionBtns.set(mode, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onUpdatePackConfig({ collisionMode: mode });
      });
    });
    (['pure-sim', 'close-pack'] as PackPacingMode[]).forEach((pacing) => {
      const btn = overlay.querySelector(`[data-pack-pacing="${pacing}"]`) as HTMLButtonElement;
      this.packPacingBtns.set(pacing, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onUpdatePackConfig({ pacingMode: pacing });
      });
    });
    this.packTagsBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onUpdatePackConfig({ showRivalTags: !this.packTagsBtn.dataset.active?.includes('true') });
    });

    (['off', 'standard', 'extreme'] as HazardIntensity[]).forEach((hi) => {
      const btn = overlay.querySelector(`[data-hazard-intensity="${hi}"]`) as HTMLButtonElement;
      this.hazardIntensityBtns.set(hi, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onUpdateHazardConfig({ intensity: hi });
      });
    });
    (['clear', 'dynamic-fronts', 'storm-lock'] as WeatherModeId[]).forEach((wm) => {
      const btn = overlay.querySelector(`[data-hazard-weather="${wm}"]`) as HTMLButtonElement;
      this.hazardWeatherBtns.set(wm, btn);
      btn.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        this.cb.onUpdateHazardConfig({ weatherMode: wm });
      });
    });
    this.hazardSafeToggleBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      const active = this.hazardSafeToggleBtn.dataset.active === 'true';
      this.cb.onUpdateHazardConfig({ photosensitivitySafe: !active });
    });

    (['arcade', 'simulation'] as DamageModelId[]).forEach((dm) => {
      const dBtn = overlay.querySelector(`[data-damage-model="${dm}"]`) as HTMLButtonElement | null;
      if (dBtn) {
        this.damageModelDrawerBtns.set(dm, dBtn);
        dBtn.addEventListener('click', (e) => {
          (e.currentTarget as HTMLButtonElement).blur();
          this.cb.onSelectDamageModel?.(dm);
        });
      }
      const gBtn = this.garageDynoPanel.querySelector(`[data-dyno-dmg="${dm}"]`) as HTMLButtonElement | null;
      if (gBtn) {
        this.damageModelDynoBtns.set(dm, gBtn);
        gBtn.addEventListener('click', (e) => {
          (e.currentTarget as HTMLButtonElement).blur();
          this.cb.onSelectDamageModel?.(dm);
        });
      }
    });
    overlay.querySelector('[data-action="open-dyno-drawer"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleDrawer(false);
      this.cb.onToggleGarage(true);
      this.setGarageTab('dyno');
    });

    const bindModalAction = (sel: string, fn: () => void) => {
      overlay.querySelector(sel)!.addEventListener('click', (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        fn();
      });
    };
    bindModalAction('[data-action="resume"]', () => this.cb.onResume());
    bindModalAction('[data-action="restart"]', () => this.cb.onRestart());
    bindModalAction('[data-action="title"]', () => this.cb.onReturnTitle());
    bindModalAction('[data-action="go-restart"]', () => this.cb.onRestart());
    bindModalAction('[data-action="go-replay"]', () => this.cb.onEnterReplay(true));
    bindModalAction('[data-action="go-title"]', () => this.cb.onReturnTitle());

    // Interactive touch / pointer pedals
    const bindPedal = (btn: HTMLButtonElement, kind: 'gas' | 'brake' | 'nitro') => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try {
          btn.setPointerCapture(e.pointerId);
        } catch {
          // Ignore pointer capture error on synthetic clicks
        }
        this.cb.onPedalChange(kind, true);
      });
      const release = () => this.cb.onPedalChange(kind, false);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
    };
    bindPedal(this.gasPedal, 'gas');
    bindPedal(this.brakePedal, 'brake');
    bindPedal(this.nitroPedal, 'nitro');
  }

  private disarmResetConfirm(): void {
    this.resetConfirmArmed = false;
    this.garageResetBtn.textContent = 'Reset Save';
    this.garageResetBtn.classList.remove('bg-rose-600', 'text-white');
    this.garageResetCancelBtn.classList.add('hidden');
  }

  public isDrawerOpen(): boolean {
    return this.drawerOpen;
  }

  public isControlsOpen(): boolean {
    return this.controlsOpen;
  }

  public toggleControlsModal(force?: boolean): void {
    this.controlsOpen = force !== undefined ? force : !this.controlsOpen;
    this.controlsModal.classList.toggle('hidden', !this.controlsOpen);
    this.controlsModal.classList.toggle('flex', this.controlsOpen);
  }

  public toggleDrawer(force?: boolean): void {
    this.drawerOpen = force !== undefined ? force : !this.drawerOpen;
    this.settingsDrawer.classList.toggle('hidden', !this.drawerOpen);
    this.settingsDrawer.classList.toggle('flex', this.drawerOpen);
  }

  public setPedalVisual(gasHeld: boolean, brakeHeld: boolean, nitroHeld = false): void {
    this.gasPedal.classList.toggle('border-emerald-400', gasHeld);
    this.gasPedal.classList.toggle('bg-emerald-500/20', gasHeld);
    this.brakePedal.classList.toggle('border-rose-400', brakeHeld);
    this.brakePedal.classList.toggle('bg-rose-500/20', brakeHeld);
    this.nitroPedal.classList.toggle('border-cyan-400', nitroHeld);
    this.nitroPedal.classList.toggle('bg-cyan-500/25', nitroHeld);
  }

  public getActiveGarageTab(): 'upgrades' | 'dyno' | 'customize' | 'achievements' {
    return this.activeGarageTab;
  }

  public setGarageTab(tab: 'upgrades' | 'dyno' | 'customize' | 'achievements'): void {
    this.activeGarageTab = tab;
    const isUpgrades = tab === 'upgrades';
    const isDyno = tab === 'dyno';
    const isCustomize = tab === 'customize';
    const isAchievements = tab === 'achievements';

    this.garageUpgradesPanel.classList.toggle('hidden', !isUpgrades);
    this.garageUpgradesPanel.classList.toggle('flex', isUpgrades);
    this.garageDynoPanel.classList.toggle('hidden', !isDyno);
    this.garageDynoPanel.classList.toggle('flex', isDyno);
    this.garageCustomizePanel.classList.toggle('hidden', !isCustomize);
    this.garageCustomizePanel.classList.toggle('flex', isCustomize);
    this.garageAchievementsPanel.classList.toggle('hidden', !isAchievements);
    this.garageAchievementsPanel.classList.toggle('flex', isAchievements);

    this.garageTabUpgradesBtn.setAttribute('aria-selected', String(isUpgrades));
    this.garageTabDynoBtn.setAttribute('aria-selected', String(isDyno));
    this.garageTabCustomizeBtn.setAttribute('aria-selected', String(isCustomize));
    this.garageTabAchievementsBtn.setAttribute('aria-selected', String(isAchievements));

    const activeCls =
      'cursor-pointer py-2 rounded-lg text-[10.5px] font-black tracking-wider uppercase transition bg-amber-500 text-slate-950';
    const idleCls =
      'cursor-pointer py-2 rounded-lg text-[10.5px] font-black tracking-wider uppercase transition text-slate-300 hover:text-white';

    this.garageTabUpgradesBtn.className = isUpgrades ? activeCls : idleCls;
    this.garageTabDynoBtn.className = isDyno ? activeCls : idleCls;
    this.garageTabCustomizeBtn.className = isCustomize ? activeCls : idleCls;
    this.garageTabAchievementsBtn.className = isAchievements ? activeCls : idleCls;

    if (isDyno) {
      this.lastDynoKey = '';
      requestAnimationFrame(() => this.redrawDynoCanvas(null));
    }
    if (isAchievements) {
      this.renderAchievementsList();
    }

    this.cb.onGarageTabChange?.(tab);
  }

  public syncDynoData(
    vehicleId: VehicleId,
    tune: VehicleProTune,
    saveData: GarageSaveData | null,
    dropTestAgeSec: number | null
  ): void {
    this.activeDynoVehicle = vehicleId;
    this.activeDynoTune = tune;
    const levels = saveData?.upgrades?.[vehicleId];
    this.activeDynoUpgrades = levels
      ? computeUpgradeMultipliers(levels)
      : DEFAULT_UPGRADE_MULTIPLIERS;

    const key = `${vehicleId}:${tune.springStiffness}:${tune.damperStrength}:${tune.rideHeight}:${tune.finalDrive}:${tune.tirePressure}:${tune.cogBias}:${levels?.engine ?? 1}:${levels?.suspension ?? 1}:${levels?.tires ?? 1}`;
    if (key !== this.lastDynoKey) {
      this.lastDynoKey = key;
      const spec = VEHICLES[vehicleId];
      const mults = resolveProTuneMultipliers(tune);
      const metrics = computeDynoMetrics(spec, this.activeDynoUpgrades, tune);

      this.dynoKpiTorqueEl.textContent = `${metrics.peakTorqueNm} Nm`;
      this.dynoKpiPowerEl.textContent = `${metrics.peakPowerHp} HP`;
      this.dynoKpiSpeedEl.textContent = `${metrics.topSpeedKmh} km/h`;
      this.dynoKpiClearEl.textContent = `${metrics.clearanceMm} mm`;

      for (const meta of TUNE_SLIDER_META) {
        const slider = this.dynoSliders.get(meta.key);
        const valEl = this.dynoSliderVals.get(meta.key);
        if (slider && document.activeElement !== slider) {
          slider.value = String(Math.round(tune[meta.key] * 100));
        }
        if (valEl) {
          valEl.textContent = meta.formatValue(tune[meta.key], mults);
        }
      }

      for (const [pid, btn] of this.dynoPresetBtns.entries()) {
        const active = tune.presetId === pid;
        btn.className = active
          ? 'cursor-pointer px-1.5 py-1.5 rounded-lg border border-amber-400 bg-amber-500/25 text-[9.5px] font-black uppercase tracking-wide text-amber-200 truncate transition'
          : 'cursor-pointer px-1.5 py-1.5 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 text-[9.5px] font-extrabold uppercase tracking-wide text-slate-200 truncate transition';
      }
      this.dynoCustomBadgeEl.classList.toggle('hidden', tune.presetId !== 'custom');
      if (document.activeElement !== this.dynoCodeInput) {
        this.dynoCodeInput.value = encodeTuneCode(vehicleId, tune);
      }
      this.redrawDynoCanvas(dropTestAgeSec);
    } else if (dropTestAgeSec !== null && this.activeGarageTab === 'dyno') {
      this.redrawDynoCanvas(dropTestAgeSec);
    }
  }

  public redrawDynoCanvas(dropTestAgeSec: number | null): void {
    if (!this.dynoCanvas || this.activeGarageTab !== 'dyno') return;
    drawDynoWorkshopCanvas(
      this.dynoCanvas,
      VEHICLES[this.activeDynoVehicle],
      this.activeDynoUpgrades,
      this.activeDynoTune,
      dropTestAgeSec
    );
  }

  private updateDamageHud(
    snap: VehicleDamageSnapshot | undefined,
    phase: TelemetrySnapshot['phase'],
    coins: number,
    repairCost: number
  ): void {
    const dm: DamageModelId = snap?.model ?? 'arcade';
    if (this.lastDamageModel !== dm) {
      this.lastDamageModel = dm;
      for (const [id, btn] of this.damageModelDrawerBtns.entries()) {
        btn.classList.toggle('hud-option-active', id === dm);
      }
      for (const [id, btn] of this.damageModelDynoBtns.entries()) {
        btn.className =
          id === dm
            ? 'cursor-pointer px-2.5 py-1 rounded border border-emerald-400 bg-emerald-500/25 text-[9.5px] font-black uppercase text-emerald-200'
            : 'cursor-pointer px-2.5 py-1 rounded border border-white/10 bg-white/5 text-[9.5px] font-extrabold uppercase text-slate-200';
      }
    }

    const showCard = dm === 'simulation' && phase === 'playing' && Boolean(snap);
    this.damageHudCardEl.classList.toggle('hidden', !showCard);
    this.damageHudCardEl.classList.toggle('flex', showCard);

    // Quick Pit Repair button inside Dyno Workshop tab
    const showDynoRepair = dm === 'simulation' && repairCost > 0;
    this.dynoRepairBtn.classList.toggle('hidden', !showDynoRepair);
    if (showDynoRepair) {
      const canAfford = coins >= repairCost;
      this.dynoRepairBtn.disabled = !canAfford;
      this.dynoRepairBtn.textContent = `Quick Pit-Stop Repair · ${repairCost} Coins`;
      this.dynoRepairBtn.classList.toggle('opacity-50', !canAfford);
    }

    if (!showCard || !snap) return;

    const colorFor = (hp: number) =>
      hp >= 65
        ? { text: 'text-emerald-300', bar: 'bg-emerald-400' }
        : hp >= 35
          ? { text: 'text-amber-300', bar: 'bg-amber-400' }
          : { text: 'text-rose-400', bar: 'bg-rose-500' };

    const ov = colorFor(snap.overall);
    this.damageHudOverallEl.textContent = `${snap.overall}%`;
    this.damageHudOverallEl.className = `text-[11px] font-black tabular-nums ${ov.text}`;

    if (snap.pitStopFlashTimer > 0) {
      this.damageHudStatusEl.textContent = 'PIT OK';
      this.damageHudStatusEl.className =
        'text-[8px] font-black tracking-wider uppercase px-1 py-0.5 rounded bg-emerald-500/30 text-emerald-200';
      this.damageHudCardEl.classList.add('border-emerald-400/75');
      this.damageHudCardEl.classList.remove('border-rose-500/70', 'border-white/15');
    } else if (snap.limpActive) {
      this.damageHudStatusEl.textContent = 'LIMP';
      this.damageHudStatusEl.className =
        'text-[8px] font-black tracking-wider uppercase px-1 py-0.5 rounded bg-rose-500/30 text-rose-200 animate-pulse';
      this.damageHudCardEl.classList.add('border-rose-500/70');
      this.damageHudCardEl.classList.remove('border-emerald-400/75', 'border-white/15');
    } else {
      this.damageHudStatusEl.className = 'hidden';
      this.damageHudCardEl.classList.add('border-white/15');
      this.damageHudCardEl.classList.remove('border-emerald-400/75', 'border-rose-500/70');
    }

    (['engine', 'suspension', 'tires', 'chassis'] as const).forEach((sub) => {
      const hp = snap[sub];
      const c = colorFor(hp);
      const valEl = this.damageHudVals.get(sub);
      const barEl = this.damageHudBars.get(sub);
      const rowEl = this.damageHudRows.get(sub);
      if (valEl) {
        valEl.textContent = String(hp);
        valEl.className = `tabular-nums ${c.text}`;
      }
      if (barEl) {
        barEl.style.width = `${Math.max(0, Math.min(100, hp))}%`;
        barEl.className = `h-full ${c.bar} transition-all`;
      }
      if (rowEl) {
        const hit = snap.lastHitSubsystem === sub && snap.lastHitTimer > 0;
        rowEl.classList.toggle('bg-rose-500/25', hit);
      }
    });

    const showFieldBtn = repairCost > 0 && snap.overall <= 85;
    this.damageHudRepairBtn.classList.toggle('hidden', !showFieldBtn);
    if (showFieldBtn) {
      const canAfford = coins >= repairCost;
      this.damageHudRepairBtn.textContent = canAfford
        ? `Pit Repair [F] · ${repairCost}c`
        : `Need ${repairCost}c [F]`;
      this.damageHudRepairBtn.classList.toggle('opacity-55', !canAfford);
    }
  }

  public syncAchievements(
    list: Array<{ def: AchievementDef; item: AchievementProgressItem }>
  ): void {
    this.lastAchievements = list;
    this.renderAchievementsList();
  }

  private renderAchievementsList(): void {
    const unlockedCount = this.lastAchievements.filter((a) => a.item.unlocked).length;
    this.achievementsSummaryEl.textContent = `${unlockedCount} / ${this.lastAchievements.length} UNLOCKED`;

    for (const [f, btn] of this.achievementFilterBtns.entries()) {
      const active = f === this.achievementFilter;
      btn.className = active
        ? 'cursor-pointer px-2 py-1 rounded text-[10px] font-bold uppercase bg-amber-500 text-slate-950'
        : 'cursor-pointer px-2 py-1 rounded text-[10px] font-bold uppercase bg-white/5 text-slate-300';
    }

    const filtered = this.lastAchievements.filter((a) => {
      if (this.achievementFilter === 'unlocked') return a.item.unlocked;
      if (this.achievementFilter === 'locked') return !a.item.unlocked;
      return true;
    });

    this.achievementsListEl.innerHTML = '';
    for (const { def, item } of filtered) {
      const pct = Math.max(0, Math.min(100, Math.round((item.progress / def.target) * 100)));
      const card = document.createElement('div');
      card.className = `rounded-xl border p-2.5 flex flex-col gap-1.5 ${
        item.unlocked
          ? 'bg-emerald-500/10 border-emerald-400/40'
          : 'bg-white/5 border-white/10'
      }`;
      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${def.badgeColor};opacity:${item.unlocked ? 1 : 0.35}"></span>
            <span class="text-xs font-extrabold text-white truncate">${def.title}</span>
          </div>
          <span class="text-[10px] font-black uppercase tracking-wider shrink-0 ${
            item.unlocked ? 'text-emerald-300' : 'text-slate-400'
          }">${item.unlocked ? 'UNLOCKED' : `${pct}%`}</span>
        </div>
        <div class="text-[11px] text-slate-300 leading-snug">${def.description}</div>
        <div class="h-1 rounded-full bg-slate-900 overflow-hidden">
          <div class="h-full transition-all" style="width:${pct}%;background:${def.badgeColor}"></div>
        </div>
      `;
      this.achievementsListEl.appendChild(card);
    }
  }

  public syncLiveryData(livery: VehicleLivery): void {
    this.lastLiveryData = { ...livery };
    const bodyHex = livery.bodyColor.toLowerCase();
    for (const [hex, btn] of this.paintSwatchBtns.entries()) {
      const active = hex === bodyHex;
      btn.classList.toggle('border-white', active);
      btn.classList.toggle('ring-2', active);
      btn.classList.toggle('ring-amber-400', active);
      btn.classList.toggle('border-white/20', !active);
    }
    for (const [fid, btn] of this.paintFinishBtns.entries()) {
      btn.classList.toggle('hud-option-active', fid === livery.paintFinish);
    }
    for (const [rid, btn] of this.rimFinishBtns.entries()) {
      btn.classList.toggle('hud-option-active', rid === livery.rimFinish);
    }
    for (const [hid, btn] of this.headlightTintBtns.entries()) {
      btn.classList.toggle('hud-option-active', hid === livery.headlightTint);
    }

    this.underglowToggleBtn.textContent = livery.underglowEnabled ? 'ON' : 'OFF';
    this.underglowToggleBtn.classList.toggle('bg-cyan-500', livery.underglowEnabled);
    this.underglowToggleBtn.classList.toggle('text-slate-950', livery.underglowEnabled);
    this.underglowToggleBtn.classList.toggle('bg-slate-800', !livery.underglowEnabled);
    this.underglowToggleBtn.classList.toggle('text-slate-300', !livery.underglowEnabled);

    const ugHex = livery.underglowColor.toLowerCase();
    for (const [hex, btn] of this.underglowSwatchBtns.entries()) {
      const active = livery.underglowEnabled && hex === ugHex;
      btn.classList.toggle('border-white', active);
      btn.classList.toggle('ring-2', active);
      btn.classList.toggle('ring-cyan-400', active);
      btn.classList.toggle('border-white/20', !active);
    }
  }

  public syncGarageData(save: GarageSaveData, activeVehicle: VehicleId): void {
    this.lastSaveData = save;
    this.garageCoinsEl.textContent = `${save.coins}`;
    this.garageBestSummaryEl.textContent = `Alpine ${save.bestByBiome.alpine}m · Volcanic ${save.bestByBiome.volcanic}m · Aurora ${save.bestByBiome.aurora}m · Cyber ${save.bestByBiome['cyber-canyon']}m · Monsoon ${save.bestByBiome.monsoon}m`;

    for (const [id, btn] of this.garageVehicleBtns.entries()) {
      btn.classList.toggle('hud-option-active', id === activeVehicle);
    }

    const upgrades = save.upgrades[activeVehicle];
    const bars = computeVehicleStatBars(activeVehicle, upgrades);
    const barMap: Record<string, number> = {
      power: bars.power,
      suspension: bars.suspension,
      traction: bars.traction,
      turboTank: bars.turboTank,
    };
    for (const [k, pct] of Object.entries(barMap)) {
      const fill = this.garageStatFills.get(k);
      const val = this.garageStatVals.get(k);
      if (fill) fill.style.width = `${pct}%`;
      if (val) val.textContent = `${pct}`;
    }

    for (const def of UPGRADE_DEFINITIONS) {
      const lv = upgrades[def.key];
      const cost = getUpgradeCost(def.key, lv);
      const lvEl = this.garageUpgradeLevels.get(def.key);
      const btnEl = this.garageUpgradeBtns.get(def.key);
      if (lvEl) {
        lvEl.textContent = `Lv. ${lv}/${MAX_UPGRADE_LEVEL}`;
      }
      if (btnEl) {
        if (cost === null) {
          btnEl.textContent = 'MAXED';
          btnEl.disabled = true;
        } else {
          btnEl.textContent = `Upgrade · ${cost}`;
          btnEl.disabled = save.coins < cost;
        }
      }
    }
  }

  public update(t: TelemetrySnapshot, saveData?: GarageSaveData, liveryData?: VehicleLivery): void {
    if (
      this.lastPhase !== t.phase ||
      this.lastPhotoMode !== t.photoMode ||
      this.lastGarageOpen !== t.garageOpen ||
      document.body.dataset.replayActive !== String(t.replayActive)
    ) {
      this.lastPhase = t.phase;
      this.lastPhotoMode = t.photoMode;
      if (this.lastGarageOpen !== t.garageOpen) {
        this.disarmResetConfirm();
      }
      this.lastGarageOpen = t.garageOpen;
      document.body.dataset.state = t.phase;
      document.body.dataset.garageOpen = String(t.garageOpen);
      document.body.dataset.replayActive = String(t.replayActive);

      const blockMainOverlays = t.photoMode || t.replayActive;

      this.titleOverlay.classList.toggle('hidden', t.phase !== 'title' || blockMainOverlays);
      this.titleOverlay.classList.toggle('flex', t.phase === 'title' && !blockMainOverlays);

      const showPlayHud = t.phase === 'playing' && !blockMainOverlays && !t.garageOpen;
      this.playOverlay.classList.toggle('hidden', !showPlayHud);
      this.playOverlay.classList.toggle('flex', showPlayHud);

      this.garageModal.classList.toggle('hidden', !t.garageOpen || t.phase !== 'playing' || blockMainOverlays);
      this.garageModal.classList.toggle('flex', t.garageOpen && t.phase === 'playing' && !blockMainOverlays);

      this.pauseModal.classList.toggle('hidden', t.phase !== 'paused' || blockMainOverlays);
      this.pauseModal.classList.toggle('flex', t.phase === 'paused' && !blockMainOverlays);

      this.gameOverModal.classList.toggle('hidden', t.phase !== 'gameover' || blockMainOverlays);
      this.gameOverModal.classList.toggle('flex', t.phase === 'gameover' && !blockMainOverlays);

      if (t.phase === 'gameover') {
        const sprintWin = t.gameMode === 'time-attack' && t.sprintFinished;
        this.goReasonEl.textContent = sprintWin
          ? '1,000M SPRINT COMPLETE'
          : t.gameOverReason === 'fuel'
          ? 'Out of Fuel'
          : 'Chassis Wrecked';
        this.goTitleEl.textContent = sprintWin
          ? 'Finish Arch Crossed'
          : t.gameOverReason === 'fuel'
          ? 'Tank Empty'
          : 'Heavy Rollover';
        this.goDistEl.textContent = `${Math.round(t.distance)}m`;
        this.goBestEl.textContent = `${Math.round(t.bestDistance)}m`;
        this.goCoinsEl.textContent = `+${Math.round(t.runCoins)} (${Math.round(t.coins)})`;
        this.goSpeedEl.textContent = `${Math.round(t.peakSpeedKmh)} km/h`;
        this.goAirEl.textContent = `${t.bestAirTime.toFixed(1)}s`;
        this.goAutoRestartNote.classList.toggle('hidden', !(t.autoplay && t.autoRestart));

        if (sprintWin) {
          const medalLabel: Record<MedalTier, string> = {
            platinum: 'APEX PLATINUM',
            gold: 'GOLD MEDAL',
            silver: 'SILVER MEDAL',
            bronze: 'BRONZE MEDAL',
            none: 'FINISHED',
          };
          this.goSprintCard.classList.remove('hidden');
          this.goSprintMedalEl.textContent = medalLabel[t.sprintMedal];
          this.goSprintTimeEl.textContent = `${t.sprintElapsedSec.toFixed(2)}s`;
          this.goSprintSplitsEl.innerHTML = t.sprintSplits
            .map(
              (s) =>
                `<div class="rounded bg-white/5 px-1.5 py-1 text-center"><div class="text-slate-400">${s.gateMeters}m</div><div class="text-white">${s.elapsedSec.toFixed(1)}s</div></div>`
            )
            .join('');
        } else {
          this.goSprintCard.classList.add('hidden');
        }

        if (t.packSummary.totalCars > 1) {
          const rowsHtml = t.packSummary.standings
            .map((s) => {
              const gapLabel =
                s.rank === 1
                  ? '<span class="text-amber-300 font-black">LEAD</span>'
                  : s.finishTimeSec !== null
                  ? `${s.finishTimeSec.toFixed(2)}s`
                  : `-${Math.round(s.gapMeters)}m`;
              return `
                <div class="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs ${s.isPlayer ? 'bg-cyan-500/15 border border-cyan-400/35 text-white font-bold' : 'bg-white/5 text-slate-200'}">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-5 font-black text-amber-300">#${s.rank}</span>
                    <span class="w-2 h-3.5 rounded-sm shrink-0" style="background:${s.colorHex}"></span>
                    <span class="truncate">${s.name}</span>
                    <span class="text-[10px] text-slate-400 truncate hidden sm:inline">${s.vehicleName}</span>
                  </div>
                  <div class="flex items-center gap-3 tabular-nums shrink-0 text-[11px]">
                    <span>${gapLabel}</span>
                    <span class="text-emerald-300">${s.overtakes} pass${s.overtakes === 1 ? '' : 'es'}</span>
                  </div>
                </div>
              `;
            })
            .join('');

          const breakdownRows = t.packSummary.standings
            .map(
              (s) => `
              <div class="grid grid-cols-5 text-[11px] py-0.5 tabular-nums ${s.isPlayer ? 'text-cyan-200 font-bold' : 'text-slate-300'}">
                <span class="truncate">${s.name}</span>
                <span class="text-right">${Math.round(s.peakSpeedKmh)}</span>
                <span class="text-right">${s.airTimeTotal.toFixed(1)}s</span>
                <span class="text-right">${s.bridgesCrossed}</span>
                <span class="text-right">${s.overtakes}</span>
              </div>`
            )
            .join('');

          this.goPackSummaryEl.innerHTML = `
            <div class="rounded-xl bg-white/5 border border-white/10 p-3 flex flex-col gap-1.5">
              <div class="text-[10px] font-extrabold tracking-[0.18em] uppercase text-cyan-300 mb-0.5">Pack Finish Standings</div>
              ${rowsHtml}
            </div>
            <div class="rounded-xl bg-slate-900/75 border border-white/10 p-3">
              <div class="text-[10px] font-extrabold uppercase tracking-[0.18em] text-amber-300 mb-2">4-Car Telemetry Breakdown</div>
              <div class="grid grid-cols-5 text-[10px] font-bold uppercase text-slate-400 border-b border-white/10 pb-1 mb-1">
                <span>Driver</span>
                <span class="text-right">Peak</span>
                <span class="text-right">Air</span>
                <span class="text-right">Bridges</span>
                <span class="text-right">Passes</span>
              </div>
              ${breakdownRows}
            </div>
          `;
          this.goPackSummaryEl.classList.remove('hidden');
          this.goPackSummaryEl.classList.add('flex');
        } else {
          this.goPackSummaryEl.classList.add('hidden');
          this.goPackSummaryEl.classList.remove('flex');
        }
      }
    }

    // Telemetry numbers (integer rounded tabular-nums)
    this.distEl.innerHTML = `${Math.round(t.distance)}<span class="text-sm font-bold text-amber-400 ml-0.5">m</span>`;
    this.bestEl.textContent = `${Math.round(t.bestDistance)}m`;
    this.coinsEl.textContent = `${Math.round(t.coins)}`;

    if (t.ghostActive && t.ghostDeltaMeters !== null && t.phase === 'playing') {
      const ahead = t.ghostDeltaMeters >= 0;
      const sign = ahead ? '+' : '-';
      this.ghostDeltaEl.textContent = `GHOST ${sign}${Math.abs(t.ghostDeltaMeters).toFixed(1)}m`;
      this.ghostDeltaEl.classList.remove('hidden');
      this.ghostDeltaEl.classList.toggle('text-emerald-300', ahead);
      this.ghostDeltaEl.classList.toggle('border-emerald-400/45', ahead);
      this.ghostDeltaEl.classList.toggle('text-amber-300', !ahead);
      this.ghostDeltaEl.classList.toggle('border-amber-400/45', !ahead);
    } else {
      this.ghostDeltaEl.classList.add('hidden');
    }

    // Eco-Fuel readout
    if (t.gameMode === 'eco-fuel' && t.phase === 'playing') {
      this.ecoHudEl.textContent = `ECO ${t.ecoEfficiencyMPerPct.toFixed(1)} m/%`;
      this.ecoHudEl.classList.remove('hidden');
    } else {
      this.ecoHudEl.classList.add('hidden');
    }

    // Time Attack Stopwatch & Splits HUD
    if (t.gameMode === 'time-attack' && t.phase === 'playing') {
      this.sprintHudEl.classList.remove('hidden');
      this.sprintHudEl.classList.add('flex');
      const mins = Math.floor(t.sprintElapsedSec / 60);
      const secs = (t.sprintElapsedSec % 60).toFixed(2).padStart(5, '0');
      this.sprintClockEl.textContent = `${String(mins).padStart(2, '0')}:${secs}`;
      const pct = Math.max(0, Math.min(100, (t.distance / 1000) * 100));
      this.sprintProgressFillEl.style.width = `${pct.toFixed(1)}%`;
      const lastSplit = t.sprintSplits[t.sprintSplits.length - 1];
      if (lastSplit) {
        const deltaStr =
          lastSplit.deltaSec !== null
            ? `${lastSplit.deltaSec >= 0 ? '+' : ''}${lastSplit.deltaSec.toFixed(2)}s`
            : `${lastSplit.elapsedSec.toFixed(2)}s`;
        this.sprintSplitDeltaEl.textContent = `${lastSplit.gateMeters}m SPLIT: ${deltaStr}`;
      } else {
        this.sprintSplitDeltaEl.textContent = 'NEXT SPLIT: 250m';
      }
    } else {
      this.sprintHudEl.classList.add('hidden');
      this.sprintHudEl.classList.remove('flex');
    }

    // Combo Ring & Stunt Feed
    if (t.combo.active && t.phase === 'playing') {
      this.comboWidgetEl.classList.remove('hidden');
      this.comboWidgetEl.classList.add('flex');
      const frac = Math.max(0, Math.min(1, t.combo.timer / Math.max(0.1, t.combo.maxTimer)));
      this.comboRingEl.style.strokeDashoffset = `${113.1 * (1 - frac)}`;
      this.comboMultEl.textContent = `×${t.combo.multiplier}${
        t.combo.multiplier >= t.combo.maxMultiplier ? '!' : ''
      }`;
      this.comboCoinsEl.textContent = `+${Math.round(t.combo.bankCoins)}`;
      this.comboFeedEl.textContent = t.combo.recentStunts[0]?.label ?? 'STUNT CHAIN';
    } else {
      this.comboWidgetEl.classList.add('hidden');
      this.comboWidgetEl.classList.remove('flex');
    }

    // Combo bank/shatter or legacy combo banner
    const bannerText =
      t.combo.lastBankAge < 2.1 && t.combo.lastBankBanner
        ? t.combo.lastBankBanner
        : t.lastComboAge < 1.8 && t.lastComboText
        ? t.lastComboText
        : '';
    if (bannerText) {
      this.comboEl.textContent = bannerText;
      this.comboEl.classList.remove('hidden');
      const shattered = bannerText.includes('SHATTERED');
      this.comboEl.classList.toggle('text-rose-300', shattered);
      this.comboEl.classList.toggle('border-rose-400/50', shattered);
      this.comboEl.classList.toggle('text-amber-300', !shattered);
    } else {
      this.comboEl.classList.add('hidden');
    }

    // Sequential Achievement / Mode Toast Banner
    if (t.activeToast) {
      this.toastBannerEl.classList.remove('hidden');
      this.toastBannerEl.classList.add('flex');
      this.toastTitleEl.textContent = t.activeToast.title;
      this.toastSubEl.textContent = t.activeToast.subtitle;
    } else {
      this.toastBannerEl.classList.add('hidden');
      this.toastBannerEl.classList.remove('flex');
    }

    // Speedometer arc (max 145 km/h with engine upgrades/nitro)
    const speedInt = Math.round(t.speedKmh);
    this.speedEl.textContent = `${speedInt}`;
    const speedFrac = Math.min(1, t.speedKmh / 145);
    this.speedArcEl.style.strokeDashoffset = `${142 * (1 - speedFrac)}`;

    // Fuel bar
    const fuelPct = Math.max(0, Math.min(100, Math.round(t.fuel)));
    this.fuelFillEl.style.width = `${fuelPct}%`;
    this.fuelTextEl.textContent = `${fuelPct}%`;
    if (fuelPct < 22) {
      this.fuelFillEl.className = 'h-full bg-rose-500 transition-colors';
      this.fuelTextEl.className = 'tabular-nums text-rose-400';
    } else if (fuelPct < 45) {
      this.fuelFillEl.className = 'h-full bg-amber-400 transition-colors';
      this.fuelTextEl.className = 'tabular-nums text-amber-300';
    } else {
      this.fuelFillEl.className = 'h-full bg-emerald-400 transition-colors';
      this.fuelTextEl.className = 'tabular-nums text-emerald-400';
    }

    // Nitro gauge bar
    const nitroPct = Math.max(0, Math.min(100, Math.round(t.nitro)));
    this.nitroFillEl.style.width = `${nitroPct}%`;
    this.nitroTextEl.textContent = t.nitroActive ? 'BOOST!' : `${nitroPct}%`;
    this.nitroFillEl.className = t.nitroActive
      ? 'h-full bg-sky-200 transition-colors'
      : 'h-full bg-cyan-400 transition-colors';
    this.nitroTextEl.className = t.nitroActive
      ? 'tabular-nums text-sky-200 font-black'
      : 'tabular-nums text-cyan-300';

    // Autoplay pill & AI state badge
    this.aiBadgeEl.textContent = t.autoplay ? t.aiState : 'MANUAL';
    this.autoplayBtn.classList.toggle('border-cyan-400/70', t.autoplay);
    this.autoplayBtn.classList.toggle('bg-cyan-950/75', t.autoplay);
    if (!t.autoplay) {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-slate-800 text-[10px] font-bold tracking-widest text-slate-300';
    } else if (t.aiState === 'TIP RECOVERY' || t.aiState === 'BOULDER EVADE') {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-rose-500 text-[10px] font-extrabold tracking-widest text-white';
    } else if (t.aiState.startsWith('RUN-UP BACKUP') || t.aiState === 'BRIDGE SPRINT') {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-amber-400 text-[10px] font-extrabold tracking-widest text-slate-950';
    } else if (t.aiState === 'ICE FEATHER') {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-sky-300 text-[10px] font-extrabold tracking-widest text-slate-950';
    } else if (t.aiState === 'MOMENTUM CHARGE' || t.aiState === 'FULL SEND') {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-emerald-400 text-[10px] font-extrabold tracking-widest text-slate-950';
    } else {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-cyan-400 text-[10px] font-extrabold tracking-widest text-slate-950';
    }

    // Wind Gust Chevron & Rockslide Ahead Pill
    if (t.phase === 'playing' && t.windSpeedMs >= 2.0 && t.windDirection !== 0) {
      const kSpeed = Math.round(t.windSpeedMs);
      this.windBadgeEl.textContent =
        t.windDirection < 0 ? `← HEADWIND ${kSpeed} m/s` : `TAILWIND ${kSpeed} m/s →`;
      this.windBadgeEl.classList.remove('hidden');
      this.windBadgeEl.classList.toggle('text-amber-200', t.windDirection < 0);
      this.windBadgeEl.classList.toggle('border-amber-400/50', t.windDirection < 0);
      this.windBadgeEl.classList.toggle('text-cyan-200', t.windDirection > 0);
      this.windBadgeEl.classList.toggle('border-cyan-400/40', t.windDirection > 0);
    } else {
      this.windBadgeEl.classList.add('hidden');
    }

    const showRockslide = t.phase === 'playing' && t.rockslideWarningActive;
    this.rockslideWarnEl.classList.toggle('hidden', !showRockslide);

    // Camera Mode label & Director / Slow-Mo indicator
    const camLabels: Record<CameraMode, string> = {
      action: '2.5D Action',
      chase: 'Cinematic Chase',
      side: 'Classic Side',
      director: 'Auto-Director',
    };
    this.cameraBtn.textContent = camLabels[t.cameraMode];
    this.cameraBtn.classList.toggle('border-cyan-400/50', t.cameraMode === 'director');

    if (t.slowMoActive) {
      this.directorTagEl.textContent = 'BIG-AIR SLOW-MO 0.42×';
      this.directorTagEl.classList.remove('hidden');
    } else if (t.cameraMode === 'director' && t.directorShotName) {
      this.directorTagEl.textContent = `CAM: ${t.directorShotName}`;
      this.directorTagEl.classList.remove('hidden');
    } else {
      this.directorTagEl.classList.add('hidden');
    }

    // Weather Mode 3-way toggle label
    const wm = t.hazardConfig.weatherMode;
    const isStormActive = wm !== 'clear';
    if (wm === 'clear') {
      this.weatherBtn.textContent = 'Weather: Clear';
    } else if (wm === 'storm-lock') {
      this.weatherBtn.textContent = 'Weather: Storm Lock';
    } else {
      const stageShort =
        t.stormStage === 'overcast'
          ? ' · Overcast'
          : t.stormStage === 'peak-storm'
            ? ' · Storm'
            : t.stormStage === 'sunbreak'
              ? ' · Sunbreak'
              : '';
      this.weatherBtn.textContent = `Weather: Fronts${stageShort}`;
    }
    this.weatherBtn.classList.toggle('text-cyan-200', isStormActive);
    this.weatherBtn.classList.toggle('text-slate-300', !isStormActive);
    this.weatherBtn.classList.toggle('border-cyan-400/45', isStormActive);

    this.garageBtn.classList.toggle('hud-option-active', t.garageOpen);
    this.telemetryBtn.classList.toggle('border-cyan-400/60', t.proTelemetryOpen);
    this.telemetryBtn.classList.toggle('text-cyan-300', t.proTelemetryOpen);
    this.telemetryBtn.classList.toggle('bg-cyan-950/75', t.proTelemetryOpen);

    // Mute state
    this.muteBtn.classList.toggle('text-rose-400', t.muted);
    this.muteBtn.classList.toggle('border-rose-400/50', t.muted);

    // Ghost, Slow-Mo & Auto-Restart toggles
    this.ghostToggleBtn.textContent = t.ghostEnabled ? 'ON' : 'OFF';
    this.ghostToggleBtn.classList.toggle('bg-cyan-500', t.ghostEnabled);
    this.ghostToggleBtn.classList.toggle('text-slate-950', t.ghostEnabled);
    this.ghostToggleBtn.classList.toggle('bg-slate-800', !t.ghostEnabled);
    this.ghostToggleBtn.classList.toggle('text-slate-300', !t.ghostEnabled);

    this.slowMoToggleBtn.textContent = t.slowMoEnabled ? 'ON' : 'OFF';
    this.slowMoToggleBtn.classList.toggle('bg-cyan-500', t.slowMoEnabled);
    this.slowMoToggleBtn.classList.toggle('text-slate-950', t.slowMoEnabled);
    this.slowMoToggleBtn.classList.toggle('bg-slate-800', !t.slowMoEnabled);
    this.slowMoToggleBtn.classList.toggle('text-slate-300', !t.slowMoEnabled);

    this.autoRestartToggleBtn.textContent = t.autoRestart ? 'ON' : 'OFF';
    this.autoRestartToggleBtn.classList.toggle('bg-cyan-500', t.autoRestart);
    this.autoRestartToggleBtn.classList.toggle('text-slate-950', t.autoRestart);

    // Autoplay personality pill & AI Style buttons
    const showAiStyle = t.autoplay && t.phase === 'playing';
    this.aiStyleGroupEl.classList.toggle('hidden', !showAiStyle);
    this.aiStyleGroupEl.classList.toggle('flex', showAiStyle);
    if (this.lastAiPersonality !== t.aiPersonality) {
      this.lastAiPersonality = t.aiPersonality;
      for (const [pid, btn] of this.aiStyleBtns.entries()) {
        btn.classList.toggle('hud-option-active', pid === t.aiPersonality);
      }
    }

    // Time of Day label
    this.todStatusEl.textContent = t.timeOfDayLabel;

    // Perf & GPU Memory readout
    this.perfEl.textContent = `${t.renderWidth}×${t.renderHeight} • ${Math.round(t.fps)} FPS`;
    this.gpuMemEl.classList.toggle('hidden', !t.showGpuMemory);
    if (t.showGpuMemory) {
      const m = t.gpuMemory;
      this.gpuMemEl.textContent = `GEO ${m.geometries} · TEX ${m.textures} · CALLS ${m.calls} · TRIS ${m.triangles}`;
    }

    // Diagnostics & Benchmark drawer buttons
    this.skipIntroToggleBtn.textContent = t.skipIntroScreen ? 'ON' : 'OFF';
    this.skipIntroToggleBtn.classList.toggle('bg-cyan-500', t.skipIntroScreen);
    this.skipIntroToggleBtn.classList.toggle('text-slate-950', t.skipIntroScreen);
    this.skipIntroToggleBtn.classList.toggle('bg-slate-800', !t.skipIntroScreen);
    this.skipIntroToggleBtn.classList.toggle('text-slate-300', !t.skipIntroScreen);

    this.gpuMemToggleBtn.textContent = t.showGpuMemory ? 'ON' : 'OFF';
    this.gpuMemToggleBtn.classList.toggle('bg-cyan-500', t.showGpuMemory);
    this.gpuMemToggleBtn.classList.toggle('text-slate-950', t.showGpuMemory);
    this.gpuMemToggleBtn.classList.toggle('bg-slate-800', !t.showGpuMemory);
    this.gpuMemToggleBtn.classList.toggle('text-slate-300', !t.showGpuMemory);

    this.startBenchmarkBtn.disabled = t.benchmarkRunning;
    this.startBenchmarkBtn.textContent = t.benchmarkRunning ? 'Running 60s…' : 'Run 60s Benchmark';

    if (this.titleSkipIntroCheckbox.checked !== t.skipIntroScreen) {
      this.titleSkipIntroCheckbox.checked = t.skipIntroScreen;
    }

    // Pack Race drawer sync
    const packNoticeVisible = t.gameMode === 'eco-fuel' || t.benchmarkRunning;
    this.packEcoNoticeEl.classList.toggle('hidden', !packNoticeVisible);
    const packKey = `${t.packConfig.rivalCount}|${t.packConfig.collisionMode}|${t.packConfig.pacingMode}|${t.packConfig.showRivalTags}`;
    if (this.lastPackConfigKey !== packKey) {
      this.lastPackConfigKey = packKey;
      for (const [cnt, btn] of this.packRivalsBtns.entries()) {
        btn.classList.toggle('hud-option-active', cnt === t.packConfig.rivalCount);
      }
      for (const [cm, btn] of this.packCollisionBtns.entries()) {
        btn.classList.toggle('hud-option-active', cm === t.packConfig.collisionMode);
      }
      for (const [pm, btn] of this.packPacingBtns.entries()) {
        btn.classList.toggle('hud-option-active', pm === t.packConfig.pacingMode);
      }
      this.packTagsBtn.dataset.active = String(t.packConfig.showRivalTags);
      this.packTagsBtn.textContent = t.packConfig.showRivalTags ? 'ON' : 'OFF';
      this.packTagsBtn.classList.toggle('bg-cyan-500', t.packConfig.showRivalTags);
      this.packTagsBtn.classList.toggle('text-slate-950', t.packConfig.showRivalTags);
      this.packTagsBtn.classList.toggle('bg-slate-800', !t.packConfig.showRivalTags);
      this.packTagsBtn.classList.toggle('text-slate-300', !t.packConfig.showRivalTags);
    }

    // Hazards & Storms drawer sync
    const hazardKey = `${t.hazardConfig.intensity}|${t.hazardConfig.weatherMode}|${t.hazardConfig.photosensitivitySafe}`;
    if (this.lastHazardConfigKey !== hazardKey) {
      this.lastHazardConfigKey = hazardKey;
      for (const [hi, btn] of this.hazardIntensityBtns.entries()) {
        btn.classList.toggle('hud-option-active', hi === t.hazardConfig.intensity);
      }
      for (const [wmId, btn] of this.hazardWeatherBtns.entries()) {
        btn.classList.toggle('hud-option-active', wmId === t.hazardConfig.weatherMode);
      }
      this.hazardSafeToggleBtn.dataset.active = String(t.hazardConfig.photosensitivitySafe);
      this.hazardSafeToggleBtn.textContent = t.hazardConfig.photosensitivitySafe ? 'ON' : 'OFF';
      this.hazardSafeToggleBtn.classList.toggle('bg-cyan-500', t.hazardConfig.photosensitivitySafe);
      this.hazardSafeToggleBtn.classList.toggle('text-slate-950', t.hazardConfig.photosensitivitySafe);
      this.hazardSafeToggleBtn.classList.toggle('bg-slate-800', !t.hazardConfig.photosensitivitySafe);
      this.hazardSafeToggleBtn.classList.toggle('text-slate-300', !t.hazardConfig.photosensitivitySafe);
    }

    // CAS & Audio Mixer sync
    this.casToggleBtn.textContent = t.casEnabled ? 'ON' : 'OFF';
    this.casToggleBtn.classList.toggle('bg-cyan-500', t.casEnabled);
    this.casToggleBtn.classList.toggle('text-slate-950', t.casEnabled);
    this.casToggleBtn.classList.toggle('bg-slate-800', !t.casEnabled);
    this.casToggleBtn.classList.toggle('text-slate-300', !t.casEnabled);

    if (document.activeElement !== this.seedInput && this.lastSeed !== t.seedCode) {
      this.lastSeed = t.seedCode;
      this.seedInput.value = t.seedCode;
    }

    if (document.activeElement !== this.audioMasterSlider) {
      const mPct = Math.round(t.audioMixer.master * 100);
      this.audioMasterSlider.value = String(mPct);
      this.audioMasterVal.textContent = `${mPct}%`;
    }
    if (document.activeElement !== this.audioSfxSlider) {
      const sPct = Math.round(t.audioMixer.sfx * 100);
      this.audioSfxSlider.value = String(sPct);
      this.audioSfxVal.textContent = `${sPct}%`;
    }
    if (document.activeElement !== this.audioAmbientSlider) {
      const aPct = Math.round(t.audioMixer.ambient * 100);
      this.audioAmbientSlider.value = String(aPct);
      this.audioAmbientVal.textContent = `${aPct}%`;
    }

    // Garage Wash button label
    const wearPct = Math.round(t.wearLevel * 100);
    this.garageWashBtn.textContent = `Wash · ${wearPct}%`;

    // Sync Garage UI when open or data changed
    if (saveData && (t.garageOpen || this.lastSaveData === null)) {
      this.syncGarageData(saveData, t.vehicleId);
    }
    if (liveryData && (t.garageOpen || this.lastLiveryData === null)) {
      this.syncLiveryData(liveryData);
    }

    // Highlight active drawer & title choices only when changed
    if (this.lastMode !== t.gameMode) {
      this.lastMode = t.gameMode;
      for (const [m, btn] of this.modeBtns.entries()) {
        btn.classList.toggle('hud-option-active', m === t.gameMode);
      }
    }
    if (this.lastVehicle !== t.vehicleId) {
      this.lastVehicle = t.vehicleId;
      for (const [id, btn] of this.vehicleBtns.entries()) {
        btn.classList.toggle('hud-option-active', id === t.vehicleId);
      }
      for (const [id, btn] of this.titleVehicleBtns.entries()) {
        btn.classList.toggle('hud-option-active', id === t.vehicleId);
      }
      if (saveData) this.syncGarageData(saveData, t.vehicleId);
      if (liveryData) this.syncLiveryData(liveryData);
    }
    if (this.lastBiome !== t.biomeId) {
      this.lastBiome = t.biomeId;
      for (const [id, btn] of this.biomeBtns.entries()) {
        btn.classList.toggle('hud-option-active', id === t.biomeId);
      }
      for (const [id, btn] of this.titleBiomeBtns.entries()) {
        btn.classList.toggle('hud-option-active', id === t.biomeId);
      }
    }
    if (this.lastTodMode !== t.timeOfDayMode) {
      this.lastTodMode = t.timeOfDayMode;
      for (const [m, btn] of this.todBtns.entries()) {
        btn.classList.toggle('hud-option-active', m === t.timeOfDayMode);
      }
    }
    if (this.lastPreset !== t.graphicsPreset) {
      this.lastPreset = t.graphicsPreset;
      for (const [id, btn] of this.presetBtns.entries()) {
        btn.classList.toggle('hud-option-active', id === t.graphicsPreset);
      }
    }
    if (this.lastScale !== t.resolutionScale) {
      this.lastScale = t.resolutionScale;
      for (const [sc, btn] of this.scaleBtns.entries()) {
        btn.classList.toggle('hud-option-active', sc === t.resolutionScale);
      }
    }

    // Active custom track banner
    if (t.activeCustomTrackName) {
      const goalTxt = t.activeCustomTrackGoalX ? ` · ${Math.round(t.activeCustomTrackGoalX)}m` : '';
      this.customTrackNameEl.textContent = `${t.activeCustomTrackName}${goalTxt}`;
      this.customTrackBannerEl.classList.remove('hidden');
      this.customTrackBannerEl.classList.add('flex');
    } else {
      this.customTrackBannerEl.classList.add('hidden');
      this.customTrackBannerEl.classList.remove('flex');
    }

    // Prompt 14: Mechanical Damage HUD widget & toggles
    this.updateDamageHud(
      t.damageState,
      t.phase,
      t.coins,
      t.activeFieldRepairCost ?? 0
    );
  }
}
