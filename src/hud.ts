import {
  BIOMES,
  BiomeId,
  CameraMode,
  GarageSaveData,
  GraphicsPreset,
  ResolutionScale,
  TelemetrySnapshot,
  TimeOfDayMode,
  UpgradeStatKey,
  VEHICLES,
  VehicleId,
} from './types';
import {
  MAX_UPGRADE_LEVEL,
  UPGRADE_DEFINITIONS,
  computeVehicleStatBars,
  getUpgradeCost,
} from './garage';

export interface HudCallbacks {
  onStart: (withAutoplay: boolean) => void;
  onRestart: () => void;
  onResume: () => void;
  onReturnTitle: () => void;
  onTogglePause: () => void;
  onToggleAutoplay: () => void;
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
  onResetSave: () => void;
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

  private autoRestartToggleBtn!: HTMLButtonElement;
  private slowMoToggleBtn!: HTMLButtonElement;
  private ghostToggleBtn!: HTMLButtonElement;
  private todStatusEl!: HTMLElement;
  private vehicleBtns = new Map<VehicleId, HTMLButtonElement>();
  private biomeBtns = new Map<BiomeId, HTMLButtonElement>();
  private presetBtns = new Map<GraphicsPreset, HTMLButtonElement>();
  private scaleBtns = new Map<ResolutionScale, HTMLButtonElement>();
  private todBtns = new Map<TimeOfDayMode, HTMLButtonElement>();

  // Garage modal dynamic refs
  private garageCoinsEl!: HTMLElement;
  private garageBestSummaryEl!: HTMLElement;
  private garageVehicleBtns = new Map<VehicleId, HTMLButtonElement>();
  private garageStatFills = new Map<string, HTMLElement>();
  private garageStatVals = new Map<string, HTMLElement>();
  private garageUpgradeBtns = new Map<UpgradeStatKey, HTMLButtonElement>();
  private garageUpgradeLevels = new Map<UpgradeStatKey, HTMLElement>();
  private garageResetBtn!: HTMLButtonElement;
  private garageResetCancelBtn!: HTMLButtonElement;

  private lastPhase = '';
  private lastPhotoMode = false;
  private lastGarageOpen = false;
  private lastVehicle: VehicleId | '' = '';
  private lastBiome: BiomeId | '' = '';
  private lastPreset: GraphicsPreset | '' = '';
  private lastScale: ResolutionScale | 0 = 0;
  private lastTodMode: TimeOfDayMode | '' = '';
  private lastSaveData: GarageSaveData | null = null;

  constructor(container: HTMLElement, callbacks: HudCallbacks) {
    this.root = container;
    this.cb = callbacks;
    this.buildDom();
  }

  private buildDom(): void {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-10 pointer-events-none select-none';
    overlay.innerHTML = `
      <!-- TITLE SCREEN -->
      <section data-hud="title" class="fixed inset-0 flex flex-col justify-between p-6 sm:p-10 pointer-events-none">
        <div class="max-w-xl pt-2 sm:pt-4 pointer-events-auto">
          <svg viewBox="0 0 460 112" class="w-[300px] sm:w-[440px] h-auto drop-shadow-[0_8px_24px_rgba(0,0,0,0.75)]" aria-label="APEX RIDGE">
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

          <div class="mt-6 flex flex-wrap items-center gap-3">
            <button data-start="true" type="button" class="cursor-pointer px-7 py-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 font-extrabold tracking-wider text-sm uppercase shadow-[0_10px_28px_rgba(245,158,11,0.38)] transition">
              Drive Now
            </button>
            <button data-action="start-autoplay" type="button" class="cursor-pointer hud-glass px-5 py-3.5 rounded-lg hover:bg-slate-800/90 active:scale-[0.98] text-slate-100 font-bold tracking-wider text-xs uppercase transition">
              Watch Autoplay
            </button>
          </div>
        </div>

        <div class="flex justify-center pb-1">
          <p class="text-[11px] sm:text-xs font-medium tracking-wider uppercase text-slate-200/85 text-stroke">
            D / W / &rarr; Gas &nbsp;&middot;&nbsp; S / &larr; Brake &nbsp;&middot;&nbsp; Shift / Space Nitro &nbsp;&middot;&nbsp; Q / E Lean &nbsp;&middot;&nbsp; A Autoplay &nbsp;&middot;&nbsp; C Camera &nbsp;&middot;&nbsp; G Garage &nbsp;&middot;&nbsp; T Telemetry &nbsp;&middot;&nbsp; V Replay &nbsp;&middot;&nbsp; P Photo
          </p>
        </div>
      </section>

      <!-- PLAYING HUD -->
      <section data-hud="playing" class="fixed inset-0 hidden flex-col justify-between p-3 sm:p-5 pointer-events-none">
        <!-- TOP ROW -->
        <div class="flex items-start justify-between gap-3">
          <!-- TOP LEFT TELEMETRY -->
          <div class="flex flex-col gap-2 pointer-events-auto">
            <div class="hud-glass rounded-xl px-4 py-2.5 flex items-center gap-5">
              <div>
                <div class="text-[10px] font-bold tracking-[0.18em] text-slate-400 uppercase">Distance</div>
                <div data-el="dist" class="text-2xl sm:text-3xl font-black tracking-tight tabular-nums text-white leading-none mt-0.5">0<span class="text-sm font-bold text-amber-400 ml-0.5">m</span></div>
              </div>
              <div class="h-8 w-px bg-white/12"></div>
              <div>
                <div class="text-[10px] font-bold tracking-[0.18em] text-slate-400 uppercase">Best</div>
                <div data-el="best" class="text-base sm:text-lg font-bold tabular-nums text-slate-200 leading-none mt-1">0m</div>
              </div>
              <div class="h-8 w-px bg-white/12"></div>
              <div class="flex items-center gap-2">
                <svg viewBox="0 0 24 24" class="w-5 h-5 shrink-0" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" fill="#f59e0b" stroke="#0f172a" stroke-width="2"/>
                  <circle cx="12" cy="12" r="6.5" fill="#fde047"/>
                  <rect x="10.8" y="8" width="2.4" height="8" rx="1" fill="#b45309"/>
                </svg>
                <div data-el="coins" class="text-base sm:text-lg font-extrabold tabular-nums text-amber-300 leading-none">0</div>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <div data-el="ghost-delta" class="hidden self-start hud-glass rounded-lg px-2.5 py-1 text-[11px] font-extrabold tracking-wider uppercase tabular-nums"></div>
              <div data-el="combo" class="hidden self-start hud-glass rounded-lg px-3 py-1.5 text-xs font-extrabold tracking-widest uppercase text-amber-300 border-amber-400/40"></div>
            </div>
          </div>

          <!-- TOP RIGHT CONTROLS -->
          <div class="flex flex-col items-end gap-2 pointer-events-auto">
            <div class="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
              <button data-action="autoplay" type="button" aria-label="Toggle Autoplay" class="cursor-pointer hud-glass rounded-full px-3.5 py-2 flex items-center gap-2 text-xs font-extrabold tracking-wider uppercase transition">
                <span class="text-cyan-300">AI</span>
                <span>Autoplay</span>
                <span data-el="ai-badge" class="px-2 py-0.5 rounded bg-slate-800 text-[10px] font-bold tracking-widest text-slate-300">MANUAL</span>
              </button>

              <button data-action="camera" type="button" aria-label="Cycle Camera Mode" class="cursor-pointer hud-glass rounded-lg px-3 py-2 text-xs font-bold tracking-wider uppercase text-slate-200 hover:text-white hover:border-white/30 transition whitespace-nowrap">
                2.5D Action
              </button>

              <button data-action="weather" type="button" aria-label="Toggle Dynamic Weather" class="cursor-pointer hud-glass rounded-lg px-3 py-2 text-xs font-bold tracking-wider uppercase text-cyan-200 hover:text-white hover:border-white/30 transition whitespace-nowrap" title="Toggle Weather">
                Weather: Dynamic
              </button>

              <button data-action="garage" type="button" aria-label="Open Garage Upgrades" class="cursor-pointer hud-glass rounded-lg px-3 py-2 text-xs font-extrabold tracking-wider uppercase text-amber-300 hover:text-amber-200 hover:border-amber-400/50 transition whitespace-nowrap" title="Garage & Upgrades [G]">
                Garage [G]
              </button>

              <button data-action="telemetry" type="button" aria-label="Toggle Pro Telemetry" class="cursor-pointer hud-glass rounded-lg p-2 text-slate-200 hover:text-cyan-300 hover:border-cyan-400/40 transition" title="Pro Telemetry HUD [T]">
                <svg viewBox="0 0 24 24" class="w-4 h-4 fill-none stroke-current" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 14l4-4"/>
                  <path d="M3.34 19a10 10 0 1 1 17.32 0"/>
                </svg>
              </button>

              <button data-action="replay" type="button" aria-label="Watch Instant Replay" class="cursor-pointer hud-glass rounded-lg p-2 text-slate-200 hover:text-cyan-300 hover:border-cyan-400/40 transition" title="Instant 10s Replay [V]">
                <svg viewBox="0 0 24 24" class="w-4 h-4 fill-none stroke-current" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 12a9 9 0 1 0 3-6.7L3 8"/>
                  <path d="M3 3v5h5"/>
                  <polygon points="10 9 15 12 10 15 10 9" fill="currentColor" stroke="none"/>
                </svg>
              </button>

              <button data-action="photo" type="button" aria-label="Toggle Photo Mode" class="cursor-pointer hud-glass rounded-lg p-2 text-slate-200 hover:text-amber-300 hover:border-amber-400/40 transition" title="360° Photo Mode [P]">
                <svg viewBox="0 0 24 24" class="w-4 h-4 fill-none stroke-current" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
                  <circle cx="12" cy="13" r="4"/>
                </svg>
              </button>

              <button data-action="settings" type="button" aria-label="Open Graphics and World Settings" class="cursor-pointer hud-glass rounded-lg px-3 py-2 text-xs font-bold tracking-wider uppercase text-slate-200 hover:text-white hover:border-white/30 transition flex items-center gap-1.5">
                <svg viewBox="0 0 24 24" class="w-4 h-4 fill-none stroke-current" stroke-width="2">
                  <circle cx="12" cy="12" r="3"/>
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>
                </svg>
                <span class="hidden sm:inline">Setup</span>
              </button>

              <button data-action="mute" type="button" aria-label="Toggle Sound" class="cursor-pointer hud-glass rounded-lg p-2 text-slate-200 hover:text-white transition" title="Mute [M]">
                <svg viewBox="0 0 24 24" class="w-4 h-4 fill-none stroke-current" stroke-width="2">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
                  <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
                </svg>
              </button>

              <button data-action="pause" type="button" aria-label="Pause Game" class="cursor-pointer hud-glass rounded-lg p-2 text-slate-200 hover:text-white transition" title="Pause [Esc]">
                <svg viewBox="0 0 24 24" class="w-4 h-4 fill-current">
                  <rect x="6" y="4" width="4" height="16" rx="1"/>
                  <rect x="14" y="4" width="4" height="16" rx="1"/>
                </svg>
              </button>
            </div>

            <div class="flex items-center gap-2.5 px-1">
              <div data-el="director-tag" class="hidden text-[10px] font-extrabold tracking-widest uppercase text-cyan-300 text-stroke"></div>
              <div data-el="perf" class="text-[10px] font-semibold tracking-wider uppercase text-slate-300/80 text-stroke tabular-nums">
                1440×900 &bull; 60 FPS
              </div>
            </div>

            <!-- COLLAPSIBLE BIOME / TIME-OF-DAY / GRAPHICS DRAWER -->
            <div data-el="drawer" class="hidden hud-glass-strong rounded-2xl p-4 w-[320px] sm:w-[350px] max-h-[72vh] overflow-y-auto flex-col gap-3.5 text-left">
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
            </div>
          </div>
        </div>

        <!-- BOTTOM ROW: PEDALS + MINIMALIST GAUGES -->
        <div class="flex items-end justify-between gap-3 pb-1">
          <!-- BRAKE PEDAL -->
          <div class="pointer-events-auto">
            <button data-pedal="brake" type="button" aria-label="Brake Pedal" class="cursor-pointer hud-glass rounded-xl w-20 h-20 sm:w-24 sm:h-24 flex flex-col items-center justify-center gap-1 border border-white/15 active:scale-95 transition">
              <div class="w-8 h-2 rounded-full bg-rose-500/80"></div>
              <span class="text-xs font-black tracking-widest uppercase text-slate-100 mt-1">Brake</span>
              <span class="text-[10px] font-bold text-slate-400">S / &larr;</span>
            </button>
          </div>

          <!-- SPEED + FUEL + NITRO + NITRO PEDAL + GAS PEDAL -->
          <div class="flex items-end gap-2.5 sm:gap-3 pointer-events-auto">
            <!-- MINIMALIST ARC SPEEDOMETER, FUEL & NITRO GAUGES -->
            <div class="hud-glass rounded-xl px-3.5 py-2.5 flex items-center gap-3.5">
              <div class="relative w-16 h-14 flex flex-col items-center justify-end">
                <svg viewBox="0 0 80 54" class="w-16 h-11 overflow-visible">
                  <path d="M 8 46 A 32 32 0 1 1 72 46" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="6" stroke-linecap="round"/>
                  <path data-el="speed-arc" d="M 8 46 A 32 32 0 1 1 72 46" fill="none" stroke="#f59e0b" stroke-width="6" stroke-linecap="round" stroke-dasharray="142" stroke-dashoffset="142"/>
                </svg>
                <div class="absolute bottom-0 text-center">
                  <div data-el="speed" class="text-lg font-black tabular-nums leading-none text-white">0</div>
                  <div class="text-[9px] font-bold tracking-widest text-slate-400">KM/H</div>
                </div>
              </div>

              <div class="w-24 sm:w-28 flex flex-col gap-2">
                <div class="flex flex-col gap-1">
                  <div class="flex items-center justify-between text-[10px] font-bold tracking-wider uppercase">
                    <span class="text-slate-400">Fuel</span>
                    <span data-el="fuel-text" class="tabular-nums text-emerald-400">100%</span>
                  </div>
                  <div class="h-2 w-full rounded-full bg-slate-900/90 border border-white/10 overflow-hidden">
                    <div data-el="fuel-fill" class="h-full bg-emerald-400 transition-colors" style="width: 100%"></div>
                  </div>
                </div>

                <div class="flex flex-col gap-1">
                  <div class="flex items-center justify-between text-[10px] font-bold tracking-wider uppercase">
                    <span class="text-cyan-300">Nitro</span>
                    <span data-el="nitro-text" class="tabular-nums text-cyan-300">65%</span>
                  </div>
                  <div class="h-2 w-full rounded-full bg-slate-900/90 border border-cyan-400/20 overflow-hidden">
                    <div data-el="nitro-fill" class="h-full bg-cyan-400 transition-colors" style="width: 65%"></div>
                  </div>
                </div>
              </div>
            </div>

            <button data-pedal="nitro" type="button" aria-label="Nitro Boost Pedal" class="cursor-pointer hud-glass rounded-xl w-18 h-20 sm:w-22 sm:h-24 flex flex-col items-center justify-center gap-1 border border-cyan-400/25 active:scale-95 transition">
              <div class="w-8 h-2 rounded-full bg-cyan-400/85"></div>
              <span class="text-xs font-black tracking-widest uppercase text-cyan-200 mt-1">Nitro</span>
              <span class="text-[10px] font-bold text-slate-400">Shift</span>
            </button>

            <button data-pedal="gas" type="button" aria-label="Gas Pedal" class="cursor-pointer hud-glass rounded-xl w-20 h-20 sm:w-24 sm:h-24 flex flex-col items-center justify-center gap-1 border border-white/15 active:scale-95 transition">
              <div class="w-8 h-2 rounded-full bg-emerald-400/85"></div>
              <span class="text-xs font-black tracking-widest uppercase text-slate-100 mt-1">Gas</span>
              <span class="text-[10px] font-bold text-slate-400">D / &rarr;</span>
            </button>
          </div>
        </div>
      </section>

      <!-- GARAGE UPGRADE MODAL -->
      <section data-el="garage-modal" class="fixed inset-0 z-20 hidden items-center justify-center bg-slate-950/65 pointer-events-auto p-3 sm:p-5">
        <div class="hud-glass-strong rounded-2xl p-5 sm:p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto flex flex-col gap-4">
          <div class="flex items-center justify-between border-b border-white/12 pb-3">
            <div>
              <div class="text-[10px] font-extrabold tracking-[0.2em] uppercase text-amber-400">Persistent Workshop</div>
              <h2 class="text-xl sm:text-2xl font-black tracking-tight text-white leading-tight">GARAGE &amp; UPGRADES</h2>
            </div>
            <div class="flex items-center gap-3">
              <div class="rounded-lg bg-amber-500/15 border border-amber-400/35 px-3 py-1.5 flex items-center gap-2">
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

          <!-- Vehicle Switcher -->
          <div>
            <div class="flex items-center justify-between mb-1.5">
              <span class="text-[10px] font-bold tracking-[0.16em] uppercase text-slate-400">Select Rig</span>
              <span data-garage="best-summary" class="text-[10px] font-bold tracking-wider uppercase text-slate-300 tabular-nums">Best: Alpine 0m</span>
            </div>
            <div data-garage="vehicles" class="grid grid-cols-1 sm:grid-cols-3 gap-2"></div>
          </div>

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
          <div data-garage="upgrades" class="grid grid-cols-1 sm:grid-cols-2 gap-2.5"></div>

          <!-- Footer: Reset Save + Apply -->
          <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
            <div class="flex items-center gap-2">
              <button data-garage="reset-save" type="button" class="cursor-pointer px-3 py-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] font-bold uppercase tracking-wider text-rose-300 transition">
                Reset Save
              </button>
              <button data-garage="reset-cancel" type="button" class="hidden cursor-pointer px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-bold uppercase tracking-wider text-slate-300 transition">
                Cancel
              </button>
            </div>
            <button data-action="apply-garage" type="button" class="cursor-pointer px-5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black uppercase tracking-wider transition">
              Back to Ridge [G]
            </button>
          </div>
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
        <div class="hud-glass-strong rounded-2xl p-6 sm:p-8 w-full max-w-md text-center">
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
    this.autoRestartToggleBtn = overlay.querySelector('[data-action="auto-restart"]')!;
    this.slowMoToggleBtn = overlay.querySelector('[data-action="slowmo"]')!;
    this.ghostToggleBtn = overlay.querySelector('[data-action="ghost-toggle"]')!;
    this.todStatusEl = overlay.querySelector('[data-el="tod-status"]')!;

    // Garage refs
    this.garageCoinsEl = this.garageModal.querySelector('[data-garage="coins"]')!;
    this.garageBestSummaryEl = this.garageModal.querySelector('[data-garage="best-summary"]')!;
    this.garageResetBtn = this.garageModal.querySelector('[data-garage="reset-save"]')!;
    this.garageResetCancelBtn = this.garageModal.querySelector('[data-garage="reset-cancel"]')!;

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
        'cursor-pointer text-left px-3 py-2.5 rounded-xl border border-white/12 bg-white/5 hover:bg-white/10 transition';
      gBtn.innerHTML = `<div class="text-xs font-extrabold text-white">${v.name}</div><div class="text-[10px] text-slate-400 mt-0.5 leading-snug">${v.tagline}</div>`;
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
        const vid = (this.lastVehicle || 'trophy') as VehicleId;
        this.cb.onPurchaseUpgrade(vid, def.key);
      });
      gUpgradeGroup.appendChild(card);
      this.garageUpgradeBtns.set(def.key, upgBtn);
      this.garageUpgradeLevels.set(def.key, lvEl);
    }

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

    // Wire Title, Modal & HUD buttons
    overlay.querySelector('[data-hud="title"] [data-start="true"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onStart(false);
    });
    overlay.querySelector('[data-action="start-autoplay"]')!.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onStart(true);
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

    overlay.querySelector('[data-action="resume"]')!.addEventListener('click', () => this.cb.onResume());
    overlay.querySelector('[data-action="restart"]')!.addEventListener('click', () => this.cb.onRestart());
    overlay.querySelector('[data-action="title"]')!.addEventListener('click', () => this.cb.onReturnTitle());
    overlay.querySelector('[data-action="go-restart"]')!.addEventListener('click', () => this.cb.onRestart());
    overlay.querySelector('[data-action="go-replay"]')!.addEventListener('click', () => this.cb.onEnterReplay(true));
    overlay.querySelector('[data-action="go-title"]')!.addEventListener('click', () => this.cb.onReturnTitle());

    // Interactive touch / pointer pedals
    const bindPedal = (btn: HTMLButtonElement, kind: 'gas' | 'brake' | 'nitro') => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture(e.pointerId);
        this.cb.onPedalChange(kind, true);
      });
      const release = () => this.cb.onPedalChange(kind, false);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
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

  public syncGarageData(save: GarageSaveData, activeVehicle: VehicleId): void {
    this.lastSaveData = save;
    this.garageCoinsEl.textContent = `${save.coins}`;
    this.garageBestSummaryEl.textContent = `Best: Alpine ${save.bestByBiome.alpine}m · Volcanic ${save.bestByBiome.volcanic}m · Glacial ${save.bestByBiome.glacial}m`;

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

  public update(t: TelemetrySnapshot, saveData?: GarageSaveData): void {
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

      const showPlayHud = t.phase === 'playing' && !blockMainOverlays;
      this.playOverlay.classList.toggle('hidden', !showPlayHud);
      this.playOverlay.classList.toggle('flex', showPlayHud);

      this.garageModal.classList.toggle('hidden', !t.garageOpen || t.phase !== 'playing' || blockMainOverlays);
      this.garageModal.classList.toggle('flex', t.garageOpen && t.phase === 'playing' && !blockMainOverlays);

      this.pauseModal.classList.toggle('hidden', t.phase !== 'paused' || blockMainOverlays);
      this.pauseModal.classList.toggle('flex', t.phase === 'paused' && !blockMainOverlays);

      this.gameOverModal.classList.toggle('hidden', t.phase !== 'gameover' || blockMainOverlays);
      this.gameOverModal.classList.toggle('flex', t.phase === 'gameover' && !blockMainOverlays);

      if (t.phase === 'gameover') {
        this.goReasonEl.textContent =
          t.gameOverReason === 'fuel' ? 'Out of Fuel' : 'Chassis Wrecked';
        this.goTitleEl.textContent =
          t.gameOverReason === 'fuel' ? 'Tank Empty' : 'Heavy Rollover';
        this.goDistEl.textContent = `${Math.round(t.distance)}m`;
        this.goBestEl.textContent = `${Math.round(t.bestDistance)}m`;
        this.goCoinsEl.textContent = `+${Math.round(t.runCoins)} (${Math.round(t.coins)})`;
        this.goSpeedEl.textContent = `${Math.round(t.peakSpeedKmh)} km/h`;
        this.goAirEl.textContent = `${t.bestAirTime.toFixed(1)}s`;
        this.goAutoRestartNote.classList.toggle('hidden', !(t.autoplay && t.autoRestart));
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

    if (t.lastComboText && t.lastComboAge < 1.8) {
      this.comboEl.textContent = t.lastComboText;
      this.comboEl.classList.remove('hidden');
    } else {
      this.comboEl.classList.add('hidden');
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
    } else if (t.aiState === 'TIP RECOVERY') {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-rose-500 text-[10px] font-extrabold tracking-widest text-white';
    } else if (t.aiState.startsWith('RUN-UP BACKUP')) {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-amber-400 text-[10px] font-extrabold tracking-widest text-slate-950';
    } else if (t.aiState === 'MOMENTUM CHARGE' || t.aiState === 'FULL SEND') {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-emerald-400 text-[10px] font-extrabold tracking-widest text-slate-950';
    } else {
      this.aiBadgeEl.className =
        'px-2 py-0.5 rounded bg-cyan-400 text-[10px] font-extrabold tracking-widest text-slate-950';
    }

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

    // Weather Mode toggle label
    const isDynamicWeather = t.weatherMode === 'dynamic';
    this.weatherBtn.textContent = isDynamicWeather ? 'Weather: Dynamic' : 'Weather: Clear';
    this.weatherBtn.classList.toggle('text-cyan-200', isDynamicWeather);
    this.weatherBtn.classList.toggle('text-slate-300', !isDynamicWeather);
    this.weatherBtn.classList.toggle('border-cyan-400/45', isDynamicWeather);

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

    // Time of Day label
    this.todStatusEl.textContent = t.timeOfDayLabel;

    // Perf readout
    this.perfEl.textContent = `${t.renderWidth}×${t.renderHeight} • ${Math.round(t.fps)} FPS`;

    // Sync Garage UI when open or data changed
    if (saveData && (t.garageOpen || this.lastSaveData === null)) {
      this.syncGarageData(saveData, t.vehicleId);
    }

    // Highlight active drawer choices only when changed
    if (this.lastVehicle !== t.vehicleId) {
      this.lastVehicle = t.vehicleId;
      for (const [id, btn] of this.vehicleBtns.entries()) {
        btn.classList.toggle('hud-option-active', id === t.vehicleId);
      }
      if (saveData) this.syncGarageData(saveData, t.vehicleId);
    }
    if (this.lastBiome !== t.biomeId) {
      this.lastBiome = t.biomeId;
      for (const [id, btn] of this.biomeBtns.entries()) {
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
  }
}
