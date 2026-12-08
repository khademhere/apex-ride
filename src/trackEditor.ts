import {
  AI_PERSONALITIES,
  AiPersonalityId,
  BIOMES,
  BIOME_ORDER,
  BiomeId,
  CompiledCustomTrack,
  CustomObjectKind,
  CustomTrackBlueprint,
  CustomTrackObject,
  HazardIntensity,
  TimeOfDayMode,
  VEHICLE_ORDER,
  VEHICLES,
  VehicleId,
  WeatherModeId,
} from './types';
import {
  CUSTOM_OBJECT_KINDS,
  CUSTOM_OBJECT_META,
  CustomTrackStore,
  MAX_NODE_Y,
  MAX_SAVED_CUSTOM_TRACKS,
  MAX_TRACK_GOAL_X,
  MAX_TRACK_X,
  MIN_NODE_SPACING_X,
  MIN_NODE_Y,
  MIN_TRACK_GOAL_X,
  START_PAD_LOCK_X,
  START_PAD_VISUAL_X,
  TrackValidationReport,
  clampBlueprintNodes,
  cloneTrackBlueprint,
  compileCustomTrack,
  createBlankTrackBlueprint,
  decodeTrackBlueprint,
  defaultObjectForKind,
  encodeTrackBlueprint,
  makeTrackUid,
  roundDecimeter,
  sampleCompiledTrackHeight,
  sampleCompiledTrackSlope,
  sanitizeTrackBlueprint,
  slopeColorHex,
  validateCustomTrack,
} from './trackSerializer';
import {
  CustomTrackAutoplayResult,
  runCustomTrackAutoplayTest,
} from './autoplayAudit';

type EditorTool = 'select' | 'smooth' | 'hill' | 'ravine' | 'flat' | 'place';
type SidebarTab = 'objects' | 'inspector' | 'aitest';

export interface TrackEditorCallbacks {
  onOpenStateChange: (open: boolean) => void;
  onPlayTrack: (blueprint: CustomTrackBlueprint, withAutoplay: boolean) => void;
  onReturnToProcedural: () => void;
}

const MAX_HISTORY = 30;
const BASE_PX_PER_METER = 2.6;
const MIN_ZOOM = 0.22;
const MAX_ZOOM = 4.0;
const Y_SCALE_MULT = 2.75; // Vertical exaggeration so slopes and carved ravines read clearly

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function velocityColor(speedKmh: number): string {
  if (speedKmh >= 95) return '#22D3EE';
  if (speedKmh >= 62) return '#10B981';
  if (speedKmh >= 32) return '#F59E0B';
  return '#EF4444';
}

export class TrackEditorController {
  private readonly store = new CustomTrackStore();
  private readonly callbacks: TrackEditorCallbacks;

  private readonly overlay: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private readonly libraryModal: HTMLElement;

  // Top bar elements
  private readonly nameInput: HTMLInputElement;
  private readonly biomeSelect: HTMLSelectElement;
  private readonly weatherSelect: HTMLSelectElement;
  private readonly todSelect: HTMLSelectElement;
  private readonly statusBanner: HTMLElement;
  private readonly zoomReadout: HTMLElement;
  private readonly cursorReadout: HTMLElement;

  // Sidebar & tab elements
  private readonly tabButtons = new Map<SidebarTab, HTMLButtonElement>();
  private readonly toolButtons = new Map<EditorTool, HTMLButtonElement>();
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly sidebarBody: HTMLElement;
  private readonly libraryBody: HTMLElement;

  // Editor state
  private openState = false;
  private blueprint: CustomTrackBlueprint;
  private compiled: CompiledCustomTrack;
  private validation: TrackValidationReport;
  private history: CustomTrackBlueprint[] = [];
  private historyIndex = -1;

  private tool: EditorTool = 'select';
  private placingKind: CustomObjectKind = 'suspension-bridge';
  private activeTab: SidebarTab = 'objects';
  private libraryOpen = false;
  private statusToastTimer: number | null = null;

  private selectedNodeId: string | null = null;
  private selectedObjectId: string | null = null;
  private hoverNodeId: string | null = null;
  private hoverObjectId: string | null = null;
  private hoverWorldX: number | null = null;
  private hoverWorldY: number | null = null;

  // Viewport transform
  private viewX = -20; // Leftmost world X visible (meters)
  private viewY = 6;   // Center world Y visible (meters)
  private zoom = 0.95; // Multiplier on BASE_PX_PER_METER
  private canvasW = 900;
  private canvasH = 540;
  private miniW = 900;
  private miniH = 48;

  // Pointer interaction state
  private spacePressed = false;
  private isPanning = false;
  private panStartClientX = 0;
  private panStartClientY = 0;
  private panStartViewX = 0;
  private panStartViewY = 0;
  private draggingNodeId: string | null = null;
  private draggingObjectId: string | null = null;
  private draggingChanged = false;
  private brushing = false;
  private minimapDragging = false;

  // Pins & AI test results
  private lastRunPinX: number | null = null;
  private activePlayedTrackId: string | null = null;
  private aiVehicleId: VehicleId = 'baja-truck';
  private aiPersonality: AiPersonalityId = 'safe-explorer';
  private aiHazardIntensity: HazardIntensity = 'standard';
  private aiResult: CustomTrackAutoplayResult | null = null;
  private showAiTrace = true;

  private resizeObserver: ResizeObserver | null = null;
  private rafId: number | null = null;
  private needsDraw = true;

  private readonly handleKeyDownBound: (e: KeyboardEvent) => void;
  private readonly handleKeyUpBound: (e: KeyboardEvent) => void;
  private readonly handleWindowPointerMoveBound: (e: PointerEvent) => void;
  private readonly handleWindowPointerUpBound: () => void;

  constructor(rootEl: HTMLElement, callbacks: TrackEditorCallbacks) {
    this.callbacks = callbacks;

    // Default to first showcase track (cloned for instant play & sculpture)
    const initial = this.store.listBuiltIn()[0] ?? createBlankTrackBlueprint();
    this.blueprint = cloneTrackBlueprint(initial);
    this.compiled = compileCustomTrack(this.blueprint);
    this.validation = validateCustomTrack(this.blueprint, this.compiled);
    this.history = [cloneTrackBlueprint(this.blueprint)];
    this.historyIndex = 0;

    // Full-screen opaque/translucent layered midnight chrome (ZERO backdrop-filter/backdrop-blur)
    this.overlay = document.createElement('div');
    this.overlay.className =
      'fixed inset-0 z-50 hidden flex-col select-none text-slate-100';
    this.overlay.style.background = 'linear-gradient(180deg, rgba(14,16,61,0.985) 0%, rgba(10,12,44,0.99) 100%)';
    this.overlay.setAttribute('data-track-studio', 'root');

    this.overlay.innerHTML = `
      <!-- Top Studio Header Bar -->
      <header class="h-14 shrink-0 px-3.5 flex items-center justify-between gap-3 border-b" style="border-color: rgba(165,102,139,0.34); background: rgba(18,20,72,0.96);">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="flex items-center gap-2 pr-2.5 border-r shrink-0" style="border-color: rgba(165,102,139,0.28);">
            <span class="w-2.5 h-2.5 rounded-sm rotate-45 inline-block" style="background: #F2D7EE; box-shadow: 0 0 10px rgba(242,215,238,0.55);"></span>
            <span class="text-xs font-black tracking-[0.18em] uppercase whitespace-nowrap" style="color: #F2D7EE;">Track Studio</span>
          </div>
          <input data-ts="name" type="text" maxlength="32" aria-label="Track Name"
            class="w-36 sm:w-40 px-2.5 py-1.5 rounded text-xs font-bold text-white outline-none border transition-colors"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.42);" />
          <select data-ts="biome" aria-label="Biome"
            class="max-w-[158px] px-2 py-1.5 rounded text-[11px] font-semibold text-slate-100 outline-none border cursor-pointer"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.35);">
            ${BIOME_ORDER.map((id) => `<option value="${id}">${escapeHtml(BIOMES[id].name)}</option>`).join('')}
          </select>
          <select data-ts="weather" aria-label="Weather"
            class="hidden lg:block px-2 py-1.5 rounded text-[11px] font-semibold text-slate-100 outline-none border cursor-pointer"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.35);">
            <option value="clear">Clear Skies</option>
            <option value="dynamic-fronts">Storm Fronts</option>
            <option value="storm-lock">Storm Lock</option>
          </select>
          <select data-ts="tod" aria-label="Time of Day"
            class="hidden xl:block px-2 py-1.5 rounded text-[11px] font-semibold text-slate-100 outline-none border cursor-pointer"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.35);">
            <option value="dynamic">Auto Cycle</option>
            <option value="dawn">Dawn</option>
            <option value="golden">Golden Hour</option>
            <option value="twilight">Twilight</option>
            <option value="midnight">Midnight</option>
          </select>
        </div>

        <div class="flex items-center gap-1.5 shrink-0 pl-2">
          <button data-ts="btn-library" type="button"
            class="px-2.5 py-1.5 rounded text-[11px] font-bold uppercase tracking-wider border cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:brightness-110"
            style="background: rgba(165,102,139,0.18); border-color: rgba(165,102,139,0.52); color: #F2D7EE;">
            Library &amp; Share
          </button>
          <button data-ts="btn-aitest-top" type="button"
            class="px-2.5 py-1.5 rounded text-[11px] font-bold uppercase tracking-wider border cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:brightness-110"
            style="background: rgba(16,185,129,0.16); border-color: rgba(16,185,129,0.55); color: #A7F3D0;">
            AI Test
          </button>
          <button data-ts="btn-play-ai" type="button"
            class="px-2.5 py-1.5 rounded text-[11px] font-bold uppercase tracking-wider border cursor-pointer whitespace-nowrap shrink-0 transition-colors hover:brightness-110"
            style="background: rgba(56,189,248,0.16); border-color: rgba(56,189,248,0.52); color: #BAE6FD;">
            Live AI Drive
          </button>
          <button data-ts="btn-play" type="button"
            class="px-3.5 py-1.5 rounded text-[11px] font-black uppercase tracking-wider cursor-pointer whitespace-nowrap shrink-0 transition-all hover:brightness-110"
            style="background: linear-gradient(135deg, #A5668B 0%, #C77FA8 100%); color: #0E103D; box-shadow: 0 2px 12px rgba(165,102,139,0.45);">
            Play Track
          </button>
          <button data-ts="btn-close" type="button" title="Close Track Studio [Esc / B]"
            class="px-2.5 py-1.5 rounded text-[11px] font-bold uppercase tracking-wider border cursor-pointer whitespace-nowrap shrink-0 hover:bg-white/10"
            style="border-color: rgba(242,215,238,0.28); color: #E2E8F0;">
            Close [Esc]
          </button>
        </div>
      </header>

      <!-- Main Studio Workspace -->
      <div class="flex-1 min-h-0 flex">
        <!-- Left Vertical Brush & History Rail -->
        <aside class="w-16 shrink-0 flex flex-col items-center py-2.5 gap-1.5 border-r" style="border-color: rgba(165,102,139,0.3); background: rgba(14,16,58,0.96);">
          <button data-tool="select" title="Select / Drag Node or Object [1] · Click curve to add node · Right-click to delete"
            class="w-12 h-11 rounded flex flex-col items-center justify-center gap-0.5 border text-[9px] font-bold uppercase tracking-wider cursor-pointer">
            <span class="text-sm leading-none">&#9654;</span><span>Select</span>
          </button>
          <button data-tool="smooth" title="Smooth Brush [2] · Drag across curve to soften harsh crests"
            class="w-12 h-11 rounded flex flex-col items-center justify-center gap-0.5 border text-[9px] font-bold uppercase tracking-wider cursor-pointer">
            <span class="text-sm leading-none">&#8767;</span><span>Smooth</span>
          </button>
          <button data-tool="hill" title="Add Hill Brush [3] · Click or drag to raise smooth crest"
            class="w-12 h-11 rounded flex flex-col items-center justify-center gap-0.5 border text-[9px] font-bold uppercase tracking-wider cursor-pointer">
            <span class="text-sm leading-none">&#9651;</span><span>Hill</span>
          </button>
          <button data-tool="ravine" title="Add Ravine Brush [4] · Click or drag to carve smooth valley"
            class="w-12 h-11 rounded flex flex-col items-center justify-center gap-0.5 border text-[9px] font-bold uppercase tracking-wider cursor-pointer">
            <span class="text-sm leading-none">&#9661;</span><span>Ravine</span>
          </button>
          <button data-tool="flat" title="Flat Straight Brush [5] · Drag to level terrain to cursor height"
            class="w-12 h-11 rounded flex flex-col items-center justify-center gap-0.5 border text-[9px] font-bold uppercase tracking-wider cursor-pointer">
            <span class="text-sm leading-none">&#8213;</span><span>Flat</span>
          </button>

          <div class="w-8 my-1 border-t" style="border-color: rgba(165,102,139,0.28);"></div>

          <button data-ts="undo" title="Undo [Ctrl+Z]"
            class="w-12 h-10 rounded flex flex-col items-center justify-center border text-[9px] font-bold uppercase tracking-wider cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
            style="background: rgba(9,11,41,0.72); border-color: rgba(165,102,139,0.28); color: #CBD5E1;">
            <span class="text-xs leading-none">&#8630;</span><span>Undo</span>
          </button>
          <button data-ts="redo" title="Redo [Ctrl+Y / Ctrl+Shift+Z]"
            class="w-12 h-10 rounded flex flex-col items-center justify-center border text-[9px] font-bold uppercase tracking-wider cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
            style="background: rgba(9,11,41,0.72); border-color: rgba(165,102,139,0.28); color: #CBD5E1;">
            <span class="text-xs leading-none">&#8631;</span><span>Redo</span>
          </button>

          <div class="mt-auto flex flex-col items-center gap-1.5">
            <button data-ts="zoom-in" title="Zoom In"
              class="w-11 h-7 rounded border text-xs font-black cursor-pointer hover:bg-white/10"
              style="border-color: rgba(165,102,139,0.3); color: #F2D7EE;">+</button>
            <button data-ts="zoom-out" title="Zoom Out"
              class="w-11 h-7 rounded border text-xs font-black cursor-pointer hover:bg-white/10"
              style="border-color: rgba(165,102,139,0.3); color: #F2D7EE;">&minus;</button>
            <button data-ts="zoom-fit" title="Fit Entire Track (0m to Finish)"
              class="w-11 h-7 rounded border text-[9px] font-bold uppercase tracking-wider cursor-pointer hover:bg-white/10"
              style="border-color: rgba(165,102,139,0.3); color: #CBD5E1;">Fit</button>
          </div>
        </aside>

        <!-- Center High-DPI Spline Canvas & Bottom Minimap -->
        <main class="flex-1 min-w-0 flex flex-col" style="background: #090B29;">
          <!-- Thin Canvas Status Strip -->
          <div class="h-8 shrink-0 px-3 flex items-center justify-between gap-4 border-b text-[11px] tabular-nums"
            style="border-color: rgba(165,102,139,0.22); background: rgba(12,14,50,0.92);">
            <div data-ts="cursor-readout" class="font-semibold text-slate-300 truncate">
              Click curve to add node · Drag nodes/objects · Right-click or Del to remove · Wheel zoom · Space+Drag pan
            </div>
            <div class="flex items-center gap-3 shrink-0">
              <span data-ts="status" class="text-[11px] font-bold px-2 py-0.5 rounded whitespace-nowrap max-w-[230px] truncate empty:hidden" style="color: #F2D7EE; background: rgba(165,102,139,0.16);"></span>
              <span class="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                <span class="w-2 h-2 rounded-full inline-block" style="background:#10B981;"></span>&lt;24&deg;
                <span class="w-2 h-2 rounded-full inline-block ml-1" style="background:#F59E0B;"></span>24-38&deg;
                <span class="w-2 h-2 rounded-full inline-block ml-1" style="background:#EF4444;"></span>&gt;38&deg;
              </span>
              <span data-ts="zoom-readout" class="text-[11px] font-bold" style="color: #F2D7EE;">0.95&times;</span>
            </div>
          </div>

          <!-- Primary 2D Spline Canvas -->
          <div data-ts="canvas-wrap" class="flex-1 min-h-0 relative overflow-hidden">
            <canvas data-ts="canvas" class="block w-full h-full"></canvas>
          </div>

          <!-- Bottom Minimap / Scrollbar Strip -->
          <div data-ts="mini-wrap" class="h-12 shrink-0 border-t relative cursor-pointer"
            style="border-color: rgba(165,102,139,0.32); background: rgba(11,13,46,0.98);">
            <canvas data-ts="minimap" class="block w-full h-full"></canvas>
          </div>
        </main>

        <!-- Right Sidebar (Objects | Inspector | AI Test) -->
        <aside class="w-72 lg:w-80 shrink-0 flex flex-col border-l" style="border-color: rgba(165,102,139,0.32); background: rgba(14,16,58,0.97);">
          <div class="h-10 shrink-0 grid grid-cols-3 border-b text-[11px] font-bold uppercase tracking-wider"
            style="border-color: rgba(165,102,139,0.28);">
            <button data-tab="objects" type="button" class="cursor-pointer transition-colors">Objects</button>
            <button data-tab="inspector" type="button" class="cursor-pointer transition-colors">Inspector</button>
            <button data-tab="aitest" type="button" class="cursor-pointer transition-colors">AI Test</button>
          </div>
          <div data-ts="sidebar-body" class="flex-1 min-h-0 overflow-y-auto p-3 space-y-3 text-xs"></div>
        </aside>
      </div>

      <!-- Library & Share Modal -->
      <div data-ts="library-modal" class="fixed inset-0 z-60 hidden items-center justify-center p-4"
        style="background: rgba(6,7,26,0.82);">
        <div class="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-xl border shadow-2xl overflow-hidden"
          style="background: #101347; border-color: rgba(165,102,139,0.58);">
          <div class="px-4 py-3 flex items-center justify-between border-b" style="border-color: rgba(165,102,139,0.32); background: rgba(18,21,74,0.98);">
            <div>
              <h2 class="text-sm font-black uppercase tracking-[0.14em]" style="color: #F2D7EE;">Track Library &amp; Blueprint Share</h2>
              <p class="text-[11px] text-slate-300 mt-0.5">3 Autoplay-verified showcase tracks · 12 local save slots · Compact APEX1 share codes</p>
            </div>
            <button data-ts="lib-close" type="button" class="px-2.5 py-1 rounded border text-[11px] font-bold uppercase cursor-pointer hover:bg-white/10"
              style="border-color: rgba(242,215,238,0.3); color: #F2D7EE;">Done</button>
          </div>
          <div data-ts="lib-body" class="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-xs"></div>
        </div>
      </div>
    `;

    rootEl.appendChild(this.overlay);

    this.canvas = this.overlay.querySelector('[data-ts="canvas"]') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.minimapCanvas = this.overlay.querySelector('[data-ts="minimap"]') as HTMLCanvasElement;
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;
    this.libraryModal = this.overlay.querySelector('[data-ts="library-modal"]') as HTMLElement;

    this.nameInput = this.overlay.querySelector('[data-ts="name"]') as HTMLInputElement;
    this.biomeSelect = this.overlay.querySelector('[data-ts="biome"]') as HTMLSelectElement;
    this.weatherSelect = this.overlay.querySelector('[data-ts="weather"]') as HTMLSelectElement;
    this.todSelect = this.overlay.querySelector('[data-ts="tod"]') as HTMLSelectElement;
    this.statusBanner = this.overlay.querySelector('[data-ts="status"]') as HTMLElement;
    this.zoomReadout = this.overlay.querySelector('[data-ts="zoom-readout"]') as HTMLElement;
    this.cursorReadout = this.overlay.querySelector('[data-ts="cursor-readout"]') as HTMLElement;
    this.undoBtn = this.overlay.querySelector('[data-ts="undo"]') as HTMLButtonElement;
    this.redoBtn = this.overlay.querySelector('[data-ts="redo"]') as HTMLButtonElement;
    this.sidebarBody = this.overlay.querySelector('[data-ts="sidebar-body"]') as HTMLElement;
    this.libraryBody = this.overlay.querySelector('[data-ts="lib-body"]') as HTMLElement;

    for (const tab of ['objects', 'inspector', 'aitest'] as SidebarTab[]) {
      const btn = this.overlay.querySelector(`[data-tab="${tab}"]`) as HTMLButtonElement;
      this.tabButtons.set(tab, btn);
      btn.addEventListener('click', () => this.setActiveTab(tab));
    }

    for (const tool of ['select', 'smooth', 'hill', 'ravine', 'flat'] as EditorTool[]) {
      const btn = this.overlay.querySelector(`[data-tool="${tool}"]`) as HTMLButtonElement;
      this.toolButtons.set(tool, btn);
      btn.addEventListener('click', () => this.setTool(tool));
    }

    this.bindHeaderEvents();
    this.bindCanvasEvents();
    this.bindMinimapEvents();

    this.handleKeyDownBound = (e) => this.onKeyDown(e);
    this.handleKeyUpBound = (e) => this.onKeyUp(e);
    this.handleWindowPointerMoveBound = (e) => this.onWindowPointerMove(e);
    this.handleWindowPointerUpBound = () => this.onWindowPointerUp();

    window.addEventListener('keydown', this.handleKeyDownBound);
    window.addEventListener('keyup', this.handleKeyUpBound);
    window.addEventListener('pointermove', this.handleWindowPointerMoveBound);
    window.addEventListener('pointerup', this.handleWindowPointerUpBound);

    const wrap = this.overlay.querySelector('[data-ts="canvas-wrap"]') as HTMLElement;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resizeCanvases());
      this.resizeObserver.observe(wrap);
    }

    this.syncHeaderFromBlueprint();
    this.syncToolButtons();
    this.syncTabButtons();
    this.syncUndoRedoButtons();
    this.renderSidebar();
  }

  public isOpen(): boolean {
    return this.openState;
  }

  public getActiveBlueprint(): CustomTrackBlueprint {
    return cloneTrackBlueprint(this.blueprint);
  }

  public setLastRunPin(x: number | null, trackId?: string | null): void {
    this.lastRunPinX = x !== null && Number.isFinite(x) ? Math.max(0, x) : null;
    if (trackId !== undefined) {
      this.activePlayedTrackId = trackId;
    }
    this.requestDraw();
  }

  public open(loadBlueprint?: CustomTrackBlueprint): void {
    if (loadBlueprint) {
      this.loadBlueprintIntoEditor(loadBlueprint, false);
    }
    if (this.openState) return;
    this.openState = true;
    this.libraryOpen = false;
    this.libraryModal.classList.add('hidden');
    this.libraryModal.classList.remove('flex');
    this.overlay.classList.remove('hidden');
    this.overlay.classList.add('flex');
    this.callbacks.onOpenStateChange(true);

    requestAnimationFrame(() => {
      this.resizeCanvases();
      this.fitTrackInView();
      this.startDrawLoop();
    });
  }

  public close(): void {
    if (!this.openState) return;
    this.openState = false;
    this.libraryOpen = false;
    this.libraryModal.classList.add('hidden');
    this.libraryModal.classList.remove('flex');
    this.overlay.classList.add('hidden');
    this.overlay.classList.remove('flex');
    this.isPanning = false;
    this.draggingNodeId = null;
    this.draggingObjectId = null;
    this.brushing = false;
    this.minimapDragging = false;
    this.spacePressed = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.callbacks.onOpenStateChange(false);
  }

  public loadShowcaseById(id: string): boolean {
    const found = this.store.getById(id);
    if (!found) return false;
    this.loadBlueprintIntoEditor(found, true);
    return true;
  }

  public triggerAiStressTest(): CustomTrackAutoplayResult {
    this.setActiveTab('aitest');
    const result = runCustomTrackAutoplayTest(
      this.blueprint,
      this.aiVehicleId,
      this.aiPersonality,
      this.aiHazardIntensity
    );
    this.aiResult = result;
    this.showAiTrace = true;
    this.showStatus(
      result.passed
        ? `AI Cleared in ${result.finishTimeSec?.toFixed(1)}s`
        : `AI ${result.endReason} @ ${Math.round(result.failX ?? result.maxDistanceM)}m`,
      result.passed ? '#10B981' : '#EF4444'
    );
    this.renderSidebar();
    this.requestDraw();
    return result;
  }

  private bindHeaderEvents(): void {
    this.nameInput.addEventListener('change', () => {
      const cleaned = this.nameInput.value.trim().slice(0, 32) || 'Untitled Ridge';
      this.nameInput.value = cleaned;
      if (cleaned !== this.blueprint.name) {
        this.blueprint.name = cleaned;
        this.blueprint.updatedAt = Date.now();
        this.pushHistorySnapshot();
      }
    });

    this.biomeSelect.addEventListener('change', () => {
      this.blueprint.biomeId = this.biomeSelect.value as BiomeId;
      this.blueprint.updatedAt = Date.now();
      this.recompileAndSync(true);
    });

    this.weatherSelect.addEventListener('change', () => {
      this.blueprint.weatherMode = this.weatherSelect.value as WeatherModeId;
      this.blueprint.updatedAt = Date.now();
      this.pushHistorySnapshot();
    });

    this.todSelect.addEventListener('change', () => {
      this.blueprint.timeOfDay = this.todSelect.value as TimeOfDayMode;
      this.blueprint.updatedAt = Date.now();
      this.pushHistorySnapshot();
    });

    this.undoBtn.addEventListener('click', () => this.undo());
    this.redoBtn.addEventListener('click', () => this.redo());

    this.overlay.querySelector('[data-ts="zoom-in"]')?.addEventListener('click', () => {
      this.zoomAtScreenX(this.canvasW * 0.5, 1.28);
    });
    this.overlay.querySelector('[data-ts="zoom-out"]')?.addEventListener('click', () => {
      this.zoomAtScreenX(this.canvasW * 0.5, 1 / 1.28);
    });
    this.overlay.querySelector('[data-ts="zoom-fit"]')?.addEventListener('click', () => {
      this.fitTrackInView();
    });

    this.overlay.querySelector('[data-ts="btn-library"]')?.addEventListener('click', () => {
      this.openLibraryModal();
    });
    this.overlay.querySelector('[data-ts="lib-close"]')?.addEventListener('click', () => {
      this.closeLibraryModal();
    });
    this.libraryModal.addEventListener('click', (e) => {
      if (e.target === this.libraryModal) this.closeLibraryModal();
    });

    this.overlay.querySelector('[data-ts="btn-aitest-top"]')?.addEventListener('click', () => {
      this.triggerAiStressTest();
    });

    this.overlay.querySelector('[data-ts="btn-play"]')?.addEventListener('click', () => {
      const bp = cloneTrackBlueprint(this.blueprint);
      this.activePlayedTrackId = bp.id;
      this.close();
      this.callbacks.onPlayTrack(bp, false);
    });

    this.overlay.querySelector('[data-ts="btn-play-ai"]')?.addEventListener('click', () => {
      const bp = cloneTrackBlueprint(this.blueprint);
      this.activePlayedTrackId = bp.id;
      this.close();
      this.callbacks.onPlayTrack(bp, true);
    });

    this.overlay.querySelector('[data-ts="btn-close"]')?.addEventListener('click', () => {
      this.close();
    });
  }

  private showStatus(msg: string, color = '#F2D7EE'): void {
    this.statusBanner.textContent = msg;
    this.statusBanner.style.color = color;
    if (this.statusToastTimer !== null) {
      window.clearTimeout(this.statusToastTimer);
    }
    this.statusToastTimer = window.setTimeout(() => {
      this.statusBanner.textContent = '';
      this.statusToastTimer = null;
    }, 3400);
  }

  private pushHistorySnapshot(reset = false): void {
    const snap = cloneTrackBlueprint(this.blueprint);
    if (reset) {
      this.history = [snap];
      this.historyIndex = 0;
    } else {
      if (this.historyIndex < this.history.length - 1) {
        this.history = this.history.slice(0, this.historyIndex + 1);
      }
      this.history.push(snap);
      if (this.history.length > MAX_HISTORY) {
        this.history.shift();
      }
      this.historyIndex = this.history.length - 1;
    }
    this.syncUndoRedoButtons();
  }

  private undo(): void {
    if (this.historyIndex <= 0) return;
    this.historyIndex--;
    this.blueprint = cloneTrackBlueprint(this.history[this.historyIndex]);
    this.aiResult = null;
    this.recompileAndSync(false);
    this.syncHeaderFromBlueprint();
    this.syncUndoRedoButtons();
    this.showStatus('Undo');
  }

  private redo(): void {
    if (this.historyIndex >= this.history.length - 1) return;
    this.historyIndex++;
    this.blueprint = cloneTrackBlueprint(this.history[this.historyIndex]);
    this.aiResult = null;
    this.recompileAndSync(false);
    this.syncHeaderFromBlueprint();
    this.syncUndoRedoButtons();
    this.showStatus('Redo');
  }

  private syncUndoRedoButtons(): void {
    if (!this.undoBtn || !this.redoBtn) return;
    this.undoBtn.disabled = this.historyIndex <= 0;
    this.redoBtn.disabled = this.historyIndex >= this.history.length - 1;
  }

  private loadBlueprintIntoEditor(bp: CustomTrackBlueprint, resetPin: boolean): void {
    this.blueprint = sanitizeTrackBlueprint(cloneTrackBlueprint(bp), true);
    this.selectedNodeId = null;
    this.selectedObjectId = null;
    this.aiResult = null;
    if (resetPin && this.activePlayedTrackId !== this.blueprint.id) {
      this.lastRunPinX = null;
    }
    this.compiled = compileCustomTrack(this.blueprint);
    this.validation = validateCustomTrack(this.blueprint, this.compiled);
    this.pushHistorySnapshot(true);
    this.syncHeaderFromBlueprint();
    this.renderSidebar();
    this.fitTrackInView();
    this.requestDraw();
  }

  private recompileAndSync(commitHistory: boolean, rerenderSidebar = true): void {
    this.blueprint.nodes = clampBlueprintNodes(this.blueprint.nodes);
    const finishObj = this.blueprint.objects.find((o) => o.kind === 'finish-arch');
    if (finishObj) {
      this.blueprint.goalX = finishObj.x;
    }
    this.compiled = compileCustomTrack(this.blueprint);
    this.validation = validateCustomTrack(this.blueprint, this.compiled);
    if (commitHistory) {
      this.aiResult = null;
      this.pushHistorySnapshot();
    }
    if (rerenderSidebar) {
      this.renderSidebar();
    }
    this.requestDraw();
  }

  private syncHeaderFromBlueprint(): void {
    this.nameInput.value = this.blueprint.name;
    this.biomeSelect.value = this.blueprint.biomeId;
    this.weatherSelect.value = this.blueprint.weatherMode;
    this.todSelect.value = this.blueprint.timeOfDay;
  }

  private setTool(tool: EditorTool): void {
    this.tool = tool;
    this.syncToolButtons();
    this.updateCanvasCursor();
    this.requestDraw();
  }

  private setActiveTab(tab: SidebarTab): void {
    this.activeTab = tab;
    this.syncTabButtons();
    this.renderSidebar();
  }

  private syncToolButtons(): void {
    for (const [id, btn] of this.toolButtons.entries()) {
      const active = this.tool === id;
      btn.style.background = active ? 'rgba(165,102,139,0.34)' : 'rgba(9,11,41,0.72)';
      btn.style.borderColor = active ? '#F2D7EE' : 'rgba(165,102,139,0.28)';
      btn.style.color = active ? '#F2D7EE' : '#94A3B8';
    }
  }

  private syncTabButtons(): void {
    for (const [id, btn] of this.tabButtons.entries()) {
      const active = this.activeTab === id;
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.dataset.active = active ? 'true' : 'false';
      btn.style.backgroundColor = active ? 'rgba(165,102,139,0.28)' : 'transparent';
      btn.style.color = active ? '#F2D7EE' : '#94A3B8';
      btn.style.borderBottom = active ? '2px solid #F2D7EE' : '2px solid transparent';
    }
  }

  private updateCanvasCursor(): void {
    if (this.isPanning) {
      this.canvas.style.cursor = 'grabbing';
    } else if (this.spacePressed) {
      this.canvas.style.cursor = 'grab';
    } else if (this.tool === 'place') {
      this.canvas.style.cursor = 'crosshair';
    } else if (this.tool !== 'select') {
      this.canvas.style.cursor = 'cell';
    } else if (this.draggingNodeId || this.draggingObjectId) {
      this.canvas.style.cursor = 'grabbing';
    } else if (this.hoverNodeId || this.hoverObjectId) {
      this.canvas.style.cursor = 'pointer';
    } else {
      this.canvas.style.cursor = 'default';
    }
  }

  // ---------- Coordinate Transforms ----------

  private get pxPerM(): number {
    return BASE_PX_PER_METER * this.zoom;
  }

  private get pxPerY(): number {
    return BASE_PX_PER_METER * this.zoom * Y_SCALE_MULT;
  }

  private worldToScreenX(wx: number): number {
    return 48 + (wx - this.viewX) * this.pxPerM;
  }

  private worldToScreenY(wy: number): number {
    return this.canvasH * 0.56 - (wy - this.viewY) * this.pxPerY;
  }

  private screenToWorldX(sx: number): number {
    return this.viewX + (sx - 48) / this.pxPerM;
  }

  private screenToWorldY(sy: number): number {
    return this.viewY - (sy - this.canvasH * 0.56) / this.pxPerY;
  }

  private clampView(): void {
    const visibleW = (this.canvasW - 48) / this.pxPerM;
    this.viewX = Math.max(-45, Math.min(MAX_TRACK_X - Math.min(visibleW * 0.4, 240), this.viewX));
    this.viewY = Math.max(MIN_NODE_Y - 12, Math.min(MAX_NODE_Y + 12, this.viewY));
  }

  private zoomAtScreenX(sx: number, factor: number): void {
    const beforeX = this.screenToWorldX(sx);
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor));
    const afterX = this.screenToWorldX(sx);
    this.viewX += beforeX - afterX;
    this.clampView();
    this.zoomReadout.textContent = `${this.zoom.toFixed(2)}×`;
    this.requestDraw();
  }

  private fitTrackInView(): void {
    const targetSpan = Math.max(320, Math.min(MAX_TRACK_X + 120, this.blueprint.goalX + 145));
    const usableW = Math.max(240, this.canvasW - 88);
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, usableW / (targetSpan * BASE_PX_PER_METER)));
    this.viewX = -24;
    const midY = (this.validation.minElevationM + this.validation.maxElevationM) * 0.5;
    this.viewY = Number.isFinite(midY) ? midY + 4 : 6;
    this.clampView();
    this.zoomReadout.textContent = `${this.zoom.toFixed(2)}×`;
    this.requestDraw();
  }

  private focusWorldX(wx: number, minZoom = 0.85): void {
    if (this.zoom < minZoom) {
      this.zoom = Math.min(MAX_ZOOM, minZoom);
    }
    const visibleW = (this.canvasW - 48) / this.pxPerM;
    this.viewX = wx - visibleW * 0.5;
    this.viewY = sampleCompiledTrackHeight(this.compiled, wx) + 4;
    this.clampView();
    this.zoomReadout.textContent = `${this.zoom.toFixed(2)}×`;
    this.requestDraw();
  }

  private resizeCanvases(): void {
    const wrap = this.overlay.querySelector('[data-ts="canvas-wrap"]') as HTMLElement;
    const rect = wrap.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvasW = Math.floor(rect.width);
    this.canvasH = Math.floor(rect.height);
    this.canvas.width = Math.floor(this.canvasW * dpr);
    this.canvas.height = Math.floor(this.canvasH * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const mWrap = this.overlay.querySelector('[data-ts="mini-wrap"]') as HTMLElement;
    const mRect = mWrap.getBoundingClientRect();
    this.miniW = Math.max(100, Math.floor(mRect.width));
    this.miniH = Math.max(32, Math.floor(mRect.height));
    this.minimapCanvas.width = Math.floor(this.miniW * dpr);
    this.minimapCanvas.height = Math.floor(this.miniH * dpr);
    this.minimapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.requestDraw();
  }

  // ---------- Pointer & Keyboard Interaction ----------

  private getCanvasLocal(e: PointerEvent | WheelEvent | MouseEvent): { sx: number; sy: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
  }

  private findHitNode(sx: number, sy: number): string | null {
    let bestId: string | null = null;
    let bestDist = 13;
    for (const n of this.blueprint.nodes) {
      const nx = this.worldToScreenX(n.x);
      const ny = this.worldToScreenY(n.y);
      const d = Math.hypot(sx - nx, sy - ny);
      if (d <= bestDist) {
        bestDist = d;
        bestId = n.id;
      }
    }
    return bestId;
  }

  private getObjectAnchorScreen(obj: CustomTrackObject): { sx: number; sy: number } {
    if (obj.kind === 'suspension-bridge' || obj.kind === 'collapsing-bridge') {
      const midX = obj.x + (obj.spanM ?? 26) * 0.5;
      const y0 = sampleCompiledTrackHeight(this.compiled, obj.x);
      const y1 = sampleCompiledTrackHeight(this.compiled, obj.x + (obj.spanM ?? 26));
      return { sx: this.worldToScreenX(midX), sy: this.worldToScreenY((y0 + y1) * 0.5 + 2.4) };
    }
    if (obj.kind === 'launch-ramp') {
      const midX = obj.x + (obj.lengthM ?? 9) * 0.5;
      const baseY = sampleCompiledTrackHeight(this.compiled, obj.x);
      return { sx: this.worldToScreenX(midX), sy: this.worldToScreenY(baseY + 2.4) };
    }
    if (obj.kind === 'hazard-black-ice') {
      const midX = obj.x + (obj.zoneWidthM ?? 28) * 0.5;
      const y = sampleCompiledTrackHeight(this.compiled, midX);
      return { sx: this.worldToScreenX(midX), sy: this.worldToScreenY(y + 1.6) };
    }
    const baseY = this.getDisplaySurfaceY(obj.x);
    const lift = obj.kind === 'finish-arch' ? 4.4 : 2.3;
    return { sx: this.worldToScreenX(obj.x), sy: this.worldToScreenY(baseY + lift) };
  }

  private getDisplaySurfaceY(wx: number): number {
    for (const o of this.blueprint.objects) {
      if (o.kind !== 'suspension-bridge' && o.kind !== 'collapsing-bridge') continue;
      const span = o.spanM ?? 26;
      if (wx >= o.x && wx <= o.x + span) {
        const u = (wx - o.x) / Math.max(0.1, span);
        const y0 = sampleCompiledTrackHeight(this.compiled, o.x);
        const y1 = sampleCompiledTrackHeight(this.compiled, o.x + span);
        return y0 + (y1 - y0) * u + Math.sin(u * Math.PI) * 0.65;
      }
    }
    return sampleCompiledTrackHeight(this.compiled, wx);
  }

  private findHitObject(sx: number, sy: number): string | null {
    let bestId: string | null = null;
    let bestDist = 16;
    for (const o of this.blueprint.objects) {
      const pt = this.getObjectAnchorScreen(o);
      const d = Math.hypot(sx - pt.sx, sy - pt.sy);
      if (d <= bestDist) {
        bestDist = d;
        bestId = o.id;
      }
    }
    return bestId;
  }

  private applySculptBrush(wx: number, wy: number, strength = 1): void {
    const radius = this.tool === 'smooth' ? 58 : this.tool === 'flat' ? 52 : 66;
    const nodes = this.blueprint.nodes;
    let modified = false;

    if (this.tool === 'smooth') {
      const nextY = nodes.map((n) => n.y);
      for (let i = 1; i < nodes.length - 1; i++) {
        if (nodes[i].x <= START_PAD_LOCK_X) continue;
        const dist = Math.abs(nodes[i].x - wx);
        if (dist > radius) continue;
        const w = 0.5 * (1 + Math.cos((dist / radius) * Math.PI));
        const avg = (nodes[i - 1].y + nodes[i].y * 2 + nodes[i + 1].y) * 0.25;
        nextY[i] = roundDecimeter(nodes[i].y + (avg - nodes[i].y) * 0.45 * w * strength);
        modified = true;
      }
      for (let i = 0; i < nodes.length; i++) nodes[i].y = nextY[i];
    } else if (this.tool === 'hill' || this.tool === 'ravine') {
      const dir = this.tool === 'hill' ? 1 : -1;
      const delta = 1.65 * dir * strength;
      // Ensure at least one node sits near cursor X so brush always sculpts responsively
      const nearest = nodes.reduce((best, n) =>
        Math.abs(n.x - wx) < Math.abs(best.x - wx) ? n : best
      );
      if (wx > START_PAD_LOCK_X + MIN_NODE_SPACING_X && Math.abs(nearest.x - wx) > 26 && wx < MAX_TRACK_X - 6) {
        nodes.push({
          id: makeTrackUid('n'),
          x: roundDecimeter(wx),
          y: roundDecimeter(sampleCompiledTrackHeight(this.compiled, wx)),
        });
        nodes.sort((a, b) => a.x - b.x);
      }
      for (const n of nodes) {
        if (n.x <= START_PAD_LOCK_X) continue;
        const dist = Math.abs(n.x - wx);
        if (dist > radius) continue;
        const w = 0.5 * (1 + Math.cos((dist / radius) * Math.PI));
        n.y = roundDecimeter(Math.max(MIN_NODE_Y, Math.min(MAX_NODE_Y, n.y + delta * w)));
        modified = true;
      }
    } else if (this.tool === 'flat') {
      const targetY = Math.max(MIN_NODE_Y, Math.min(MAX_NODE_Y, wy));
      for (const n of nodes) {
        if (n.x <= START_PAD_LOCK_X) continue;
        const dist = Math.abs(n.x - wx);
        if (dist > radius) continue;
        const w = 0.5 * (1 + Math.cos((dist / radius) * Math.PI));
        n.y = roundDecimeter(n.y + (targetY - n.y) * 0.35 * w * strength);
        modified = true;
      }
    }

    if (modified) {
      this.draggingChanged = true;
      this.recompileAndSync(false, false);
    }
  }

  private bindCanvasEvents(): void {
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const { sx } = this.getCanvasLocal(e);
        const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
        this.zoomAtScreenX(sx, factor);
      },
      { passive: false }
    );

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const { sx, sy } = this.getCanvasLocal(e);
      const hitObj = this.findHitObject(sx, sy);
      if (hitObj) {
        this.deleteObjectById(hitObj);
        return;
      }
      const hitNode = this.findHitNode(sx, sy);
      if (hitNode) {
        this.deleteNodeById(hitNode);
      }
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.libraryOpen) return;
      const { sx, sy } = this.getCanvasLocal(e);
      const wx = this.screenToWorldX(sx);
      const wy = this.screenToWorldY(sy);

      // Middle mouse OR Space + Left Click pans
      if (e.button === 1 || (e.button === 0 && this.spacePressed)) {
        e.preventDefault();
        this.isPanning = true;
        this.panStartClientX = e.clientX;
        this.panStartClientY = e.clientY;
        this.panStartViewX = this.viewX;
        this.panStartViewY = this.viewY;
        this.updateCanvasCursor();
        return;
      }

      if (e.button !== 0) return;

      // Place mode
      if (this.tool === 'place') {
        this.placeObjectAt(this.placingKind, wx);
        return;
      }

      // Sculpt brush modes
      if (this.tool !== 'select') {
        this.brushing = true;
        this.draggingChanged = false;
        this.applySculptBrush(wx, wy, 1.0);
        return;
      }

      // Select/Drag mode: check objects first, then nodes, then curve insertion
      const hitObj = this.findHitObject(sx, sy);
      if (hitObj) {
        this.selectedObjectId = hitObj;
        this.selectedNodeId = null;
        this.draggingObjectId = hitObj;
        this.draggingChanged = false;
        this.setActiveTab('inspector');
        this.updateCanvasCursor();
        this.requestDraw();
        return;
      }

      const hitNode = this.findHitNode(sx, sy);
      if (hitNode) {
        this.selectedNodeId = hitNode;
        this.selectedObjectId = null;
        this.draggingNodeId = hitNode;
        this.draggingChanged = false;
        this.setActiveTab('inspector');
        this.updateCanvasCursor();
        this.requestDraw();
        return;
      }

      // Click near spline curve to insert a new control node
      if (wx > START_PAD_LOCK_X + MIN_NODE_SPACING_X && wx <= MAX_TRACK_X) {
        const curveY = sampleCompiledTrackHeight(this.compiled, wx);
        const curveSY = this.worldToScreenY(curveY);
        if (Math.abs(sy - curveSY) <= 22) {
          const tooClose = this.blueprint.nodes.some(
            (n) => Math.abs(n.x - wx) < MIN_NODE_SPACING_X
          );
          if (!tooClose) {
            const newNode = {
              id: makeTrackUid('n'),
              x: roundDecimeter(wx),
              y: roundDecimeter(Math.max(MIN_NODE_Y, Math.min(MAX_NODE_Y, wy))),
            };
            this.blueprint.nodes.push(newNode);
            this.selectedNodeId = newNode.id;
            this.selectedObjectId = null;
            this.draggingNodeId = newNode.id;
            this.draggingChanged = true;
            this.recompileAndSync(false, true);
            this.showStatus(`Added node at ${Math.round(newNode.x)}m`);
            return;
          }
        }
      }

      // Clicking empty canvas clears selection
      this.selectedNodeId = null;
      this.selectedObjectId = null;
      this.renderSidebar();
      this.requestDraw();
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.hoverWorldX = null;
      this.hoverWorldY = null;
      this.hoverNodeId = null;
      this.hoverObjectId = null;
      this.requestDraw();
    });
  }

  private bindMinimapEvents(): void {
    const scrubTo = (e: PointerEvent) => {
      const rect = this.minimapCanvas.getBoundingClientRect();
      const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const targetCenterX = u * MAX_TRACK_X;
      const visibleW = (this.canvasW - 48) / this.pxPerM;
      this.viewX = targetCenterX - visibleW * 0.5;
      this.clampView();
      this.requestDraw();
    };
    this.minimapCanvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.minimapDragging = true;
      scrubTo(e);
    });
    this.minimapCanvas.addEventListener('pointermove', (e) => {
      if (this.minimapDragging) scrubTo(e);
    });
  }

  private onWindowPointerMove(e: PointerEvent): void {
    if (!this.openState || this.libraryOpen) return;

    if (this.minimapDragging) {
      const rect = this.minimapCanvas.getBoundingClientRect();
      const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
      const visibleW = (this.canvasW - 48) / this.pxPerM;
      this.viewX = u * MAX_TRACK_X - visibleW * 0.5;
      this.clampView();
      this.requestDraw();
      return;
    }

    if (this.isPanning) {
      const dx = e.clientX - this.panStartClientX;
      const dy = e.clientY - this.panStartClientY;
      this.viewX = this.panStartViewX - dx / this.pxPerM;
      this.viewY = this.panStartViewY + dy / this.pxPerY;
      this.clampView();
      this.requestDraw();
      return;
    }

    const { sx, sy } = this.getCanvasLocal(e);
    const inside = sx >= 0 && sx <= this.canvasW && sy >= 0 && sy <= this.canvasH;
    const wx = this.screenToWorldX(sx);
    const wy = this.screenToWorldY(sy);

    if (this.draggingNodeId) {
      const idx = this.blueprint.nodes.findIndex((n) => n.id === this.draggingNodeId);
      if (idx > 0) {
        const node = this.blueprint.nodes[idx];
        const prev = this.blueprint.nodes[idx - 1];
        const next = this.blueprint.nodes[idx + 1];
        const minX = prev.x + MIN_NODE_SPACING_X;
        const maxX = next ? next.x - MIN_NODE_SPACING_X : MAX_TRACK_X;
        const clampedX = roundDecimeter(Math.max(minX, Math.min(maxX, wx)));
        const clampedY =
          clampedX <= START_PAD_LOCK_X
            ? 0
            : roundDecimeter(Math.max(MIN_NODE_Y, Math.min(MAX_NODE_Y, wy)));
        if (clampedX !== node.x || clampedY !== node.y) {
          node.x = clampedX;
          node.y = clampedY;
          this.draggingChanged = true;
          this.recompileAndSync(false, false);
        }
      }
      this.updateCursorReadout(wx, wy);
      return;
    }

    if (this.draggingObjectId) {
      const obj = this.blueprint.objects.find((o) => o.id === this.draggingObjectId);
      if (obj) {
        const halfSpan =
          obj.kind === 'suspension-bridge' || obj.kind === 'collapsing-bridge'
            ? (obj.spanM ?? 26) * 0.5
            : obj.kind === 'launch-ramp'
            ? (obj.lengthM ?? 9) * 0.5
            : obj.kind === 'hazard-black-ice'
            ? (obj.zoneWidthM ?? 28) * 0.5
            : 0;
        const minX = obj.kind === 'finish-arch' ? MIN_TRACK_GOAL_X : 22;
        const maxX =
          obj.kind === 'finish-arch'
            ? MAX_TRACK_GOAL_X
            : MAX_TRACK_X - halfSpan * 2 - 10;
        const nextX = roundDecimeter(Math.max(minX, Math.min(maxX, wx - halfSpan)));
        if (nextX !== obj.x) {
          obj.x = nextX;
          if (obj.kind === 'finish-arch') this.blueprint.goalX = nextX;
          this.draggingChanged = true;
          this.recompileAndSync(false, false);
        }
      }
      this.updateCursorReadout(wx, wy);
      return;
    }

    if (this.brushing && inside) {
      this.applySculptBrush(wx, wy, 0.55);
      this.updateCursorReadout(wx, wy);
      return;
    }

    if (inside) {
      this.hoverWorldX = wx;
      this.hoverWorldY = wy;
      this.hoverObjectId = this.tool === 'select' ? this.findHitObject(sx, sy) : null;
      this.hoverNodeId =
        this.tool === 'select' && !this.hoverObjectId ? this.findHitNode(sx, sy) : null;
      this.updateCursorReadout(wx, wy);
      this.updateCanvasCursor();
      this.requestDraw();
    }
  }

  private onWindowPointerUp(): void {
    if (this.isPanning) {
      this.isPanning = false;
      this.updateCanvasCursor();
    }
    if (this.minimapDragging) {
      this.minimapDragging = false;
    }
    if (this.draggingNodeId || this.draggingObjectId || this.brushing) {
      const changed = this.draggingChanged;
      this.draggingNodeId = null;
      this.draggingObjectId = null;
      this.brushing = false;
      this.draggingChanged = false;
      this.updateCanvasCursor();
      if (changed) {
        this.blueprint.updatedAt = Date.now();
        this.blueprint.objects.sort((a, b) => a.x - b.x);
        this.recompileAndSync(true, true);
      }
    }
  }

  private updateCursorReadout(wx: number, wy: number): void {
    const cx = Math.max(0, Math.min(MAX_TRACK_X, wx));
    const groundY = sampleCompiledTrackHeight(this.compiled, cx);
    const slope = sampleCompiledTrackSlope(this.compiled, cx);
    const deg = (Math.atan(slope) * 180) / Math.PI;
    const modeTag =
      this.tool === 'place'
        ? `PLACE: ${CUSTOM_OBJECT_META[this.placingKind].label.toUpperCase()} (click canvas · Esc cancel)`
        : this.tool === 'select'
        ? 'SELECT'
        : `BRUSH: ${this.tool.toUpperCase()}`;
    this.cursorReadout.textContent =
      `X ${cx.toFixed(1)}m · Y ${wy.toFixed(1)}m · Ground ${groundY.toFixed(1)}m · Slope ${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°  —  ${modeTag}`;
  }

  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (!this.openState) return;
    if (this.isTypingTarget(e.target)) {
      if (e.code === 'Escape') {
        (e.target as HTMLElement).blur();
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.spacePressed = true;
      this.updateCanvasCursor();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.redo();
      return;
    }

    if (e.code === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.libraryOpen) {
        this.closeLibraryModal();
      } else if (this.tool === 'place') {
        this.setTool('select');
      } else {
        this.close();
      }
      return;
    }

    if (e.code === 'KeyB') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
      return;
    }

    if (e.code === 'Delete' || e.code === 'Backspace') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.selectedObjectId) {
        this.deleteObjectById(this.selectedObjectId);
      } else if (this.selectedNodeId) {
        this.deleteNodeById(this.selectedNodeId);
      }
      return;
    }

    if (e.code === 'Digit1') this.setTool('select');
    else if (e.code === 'Digit2') this.setTool('smooth');
    else if (e.code === 'Digit3') this.setTool('hill');
    else if (e.code === 'Digit4') this.setTool('ravine');
    else if (e.code === 'Digit5') this.setTool('flat');
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (e.code === 'Space' && this.spacePressed) {
      this.spacePressed = false;
      this.updateCanvasCursor();
    }
  }

  // ---------- Object & Node Mutation Helpers ----------

  private placeObjectAt(kind: CustomObjectKind, wx: number): void {
    if (kind === 'finish-arch') {
      const clampedX = roundDecimeter(Math.max(MIN_TRACK_GOAL_X, Math.min(MAX_TRACK_GOAL_X, wx)));
      const existing = this.blueprint.objects.find((o) => o.kind === 'finish-arch');
      if (existing) {
        existing.x = clampedX;
        this.selectedObjectId = existing.id;
      } else {
        const added = defaultObjectForKind('finish-arch', clampedX);
        this.blueprint.objects.push(added);
        this.selectedObjectId = added.id;
      }
      this.blueprint.goalX = clampedX;
      this.selectedNodeId = null;
      this.setTool('select');
      this.setActiveTab('inspector');
      this.recompileAndSync(true);
      this.showStatus(`Finish Arch moved to ${Math.round(clampedX)}m`);
      return;
    }

    const obj = defaultObjectForKind(kind, wx);
    this.blueprint.objects.push(obj);
    this.blueprint.objects.sort((a, b) => a.x - b.x);
    this.selectedObjectId = obj.id;
    this.selectedNodeId = null;
    this.setTool('select');
    this.setActiveTab('inspector');
    this.recompileAndSync(true);
    this.showStatus(`Placed ${CUSTOM_OBJECT_META[kind].label} @ ${Math.round(obj.x)}m`);
  }

  private deleteNodeById(nodeId: string): void {
    if (this.blueprint.nodes.length <= 3) {
      this.showStatus('Minimum 3 spline nodes required', '#F59E0B');
      return;
    }
    const idx = this.blueprint.nodes.findIndex((n) => n.id === nodeId);
    if (idx <= 0) {
      this.showStatus('Start anchor (0m) is locked', '#F59E0B');
      return;
    }
    if (this.blueprint.nodes[idx].x <= START_PAD_LOCK_X) {
      this.showStatus('Start pad node is locked flat', '#F59E0B');
      return;
    }
    this.blueprint.nodes.splice(idx, 1);
    if (this.selectedNodeId === nodeId) this.selectedNodeId = null;
    this.recompileAndSync(true);
    this.showStatus('Node removed');
  }

  private deleteObjectById(objId: string): void {
    const idx = this.blueprint.objects.findIndex((o) => o.id === objId);
    if (idx < 0) return;
    const obj = this.blueprint.objects[idx];
    if (obj.kind === 'finish-arch') {
      this.showStatus('Finish Arch cannot be deleted — drag it to adjust goal distance', '#F59E0B');
      return;
    }
    this.blueprint.objects.splice(idx, 1);
    if (this.selectedObjectId === objId) this.selectedObjectId = null;
    this.recompileAndSync(true);
    this.showStatus(`Removed ${CUSTOM_OBJECT_META[obj.kind].shortLabel}`);
  }

  private autoFixFuelGaps(): void {
    let added = 0;
    let guard = 0;
    while (guard++ < 12) {
      const report = validateCustomTrack(this.blueprint);
      if (report.fuelGaps.length === 0) break;
      const gap = report.fuelGaps[0];
      const obj = defaultObjectForKind('fuel-canister', gap.suggestedX);
      this.blueprint.objects.push(obj);
      added++;
    }
    if (added > 0) {
      this.blueprint.objects.sort((a, b) => a.x - b.x);
      this.recompileAndSync(true);
      this.showStatus(`Added ${added} fuel canister${added > 1 ? 's' : ''}`, '#10B981');
    } else {
      this.showStatus('Fuel spacing already clean', '#10B981');
    }
  }

  // ---------- Sidebar Rendering ----------

  private renderSidebar(): void {
    if (this.activeTab === 'objects') {
      this.renderObjectsTab();
    } else if (this.activeTab === 'inspector') {
      this.renderInspectorTab();
    } else {
      this.renderAiTestTab();
    }
  }

  private renderObjectsTab(): void {
    const groups: Array<{ title: string; kinds: CustomObjectKind[] }> = [
      { title: 'Structures', kinds: ['suspension-bridge', 'collapsing-bridge', 'launch-ramp'] },
      { title: 'Pickups & Props', kinds: ['fuel-canister', 'coin-arc', 'prop-cluster'] },
      { title: 'Dynamic Hazards', kinds: ['hazard-boulder', 'hazard-geyser', 'hazard-black-ice'] },
      { title: 'Goal', kinds: ['finish-arch'] },
    ];

    const centerX = Math.round(
      Math.max(32, Math.min(this.blueprint.goalX - 20, this.screenToWorldX(this.canvasW * 0.5)))
    );

    const html = `
      <div class="text-[11px] text-slate-300 leading-relaxed">
        Click any item below to arm <span class="font-bold" style="color:#F2D7EE;">click-to-place</span> on the spline canvas, or press <span class="font-bold">+</span> to drop near center (<span class="tabular-nums">${centerX}m</span>).
      </div>
      ${groups
        .map(
          (g) => `
          <div class="space-y-1.5">
            <div class="text-[10px] font-black uppercase tracking-[0.14em] text-slate-400 pt-1">${g.title}</div>
            ${g.kinds
              .map((kind) => {
                const m = CUSTOM_OBJECT_META[kind];
                const armed = this.tool === 'place' && this.placingKind === kind;
                const count = this.blueprint.objects.filter((o) => o.kind === kind).length;
                return `
                  <div class="flex items-stretch gap-1">
                    <button data-arm="${kind}" type="button"
                      class="flex-1 text-left px-2.5 py-2 rounded border cursor-pointer transition-colors"
                      style="background: ${armed ? 'rgba(165,102,139,0.34)' : 'rgba(9,11,41,0.72)'}; border-color: ${armed ? '#F2D7EE' : 'rgba(165,102,139,0.26)'};">
                      <div class="flex items-center justify-between gap-2">
                        <span class="flex items-center gap-2 font-bold text-[11px] text-slate-100">
                          <span class="w-2.5 h-2.5 rounded-sm shrink-0" style="background:${m.color};"></span>
                          ${escapeHtml(m.label)}
                        </span>
                        <span class="text-[10px] tabular-nums font-bold text-slate-400">${count}</span>
                      </div>
                      <div class="text-[10px] text-slate-400 mt-0.5 leading-snug">${escapeHtml(m.description)}</div>
                    </button>
                    <button data-drop="${kind}" type="button" title="Drop ${escapeHtml(m.label)} at ${centerX}m"
                      class="w-8 shrink-0 rounded border font-black text-sm cursor-pointer hover:brightness-125"
                      style="background: rgba(165,102,139,0.16); border-color: rgba(165,102,139,0.35); color: #F2D7EE;">+</button>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        )
        .join('')}
    `;
    this.sidebarBody.innerHTML = html;

    for (const kind of CUSTOM_OBJECT_KINDS) {
      this.sidebarBody.querySelector(`[data-arm="${kind}"]`)?.addEventListener('click', () => {
        this.placingKind = kind;
        this.setTool('place');
        this.renderObjectsTab();
        this.showStatus(`Click canvas to place ${CUSTOM_OBJECT_META[kind].label}`);
      });
      this.sidebarBody.querySelector(`[data-drop="${kind}"]`)?.addEventListener('click', () => {
        const dropX = this.screenToWorldX(this.canvasW * 0.5);
        this.placeObjectAt(kind, dropX);
      });
    }
  }

  private renderInspectorTab(): void {
    const v = this.validation;
    const selObj = this.selectedObjectId
      ? this.blueprint.objects.find((o) => o.id === this.selectedObjectId) ?? null
      : null;
    const selNodeIdx = this.selectedNodeId
      ? this.blueprint.nodes.findIndex((n) => n.id === this.selectedNodeId)
      : -1;
    const selNode = selNodeIdx >= 0 ? this.blueprint.nodes[selNodeIdx] : null;

    let selectionBlock = `
      <div class="p-2.5 rounded border text-[11px] text-slate-400" style="background: rgba(9,11,41,0.55); border-color: rgba(165,102,139,0.22);">
        Select any spline node or placed object on the canvas to fine-tune its exact coordinates and parameters.
      </div>
    `;

    if (selNode) {
      const locked = selNodeIdx === 0 || selNode.x <= START_PAD_LOCK_X;
      const prevX = selNodeIdx > 0 ? this.blueprint.nodes[selNodeIdx - 1].x + MIN_NODE_SPACING_X : 0;
      const nextX =
        selNodeIdx < this.blueprint.nodes.length - 1
          ? this.blueprint.nodes[selNodeIdx + 1].x - MIN_NODE_SPACING_X
          : MAX_TRACK_X;
      selectionBlock = `
        <div class="p-2.5 rounded border space-y-2" style="background: rgba(165,102,139,0.12); border-color: rgba(242,215,238,0.4);">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-black uppercase tracking-wider" style="color:#F2D7EE;">Spline Node #${selNodeIdx}</span>
            ${
              locked
                ? `<span class="text-[10px] font-bold uppercase text-amber-300">Start Pad Locked</span>`
                : `<button data-ins="del-node" type="button" class="text-[10px] font-bold uppercase text-rose-300 hover:text-rose-200 cursor-pointer">Delete</button>`
            }
          </div>
          <div class="grid grid-cols-2 gap-2 tabular-nums">
            <label class="block">
              <span class="text-[10px] text-slate-400 uppercase font-bold">X (m)</span>
              <input data-ins="node-x" type="number" step="1" min="${prevX.toFixed(1)}" max="${nextX.toFixed(1)}" value="${selNode.x.toFixed(1)}" ${selNodeIdx === 0 ? 'disabled' : ''}
                class="w-full mt-0.5 px-2 py-1 rounded border text-xs font-bold text-white disabled:opacity-50"
                style="background: rgba(9,11,41,0.9); border-color: rgba(165,102,139,0.4);" />
            </label>
            <label class="block">
              <span class="text-[10px] text-slate-400 uppercase font-bold">Y (m)</span>
              <input data-ins="node-y" type="number" step="0.5" min="${MIN_NODE_Y}" max="${MAX_NODE_Y}" value="${selNode.y.toFixed(1)}" ${locked ? 'disabled' : ''}
                class="w-full mt-0.5 px-2 py-1 rounded border text-xs font-bold text-white disabled:opacity-50"
                style="background: rgba(9,11,41,0.9); border-color: rgba(165,102,139,0.4);" />
            </label>
          </div>
        </div>
      `;
    } else if (selObj) {
      const m = CUSTOM_OBJECT_META[selObj.kind];
      let extraControls = '';
      if (selObj.kind === 'suspension-bridge' || selObj.kind === 'collapsing-bridge') {
        const val = selObj.spanM ?? 26;
        extraControls = `
          <label class="block">
            <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300">
              <span>Bridge Span</span><span class="tabular-nums" data-ins-val="span">${val}m</span>
            </div>
            <input data-ins="span" type="range" min="20" max="36" step="1" value="${val}" class="w-full accent-pink-300 cursor-pointer" />
          </label>
        `;
      } else if (selObj.kind === 'launch-ramp') {
        const ang = selObj.angleDeg ?? 16;
        const len = selObj.lengthM ?? 9;
        extraControls = `
          <label class="block">
            <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300">
              <span>Ramp Angle</span><span class="tabular-nums" data-ins-val="angle">${ang}&deg;</span>
            </div>
            <input data-ins="angle" type="range" min="10" max="26" step="1" value="${ang}" class="w-full accent-pink-300 cursor-pointer" />
          </label>
          <label class="block">
            <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300">
              <span>Ramp Length</span><span class="tabular-nums" data-ins-val="len">${len}m</span>
            </div>
            <input data-ins="len" type="range" min="6" max="14" step="1" value="${len}" class="w-full accent-pink-300 cursor-pointer" />
          </label>
        `;
      } else if (selObj.kind === 'coin-arc') {
        const cnt = selObj.coinCount ?? 7;
        const ah = selObj.arcHeightM ?? 1.8;
        extraControls = `
          <label class="block">
            <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300">
              <span>Coin Count</span><span class="tabular-nums" data-ins-val="coins">${cnt}</span>
            </div>
            <input data-ins="coins" type="range" min="5" max="10" step="1" value="${cnt}" class="w-full accent-pink-300 cursor-pointer" />
          </label>
          <label class="block">
            <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300">
              <span>Arc Height</span><span class="tabular-nums" data-ins-val="arch">${ah.toFixed(1)}m</span>
            </div>
            <input data-ins="arch" type="range" min="0.8" max="4.0" step="0.2" value="${ah}" class="w-full accent-pink-300 cursor-pointer" />
          </label>
        `;
      } else if (selObj.kind === 'hazard-black-ice') {
        const zw = selObj.zoneWidthM ?? 28;
        extraControls = `
          <label class="block">
            <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300">
              <span>Ice Strip Length</span><span class="tabular-nums" data-ins-val="icew">${zw}m</span>
            </div>
            <input data-ins="icew" type="range" min="20" max="40" step="1" value="${zw}" class="w-full accent-pink-300 cursor-pointer" />
          </label>
        `;
      }

      selectionBlock = `
        <div class="p-2.5 rounded border space-y-2.5" style="background: rgba(165,102,139,0.12); border-color: rgba(242,215,238,0.4);">
          <div class="flex items-center justify-between gap-2">
            <span class="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider" style="color:#F2D7EE;">
              <span class="w-2.5 h-2.5 rounded-sm" style="background:${m.color};"></span>
              ${escapeHtml(m.label)}
            </span>
            ${
              selObj.kind !== 'finish-arch'
                ? `<button data-ins="del-obj" type="button" class="text-[10px] font-bold uppercase text-rose-300 hover:text-rose-200 cursor-pointer">Delete</button>`
                : ''
            }
          </div>
          <label class="block">
            <div class="flex justify-between text-[10px] font-bold uppercase text-slate-300">
              <span>Position X</span><span class="tabular-nums" data-ins-val="objx">${selObj.x.toFixed(1)}m</span>
            </div>
            <input data-ins="obj-x" type="range" min="${selObj.kind === 'finish-arch' ? MIN_TRACK_GOAL_X : 24}" max="${selObj.kind === 'finish-arch' ? MAX_TRACK_GOAL_X : MAX_TRACK_X - 24}" step="1" value="${selObj.x}" class="w-full accent-pink-300 cursor-pointer" />
          </label>
          ${extraControls}
        </div>
      `;
    }

    this.sidebarBody.innerHTML = `
      ${selectionBlock}

      <!-- Track Goal Distance -->
      <div class="pt-2 border-t space-y-1.5" style="border-color: rgba(165,102,139,0.22);">
        <div class="flex justify-between text-[10px] font-black uppercase tracking-wider text-slate-300">
          <span>Finish Goal Line</span>
          <span class="tabular-nums" style="color:#F2D7EE;" data-ins-val="goal">${Math.round(this.blueprint.goalX)}m</span>
        </div>
        <input data-ins="goal-x" type="range" min="${MIN_TRACK_GOAL_X}" max="${MAX_TRACK_GOAL_X}" step="10" value="${Math.round(this.blueprint.goalX)}" class="w-full accent-pink-300 cursor-pointer" />
      </div>

      <!-- Slope Heatmap Breakdown -->
      <div class="pt-2 border-t space-y-2 tabular-nums" style="border-color: rgba(165,102,139,0.22);">
        <div class="flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-300">
          <span>Slope Profile</span>
          <span style="color:${slopeColorHex(v.maxSlopeDeg)};">Max ${v.maxSlopeDeg.toFixed(1)}&deg;</span>
        </div>
        <div class="h-2.5 w-full rounded overflow-hidden flex" style="background: rgba(9,11,41,0.9);">
          <div style="width:${v.easyPct}%; background:#10B981;"></div>
          <div style="width:${v.steepPct}%; background:#F59E0B;"></div>
          <div style="width:${v.extremePct}%; background:#EF4444;"></div>
        </div>
        <div class="grid grid-cols-3 text-[10px] font-bold">
          <span style="color:#34D399;">Easy ${v.easyPct}%</span>
          <span class="text-center" style="color:#FBBF24;">Steep ${v.steepPct}%</span>
          <span class="text-right" style="color:#F87171;">Cliff ${v.extremePct}%</span>
        </div>
        <div class="grid grid-cols-4 gap-1 pt-1 text-center text-[10px] text-slate-300 border-t" style="border-color: rgba(165,102,139,0.16);">
          <div><div class="font-black text-white">${this.blueprint.nodes.length}</div><div class="text-slate-400">Nodes</div></div>
          <div><div class="font-black text-emerald-300">${v.fuelCount}</div><div class="text-slate-400">Fuel</div></div>
          <div><div class="font-black text-sky-300">${v.bridgeCount}</div><div class="text-slate-400">Bridges</div></div>
          <div><div class="font-black text-rose-300">${v.hazardCount}</div><div class="text-slate-400">Hazards</div></div>
        </div>
      </div>

      <!-- Real-Time Validator Checklist -->
      <div class="pt-2 border-t space-y-1.5" style="border-color: rgba(165,102,139,0.22);">
        <div class="flex items-center justify-between">
          <span class="text-[10px] font-black uppercase tracking-wider text-slate-300">Track Validator</span>
          ${
            v.fuelGaps.length > 0
              ? `<button data-ins="autofix-fuel" type="button" class="text-[10px] font-bold uppercase px-2 py-0.5 rounded border cursor-pointer hover:brightness-110"
                  style="background: rgba(16,185,129,0.18); border-color: rgba(16,185,129,0.55); color: #A7F3D0;">+ Fix Fuel</button>`
              : ''
          }
        </div>
        <div class="space-y-1">
          ${v.messages
            .slice(0, 8)
            .map((m, idx) => {
              const color =
                m.severity === 'error'
                  ? '#FCA5A5'
                  : m.severity === 'warn'
                  ? '#FCD34D'
                  : '#6EE7B7';
              const border =
                m.severity === 'error'
                  ? 'rgba(239,68,68,0.45)'
                  : m.severity === 'warn'
                  ? 'rgba(245,158,11,0.4)'
                  : 'rgba(16,185,129,0.4)';
              return `
                <div class="px-2 py-1.5 rounded border flex items-center justify-between gap-2 text-[11px]"
                  style="background: rgba(9,11,41,0.68); border-color: ${border}; color: ${color};">
                  <span class="leading-snug">${escapeHtml(m.text)}</span>
                  ${
                    m.focusX !== undefined
                      ? `<button data-jump="${idx}" type="button" class="text-[10px] font-black uppercase underline shrink-0 cursor-pointer">Go</button>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;

    // Wire inspector events
    this.sidebarBody.querySelector('[data-ins="del-node"]')?.addEventListener('click', () => {
      if (this.selectedNodeId) this.deleteNodeById(this.selectedNodeId);
    });
    this.sidebarBody.querySelector('[data-ins="del-obj"]')?.addEventListener('click', () => {
      if (this.selectedObjectId) this.deleteObjectById(this.selectedObjectId);
    });

    const nodeXInput = this.sidebarBody.querySelector('[data-ins="node-x"]') as HTMLInputElement | null;
    const nodeYInput = this.sidebarBody.querySelector('[data-ins="node-y"]') as HTMLInputElement | null;
    if (nodeXInput && selNode) {
      nodeXInput.addEventListener('change', () => {
        const val = Number(nodeXInput.value);
        if (Number.isFinite(val)) {
          selNode.x = roundDecimeter(val);
          this.recompileAndSync(true);
        }
      });
    }
    if (nodeYInput && selNode) {
      nodeYInput.addEventListener('change', () => {
        const val = Number(nodeYInput.value);
        if (Number.isFinite(val)) {
          selNode.y = roundDecimeter(Math.max(MIN_NODE_Y, Math.min(MAX_NODE_Y, val)));
          this.recompileAndSync(true);
        }
      });
    }

    const bindRange = (
      attr: string,
      valAttr: string,
      fmt: (n: number) => string,
      apply: (n: number) => void
    ) => {
      const inp = this.sidebarBody.querySelector(`[data-ins="${attr}"]`) as HTMLInputElement | null;
      const lbl = this.sidebarBody.querySelector(`[data-ins-val="${valAttr}"]`) as HTMLElement | null;
      if (!inp) return;
      inp.addEventListener('input', () => {
        const n = Number(inp.value);
        if (lbl) lbl.textContent = fmt(n);
        apply(n);
        this.recompileAndSync(false, false);
      });
      inp.addEventListener('change', () => {
        this.blueprint.objects.sort((a, b) => a.x - b.x);
        this.recompileAndSync(true, true);
      });
    };

    if (selObj) {
      bindRange('obj-x', 'objx', (n) => `${n.toFixed(1)}m`, (n) => {
        selObj.x = roundDecimeter(n);
        if (selObj.kind === 'finish-arch') this.blueprint.goalX = selObj.x;
      });
      bindRange('span', 'span', (n) => `${Math.round(n)}m`, (n) => {
        selObj.spanM = Math.round(n);
      });
      bindRange('angle', 'angle', (n) => `${Math.round(n)}°`, (n) => {
        selObj.angleDeg = Math.round(n);
      });
      bindRange('len', 'len', (n) => `${Math.round(n)}m`, (n) => {
        selObj.lengthM = Math.round(n);
      });
      bindRange('coins', 'coins', (n) => `${Math.round(n)}`, (n) => {
        selObj.coinCount = Math.round(n);
      });
      bindRange('arch', 'arch', (n) => `${n.toFixed(1)}m`, (n) => {
        selObj.arcHeightM = roundDecimeter(n);
      });
      bindRange('icew', 'icew', (n) => `${Math.round(n)}m`, (n) => {
        selObj.zoneWidthM = Math.round(n);
      });
    }

    bindRange('goal-x', 'goal', (n) => `${Math.round(n)}m`, (n) => {
      const gx = roundDecimeter(Math.max(MIN_TRACK_GOAL_X, Math.min(MAX_TRACK_GOAL_X, n)));
      this.blueprint.goalX = gx;
      const arch = this.blueprint.objects.find((o) => o.kind === 'finish-arch');
      if (arch) arch.x = gx;
      // Auto-extend last node smoothly if goal moves past it
      const last = this.blueprint.nodes[this.blueprint.nodes.length - 1];
      if (last && gx + 60 > last.x) {
        this.blueprint.nodes.push({
          id: makeTrackUid('n'),
          x: Math.min(MAX_TRACK_X, gx + 100),
          y: last.y,
        });
      }
    });

    this.sidebarBody.querySelector('[data-ins="autofix-fuel"]')?.addEventListener('click', () => {
      this.autoFixFuelGaps();
    });

    v.messages.slice(0, 8).forEach((m, idx) => {
      if (m.focusX === undefined) return;
      this.sidebarBody.querySelector(`[data-jump="${idx}"]`)?.addEventListener('click', () => {
        this.focusWorldX(m.focusX!, 1.1);
      });
    });
  }

  private renderAiTestTab(): void {
    const r = this.aiResult;
    const resultBlock = r
      ? `
        <div class="p-3 rounded border space-y-2.5 tabular-nums"
          style="background: ${r.passed ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.14)'}; border-color: ${r.passed ? 'rgba(16,185,129,0.55)' : 'rgba(239,68,68,0.55)'};">
          <div class="flex items-center justify-between">
            <span class="text-xs font-black uppercase tracking-wider" style="color:${r.passed ? '#6EE7B7' : '#FCA5A5'};">
              ${r.passed ? 'PASS · FINISH CLEARED' : `FAIL · ${r.endReason.toUpperCase()}`}
            </span>
            <span class="text-[10px] text-slate-300">${r.elapsedWallMs.toFixed(0)}ms sim</span>
          </div>
          <p class="text-[11px] text-slate-200 leading-snug">${escapeHtml(r.summary)}</p>
          <div class="grid grid-cols-2 gap-x-3 gap-y-1.5 pt-1 border-t text-[11px]" style="border-color: rgba(255,255,255,0.12);">
            <div class="flex justify-between"><span class="text-slate-400">Distance</span><span class="font-bold text-white">${r.maxDistanceM.toFixed(0)} / ${Math.round(r.goalX)}m</span></div>
            <div class="flex justify-between"><span class="text-slate-400">Time</span><span class="font-bold text-white">${r.finishTimeSec !== null ? `${r.finishTimeSec.toFixed(2)}s` : '—'}</span></div>
            <div class="flex justify-between"><span class="text-slate-400">Top Speed</span><span class="font-bold text-cyan-300">${r.peakSpeedKmh.toFixed(0)} km/h</span></div>
            <div class="flex justify-between"><span class="text-slate-400">Fuel Left</span><span class="font-bold text-emerald-300">${r.fuelLeftPct.toFixed(0)}%</span></div>
            <div class="flex justify-between"><span class="text-slate-400">Fuel Pickups</span><span class="font-bold text-white">${r.fuelCollectedCount}</span></div>
            <div class="flex justify-between"><span class="text-slate-400">Flips</span><span class="font-bold text-amber-300">${r.flipsLanded}</span></div>
            <div class="flex justify-between"><span class="text-slate-400">Max Stall</span><span class="font-bold text-white">${r.maxStallSec.toFixed(1)}s</span></div>
            <div class="flex justify-between"><span class="text-slate-400">AI Switch</span><span class="font-bold text-white">${r.stateTransitionsPerSec.toFixed(2)}/s</span></div>
          </div>
          <div class="flex items-center gap-2 pt-1">
            ${
              r.failX !== null
                ? `<button data-ai="jump-fail" type="button" class="flex-1 py-1.5 rounded border text-[10px] font-black uppercase cursor-pointer"
                    style="background: rgba(239,68,68,0.22); border-color: rgba(239,68,68,0.55); color: #FECACA;">Jump to ${Math.round(r.failX)}m</button>`
                : ''
            }
            <button data-ai="toggle-trace" type="button" class="flex-1 py-1.5 rounded border text-[10px] font-bold uppercase cursor-pointer"
              style="border-color: rgba(242,215,238,0.3); color: #F2D7EE;">${this.showAiTrace ? 'Hide Trace' : 'Show Trace'}</button>
          </div>
        </div>
      `
      : `
        <div class="p-3 rounded border text-[11px] text-slate-300 leading-relaxed" style="background: rgba(9,11,41,0.62); border-color: rgba(165,102,139,0.25);">
          Runs a deterministic headless <span class="font-bold text-white">120 Hz</span> physics simulation across your exact custom spline, bridges, ramps, fuel canisters, and hazards — plotting a velocity-colored path and failure pin directly on the 2D canvas.
        </div>
      `;

    this.sidebarBody.innerHTML = `
      <div class="space-y-2.5">
        <label class="block">
          <span class="text-[10px] font-black uppercase tracking-wider text-slate-400">Test Vehicle</span>
          <select data-ai="vehicle" class="w-full mt-1 px-2.5 py-1.5 rounded border text-xs font-semibold text-white cursor-pointer"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.4);">
            ${VEHICLE_ORDER.map(
              (id) =>
                `<option value="${id}" ${id === this.aiVehicleId ? 'selected' : ''}>${escapeHtml(VEHICLES[id].name)}</option>`
            ).join('')}
          </select>
        </label>
        <label class="block">
          <span class="text-[10px] font-black uppercase tracking-wider text-slate-400">AI Personality</span>
          <select data-ai="personality" class="w-full mt-1 px-2.5 py-1.5 rounded border text-xs font-semibold text-white cursor-pointer"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.4);">
            ${(['safe-explorer', 'stunt-showman', 'speedrunner'] as AiPersonalityId[])
              .map(
                (id) =>
                  `<option value="${id}" ${id === this.aiPersonality ? 'selected' : ''}>${escapeHtml(AI_PERSONALITIES[id].label)}</option>`
              )
              .join('')}
          </select>
        </label>
        <label class="block">
          <span class="text-[10px] font-black uppercase tracking-wider text-slate-400">Hazards</span>
          <select data-ai="hazards" class="w-full mt-1 px-2.5 py-1.5 rounded border text-xs font-semibold text-white cursor-pointer"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.4);">
            <option value="standard" ${this.aiHazardIntensity === 'standard' ? 'selected' : ''}>Standard</option>
            <option value="extreme" ${this.aiHazardIntensity === 'extreme' ? 'selected' : ''}>Extreme</option>
            <option value="off" ${this.aiHazardIntensity === 'off' ? 'selected' : ''}>Off</option>
          </select>
        </label>

        <button data-ai="run" type="button"
          class="w-full py-2.5 rounded text-xs font-black uppercase tracking-wider cursor-pointer transition-all hover:brightness-110"
          style="background: linear-gradient(135deg, #10B981 0%, #34D399 100%); color: #052E16; box-shadow: 0 3px 14px rgba(16,185,129,0.35);">
          Run 1-Click AI Stress-Test
        </button>

        ${resultBlock}

        <div class="pt-2 border-t text-[10px] text-slate-400 flex items-center justify-between" style="border-color: rgba(165,102,139,0.2);">
          <span>Trace Speed</span>
          <span class="flex items-center gap-2 font-bold">
            <span style="color:#EF4444;">&lt;32</span>
            <span style="color:#F59E0B;">32+</span>
            <span style="color:#10B981;">62+</span>
            <span style="color:#22D3EE;">95+ km/h</span>
          </span>
        </div>
      </div>
    `;

    (this.sidebarBody.querySelector('[data-ai="vehicle"]') as HTMLSelectElement)?.addEventListener(
      'change',
      (e) => {
        this.aiVehicleId = (e.target as HTMLSelectElement).value as VehicleId;
      }
    );
    (this.sidebarBody.querySelector('[data-ai="personality"]') as HTMLSelectElement)?.addEventListener(
      'change',
      (e) => {
        this.aiPersonality = (e.target as HTMLSelectElement).value as AiPersonalityId;
      }
    );
    (this.sidebarBody.querySelector('[data-ai="hazards"]') as HTMLSelectElement)?.addEventListener(
      'change',
      (e) => {
        this.aiHazardIntensity = (e.target as HTMLSelectElement).value as HazardIntensity;
      }
    );
    this.sidebarBody.querySelector('[data-ai="run"]')?.addEventListener('click', () => {
      this.triggerAiStressTest();
    });
    this.sidebarBody.querySelector('[data-ai="jump-fail"]')?.addEventListener('click', () => {
      if (this.aiResult?.failX !== null && this.aiResult?.failX !== undefined) {
        this.focusWorldX(this.aiResult.failX, 1.25);
      }
    });
    this.sidebarBody.querySelector('[data-ai="toggle-trace"]')?.addEventListener('click', () => {
      this.showAiTrace = !this.showAiTrace;
      this.renderAiTestTab();
      this.requestDraw();
    });
  }

  // ---------- Library & Share Modal ----------

  private openLibraryModal(): void {
    this.libraryOpen = true;
    this.renderLibraryModal();
    this.libraryModal.classList.remove('hidden');
    this.libraryModal.classList.add('flex');
  }

  private closeLibraryModal(): void {
    this.libraryOpen = false;
    this.libraryModal.classList.add('hidden');
    this.libraryModal.classList.remove('flex');
  }

  private renderLibraryModal(feedback?: { text: string; color: string }): void {
    const builtIns = this.store.listBuiltIn();
    const saved = this.store.listSaved();
    const shareCode = encodeTrackBlueprint(this.blueprint);

    this.libraryBody.innerHTML = `
      ${
        feedback
          ? `<div class="px-3 py-2 rounded border text-[11px] font-bold" style="background: rgba(9,11,41,0.8); border-color: ${feedback.color}; color: ${feedback.color};">${escapeHtml(feedback.text)}</div>`
          : ''
      }

      <!-- Quick Save / New Actions -->
      <div class="flex flex-wrap items-center gap-2">
        <button data-lib="save" type="button"
          class="px-3 py-1.5 rounded text-[11px] font-black uppercase tracking-wider cursor-pointer"
          style="background: #A5668B; color: #0E103D;">
          ${this.blueprint.builtIn ? 'Save to Library' : 'Save Current'}
        </button>
        <button data-lib="save-copy" type="button"
          class="px-3 py-1.5 rounded border text-[11px] font-bold uppercase tracking-wider cursor-pointer hover:bg-white/10"
          style="border-color: rgba(165,102,139,0.5); color: #F2D7EE;">Save Copy</button>
        <button data-lib="new-blank" type="button"
          class="px-3 py-1.5 rounded border text-[11px] font-bold uppercase tracking-wider cursor-pointer hover:bg-white/10"
          style="border-color: rgba(165,102,139,0.35); color: #CBD5E1;">New Blank Track</button>
        <button data-lib="procedural" type="button"
          class="ml-auto px-3 py-1.5 rounded border text-[11px] font-bold uppercase tracking-wider cursor-pointer hover:bg-white/10"
          style="border-color: rgba(248,113,113,0.45); color: #FECACA;">Return to Procedural World</button>
      </div>

      <!-- 3 Built-In Showcase Tracks -->
      <section class="space-y-2">
        <div class="text-[10px] font-black uppercase tracking-[0.14em]" style="color:#F2D7EE;">Built-In Showcase Tracks (Autoplay Verified)</div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          ${builtIns
            .map(
              (t) => `
              <div class="p-2.5 rounded-lg border flex flex-col justify-between gap-2"
                style="background: rgba(9,11,41,0.78); border-color: ${t.id === this.blueprint.id ? '#F2D7EE' : 'rgba(165,102,139,0.32)'};">
                <div>
                  <div class="font-black text-xs text-white truncate">${escapeHtml(t.name)}</div>
                  <div class="text-[10px] text-slate-300/90 mt-0.5 truncate">${escapeHtml(BIOMES[t.biomeId].name)}</div>
                  <div class="text-[10px] text-slate-400 tabular-nums">${Math.round(t.goalX)}m · ${t.objects.length} objects</div>
                </div>
                <div class="flex gap-1.5">
                  <button data-lib-load="${t.id}" type="button"
                    class="flex-1 py-1 rounded border text-[10px] font-bold uppercase cursor-pointer hover:bg-white/10"
                    style="border-color: rgba(165,102,139,0.45); color: #F2D7EE;">Edit</button>
                  <button data-lib-play="${t.id}" type="button"
                    class="flex-1 py-1 rounded text-[10px] font-black uppercase cursor-pointer"
                    style="background: rgba(16,185,129,0.22); color: #A7F3D0;">Play</button>
                </div>
              </div>
            `
            )
            .join('')}
        </div>
      </section>

      <!-- Saved User Library (12 slots) -->
      <section class="space-y-2">
        <div class="flex items-center justify-between text-[10px] font-black uppercase tracking-[0.14em] text-slate-300">
          <span>Saved Tracks</span>
          <span class="tabular-nums">${saved.length} / ${MAX_SAVED_CUSTOM_TRACKS} slots</span>
        </div>
        ${
          saved.length === 0
            ? `<div class="p-3 rounded border text-[11px] text-slate-400" style="background: rgba(9,11,41,0.5); border-color: rgba(165,102,139,0.2);">No saved tracks yet. Click "Save to Library" above to store your custom build locally.</div>`
            : `<div class="space-y-1.5">
                ${saved
                  .map(
                    (t) => `
                    <div class="px-3 py-2 rounded border flex items-center justify-between gap-2"
                      style="background: rgba(9,11,41,0.72); border-color: ${t.id === this.blueprint.id ? '#F2D7EE' : 'rgba(165,102,139,0.25)'};">
                      <div class="min-w-0">
                        <div class="font-bold text-xs text-white truncate">${escapeHtml(t.name)}</div>
                        <div class="text-[10px] text-slate-400 tabular-nums">${escapeHtml(BIOMES[t.biomeId].name)} · ${Math.round(t.goalX)}m · ${t.nodes.length} nodes · ${t.objects.length} objs</div>
                      </div>
                      <div class="flex items-center gap-1.5 shrink-0">
                        <button data-lib-load="${t.id}" type="button" class="px-2.5 py-1 rounded border text-[10px] font-bold uppercase cursor-pointer hover:bg-white/10"
                          style="border-color: rgba(165,102,139,0.4); color: #F2D7EE;">Load</button>
                        <button data-lib-play="${t.id}" type="button" class="px-2.5 py-1 rounded text-[10px] font-black uppercase cursor-pointer"
                          style="background: rgba(16,185,129,0.22); color: #A7F3D0;">Play</button>
                        <button data-lib-del="${t.id}" type="button" class="px-2 py-1 rounded text-[10px] font-bold uppercase text-rose-300 hover:bg-rose-500/20 cursor-pointer">Del</button>
                      </div>
                    </div>
                  `
                  )
                  .join('')}
              </div>`
        }
      </section>

      <!-- Shareable Blueprint Code (APEX1-...) -->
      <section class="space-y-2 pt-2 border-t" style="border-color: rgba(165,102,139,0.28);">
        <div class="flex items-center justify-between text-[10px] font-black uppercase tracking-[0.14em] text-slate-300">
          <span>Export Blueprint Code</span>
          <span class="tabular-nums text-slate-400">${shareCode.length} chars · FNV-16 verified</span>
        </div>
        <div class="flex gap-2">
          <input data-lib="export-code" type="text" readonly value="${escapeHtml(shareCode)}"
            class="flex-1 px-2.5 py-1.5 rounded border font-mono text-[10px] text-slate-200 select-all"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.35);" />
          <button data-lib="copy-code" type="button"
            class="px-3 py-1.5 rounded border text-[11px] font-bold uppercase cursor-pointer shrink-0 hover:brightness-110"
            style="background: rgba(165,102,139,0.25); border-color: rgba(165,102,139,0.55); color: #F2D7EE;">Copy</button>
        </div>

        <div class="text-[10px] font-black uppercase tracking-[0.14em] text-slate-300 pt-1">Import Blueprint Code</div>
        <div class="flex gap-2">
          <input data-lib="import-code" type="text" placeholder="Paste APEX1-... code here"
            class="flex-1 px-2.5 py-1.5 rounded border font-mono text-[10px] text-white outline-none"
            style="background: rgba(9,11,41,0.92); border-color: rgba(165,102,139,0.35);" />
          <button data-lib="import-btn" type="button"
            class="px-3 py-1.5 rounded text-[11px] font-black uppercase cursor-pointer shrink-0"
            style="background: #F2D7EE; color: #0E103D;">Import</button>
        </div>
      </section>
    `;

    this.libraryBody.querySelector('[data-lib="save"]')?.addEventListener('click', () => {
      const res = this.store.save(this.blueprint, false);
      if (res.ok && res.saved) {
        this.blueprint = cloneTrackBlueprint(res.saved);
        this.syncHeaderFromBlueprint();
        this.renderLibraryModal({ text: `Saved "${res.saved.name}" to library.`, color: '#6EE7B7' });
      } else {
        this.renderLibraryModal({ text: res.error || 'Save failed.', color: '#FCA5A5' });
      }
    });

    this.libraryBody.querySelector('[data-lib="save-copy"]')?.addEventListener('click', () => {
      const copy = cloneTrackBlueprint(this.blueprint);
      copy.name = `${copy.name.slice(0, 26)} Copy`;
      const res = this.store.save(copy, true);
      if (res.ok && res.saved) {
        this.blueprint = cloneTrackBlueprint(res.saved);
        this.syncHeaderFromBlueprint();
        this.renderLibraryModal({ text: `Saved copy "${res.saved.name}".`, color: '#6EE7B7' });
      } else {
        this.renderLibraryModal({ text: res.error || 'Save copy failed.', color: '#FCA5A5' });
      }
    });

    this.libraryBody.querySelector('[data-lib="new-blank"]')?.addEventListener('click', () => {
      this.loadBlueprintIntoEditor(createBlankTrackBlueprint(), true);
      this.closeLibraryModal();
      this.showStatus('Created new blank ridge');
    });

    this.libraryBody.querySelector('[data-lib="procedural"]')?.addEventListener('click', () => {
      this.activePlayedTrackId = null;
      this.lastRunPinX = null;
      this.close();
      this.callbacks.onReturnToProcedural();
    });

    this.libraryBody.querySelectorAll('[data-lib-load]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).getAttribute('data-lib-load')!;
        const bp = this.store.getById(id);
        if (bp) {
          this.loadBlueprintIntoEditor(bp, true);
          this.closeLibraryModal();
          this.showStatus(`Loaded "${bp.name}"`);
        }
      });
    });

    this.libraryBody.querySelectorAll('[data-lib-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).getAttribute('data-lib-play')!;
        const bp = this.store.getById(id);
        if (bp) {
          this.loadBlueprintIntoEditor(bp, true);
          this.activePlayedTrackId = bp.id;
          this.close();
          this.callbacks.onPlayTrack(bp, false);
        }
      });
    });

    this.libraryBody.querySelectorAll('[data-lib-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = (btn as HTMLElement).getAttribute('data-lib-del')!;
        this.store.delete(id);
        this.renderLibraryModal({ text: 'Deleted saved track slot.', color: '#FCD34D' });
      });
    });

    this.libraryBody.querySelector('[data-lib="copy-code"]')?.addEventListener('click', () => {
      const inp = this.libraryBody.querySelector('[data-lib="export-code"]') as HTMLInputElement;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(inp.value)
          .then(() =>
            this.renderLibraryModal({ text: 'Blueprint code copied to clipboard!', color: '#6EE7B7' })
          )
          .catch(() => {
            inp.focus();
            inp.select();
            this.renderLibraryModal({ text: 'Selected code — press Ctrl+C to copy.', color: '#FCD34D' });
          });
      } else {
        inp.focus();
        inp.select();
        this.renderLibraryModal({ text: 'Selected code — press Ctrl+C to copy.', color: '#FCD34D' });
      }
    });

    this.libraryBody.querySelector('[data-lib="import-btn"]')?.addEventListener('click', () => {
      const inp = this.libraryBody.querySelector('[data-lib="import-code"]') as HTMLInputElement;
      const decoded = decodeTrackBlueprint(inp.value);
      if (!decoded.ok) {
        this.renderLibraryModal({ text: decoded.error, color: '#FCA5A5' });
        return;
      }
      this.loadBlueprintIntoEditor(decoded.blueprint, true);
      this.closeLibraryModal();
      this.showStatus(`Imported "${decoded.blueprint.name}"`, '#10B981');
    });
  }

  // ---------- High-DPI 2D Canvas Renderer ----------

  private requestDraw(): void {
    this.needsDraw = true;
  }

  private startDrawLoop(): void {
    if (this.rafId !== null) return;
    const tick = () => {
      if (!this.openState) {
        this.rafId = null;
        return;
      }
      if (this.needsDraw) {
        this.needsDraw = false;
        this.drawMainCanvas();
        this.drawMinimap();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private drawMainCanvas(): void {
    const ctx = this.ctx;
    const w = this.canvasW;
    const h = this.canvasH;
    if (w < 10 || h < 10) return;

    // Deep midnight drafting background
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, '#0A0D31');
    bgGrad.addColorStop(1, '#070921');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const rulerW = 48;
    const bottomBarH = 22;
    const minWX = Math.max(-20, this.screenToWorldX(rulerW));
    const maxWX = Math.min(MAX_TRACK_X + 40, this.screenToWorldX(w));
    const minWY = this.screenToWorldY(h - bottomBarH);
    const maxWY = this.screenToWorldY(0);

    ctx.save();
    ctx.beginPath();
    ctx.rect(rulerW, 0, w - rulerW, h - bottomBarH);
    ctx.clip();

    // 1. Grid: 10m minor (when zoomed in enough) & 50m major
    if (this.pxPerM >= 1.55) {
      ctx.strokeStyle = 'rgba(165, 102, 139, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const start10 = Math.floor(minWX / 10) * 10;
      for (let x = start10; x <= maxWX; x += 10) {
        if (x % 50 === 0) continue;
        const sx = Math.round(this.worldToScreenX(x)) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, h - bottomBarH);
      }
      const startY10 = Math.floor(minWY / 5) * 5;
      for (let y = startY10; y <= maxWY; y += 5) {
        if (y % 10 === 0) continue;
        const sy = Math.round(this.worldToScreenY(y)) + 0.5;
        ctx.moveTo(rulerW, sy);
        ctx.lineTo(w, sy);
      }
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(165, 102, 139, 0.21)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const majorStepX = this.pxPerM < 0.9 ? 100 : 50;
    const startMajorX = Math.floor(minWX / majorStepX) * majorStepX;
    for (let x = startMajorX; x <= maxWX; x += majorStepX) {
      const sx = Math.round(this.worldToScreenX(x)) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h - bottomBarH);
    }
    const majorStepY = this.pxPerY < 2.2 ? 20 : 10;
    const startMajorY = Math.floor(minWY / majorStepY) * majorStepY;
    for (let y = startMajorY; y <= maxWY; y += majorStepY) {
      const sy = Math.round(this.worldToScreenY(y)) + 0.5;
      ctx.moveTo(rulerW, sy);
      ctx.lineTo(w, sy);
    }
    ctx.stroke();

    // Sea-level Y = 0 baseline
    const y0Screen = this.worldToScreenY(0);
    ctx.strokeStyle = 'rgba(242, 215, 238, 0.26)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(rulerW, y0Screen);
    ctx.lineTo(w, y0Screen);
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Locked Flat Start Pad band (0m..18m)
    const padX0 = this.worldToScreenX(0);
    const padX1 = this.worldToScreenX(START_PAD_VISUAL_X);
    ctx.fillStyle = 'rgba(16, 185, 129, 0.10)';
    ctx.fillRect(padX0, 0, Math.max(1, padX1 - padX0), h - bottomBarH);
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
    ctx.beginPath();
    ctx.moveTo(padX0, 0);
    ctx.lineTo(padX0, h - bottomBarH);
    ctx.moveTo(padX1, 0);
    ctx.lineTo(padX1, h - bottomBarH);
    ctx.stroke();
    if (padX1 - padX0 > 24) {
      ctx.fillStyle = '#6EE7B7';
      ctx.font = '700 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('START', (padX0 + padX1) * 0.5, 16);
      ctx.fillText('LOCK', (padX0 + padX1) * 0.5, 27);
    }

    // 3. Past-goal shaded region
    const goalSX = this.worldToScreenX(this.blueprint.goalX);
    if (goalSX < w) {
      ctx.fillStyle = 'rgba(242, 215, 238, 0.04)';
      ctx.fillRect(Math.max(rulerW, goalSX), 0, w - Math.max(rulerW, goalSX), h - bottomBarH);
    }

    // 4. Filled Terrain Profile (tinted subtly by biome)
    const biome = BIOMES[this.blueprint.biomeId];
    const sampleStep = Math.max(0.5, Math.min(2.5, 1.8 / this.pxPerM));
    const drawStartX = Math.max(0, Math.floor(minWX / sampleStep) * sampleStep);
    const drawEndX = Math.min(this.compiled.maxX, Math.ceil(maxWX / sampleStep) * sampleStep);

    if (drawEndX > drawStartX) {
      const fillGrad = ctx.createLinearGradient(0, this.worldToScreenY(this.validation.maxElevationM + 6), 0, h - bottomBarH);
      fillGrad.addColorStop(0, `${biome.sunColor}38`);
      fillGrad.addColorStop(0.5, 'rgba(38, 30, 82, 0.55)');
      fillGrad.addColorStop(1, 'rgba(10, 12, 38, 0.92)');
      ctx.fillStyle = fillGrad;
      ctx.beginPath();
      ctx.moveTo(this.worldToScreenX(drawStartX), h - bottomBarH);
      for (let x = drawStartX; x <= drawEndX; x += sampleStep) {
        ctx.lineTo(this.worldToScreenX(x), this.worldToScreenY(sampleCompiledTrackHeight(this.compiled, x)));
      }
      ctx.lineTo(this.worldToScreenX(drawEndX), h - bottomBarH);
      ctx.closePath();
      ctx.fill();

      // 5. Real-time Slope Heatmap Spline Stroke
      const bridges = this.blueprint.objects.filter(
        (o) => o.kind === 'suspension-bridge' || o.kind === 'collapsing-bridge'
      );
      const isCarved = (wx: number): boolean =>
        bridges.some((b) => wx > b.x + 0.6 && wx < b.x + (b.spanM ?? 26) - 0.6);

      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      for (let x = drawStartX; x < drawEndX; x += sampleStep) {
        const x1 = Math.min(drawEndX, x + sampleStep);
        const y0 = sampleCompiledTrackHeight(this.compiled, x);
        const y1 = sampleCompiledTrackHeight(this.compiled, x1);
        const xm = (x + x1) * 0.5;
        if (isCarved(xm)) {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
          ctx.lineWidth = 1.8;
        } else {
          const deg = (Math.abs(Math.atan(sampleCompiledTrackSlope(this.compiled, xm))) * 180) / Math.PI;
          ctx.strokeStyle = slopeColorHex(deg);
          ctx.lineWidth = 3.2;
        }
        ctx.beginPath();
        ctx.moveTo(this.worldToScreenX(x), this.worldToScreenY(y0));
        ctx.lineTo(this.worldToScreenX(x1), this.worldToScreenY(y1));
        ctx.stroke();
      }
    }

    // 6. Fuel-Gap Validator Brackets
    for (const fg of this.validation.fuelGaps) {
      if (fg.endX < minWX || fg.startX > maxWX) continue;
      const sx0 = this.worldToScreenX(fg.startX);
      const sx1 = this.worldToScreenX(fg.endX);
      const peakY = Math.max(
        sampleCompiledTrackHeight(this.compiled, fg.startX),
        sampleCompiledTrackHeight(this.compiled, fg.suggestedX),
        sampleCompiledTrackHeight(this.compiled, fg.endX)
      );
      const sy = Math.max(38, this.worldToScreenY(peakY + 11));
      const color = fg.severity === 'error' ? '#EF4444' : '#F59E0B';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(sx0, sy + 7);
      ctx.lineTo(sx0, sy);
      ctx.lineTo(sx1, sy);
      ctx.lineTo(sx1, sy + 7);
      ctx.stroke();
      ctx.setLineDash([]);

      const label = `${Math.round(fg.gapM)}m FUEL GAP`;
      ctx.font = '800 10px sans-serif';
      const tw = ctx.measureText(label).width + 10;
      const midSX = (sx0 + sx1) * 0.5;
      ctx.fillStyle = 'rgba(9,11,41,0.92)';
      ctx.fillRect(midSX - tw * 0.5, sy - 16, tw, 15);
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.fillText(label, midSX, sy - 5);
    }

    // 7. Placed Objects (All 10 CustomObjectKind visual footprints)
    for (const obj of this.blueprint.objects) {
      this.drawObject(ctx, obj, obj.id === this.selectedObjectId, obj.id === this.hoverObjectId);
    }

    // Ghost preview when arming object placement
    if (this.tool === 'place' && this.hoverWorldX !== null) {
      ctx.save();
      ctx.globalAlpha = 0.62;
      const preview = defaultObjectForKind(this.placingKind, this.hoverWorldX, '__preview__');
      this.drawObject(ctx, preview, true, false);
      ctx.restore();
    }

    // 8. Autoplay AI Stress-Test Velocity Trace Overlay
    if (this.aiResult && this.showAiTrace && this.aiResult.trace.length >= 2) {
      const tr = this.aiResult.trace;
      ctx.lineWidth = 2.6;
      for (let i = 0; i < tr.length - 1; i++) {
        const a = tr[i];
        const b = tr[i + 1];
        if (b.x < minWX || a.x > maxWX) continue;
        ctx.strokeStyle = velocityColor((a.speedKmh + b.speedKmh) * 0.5);
        ctx.beginPath();
        ctx.moveTo(this.worldToScreenX(a.x), this.worldToScreenY(a.y + 0.8));
        ctx.lineTo(this.worldToScreenX(b.x), this.worldToScreenY(b.y + 0.8));
        ctx.stroke();
      }
      if (this.aiResult.failX !== null) {
        const fx = this.worldToScreenX(this.aiResult.failX);
        const fy = this.worldToScreenY((this.aiResult.failY ?? sampleCompiledTrackHeight(this.compiled, this.aiResult.failX)) + 1.2);
        ctx.fillStyle = '#EF4444';
        ctx.beginPath();
        ctx.arc(fx, fy, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#FEE2E2';
        ctx.font = '800 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`AI ${this.aiResult.endReason.toUpperCase()} @ ${Math.round(this.aiResult.failX)}m`, fx, fy - 12);
      }
    }

    // 9. Last Run Pin (where test-drive stopped)
    if (this.lastRunPinX !== null && this.lastRunPinX >= minWX - 20 && this.lastRunPinX <= maxWX + 20) {
      const px = this.worldToScreenX(this.lastRunPinX);
      const py = this.worldToScreenY(this.getDisplaySurfaceY(this.lastRunPinX));
      ctx.strokeStyle = '#F2D7EE';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px, Math.max(24, py - 44));
      ctx.stroke();
      ctx.setLineDash([]);

      const pinY = Math.max(24, py - 44);
      const label = `LAST RUN ${Math.round(this.lastRunPinX)}m`;
      ctx.font = '800 9px sans-serif';
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = '#A5668B';
      ctx.fillRect(px - tw * 0.5, pinY - 14, tw, 15);
      ctx.fillStyle = '#0E103D';
      ctx.textAlign = 'center';
      ctx.fillText(label, px, pinY - 3.5);
    }

    // 10. Sculpt Brush Radius Ring
    if (this.tool !== 'select' && this.tool !== 'place' && this.hoverWorldX !== null && this.hoverWorldY !== null) {
      const rMeters = this.tool === 'smooth' ? 58 : this.tool === 'flat' ? 52 : 66;
      const sx = this.worldToScreenX(this.hoverWorldX);
      const sy = this.worldToScreenY(this.hoverWorldY);
      ctx.strokeStyle = 'rgba(242, 215, 238, 0.45)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.ellipse(sx, sy, rMeters * this.pxPerM, 32, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 11. Spline Control Nodes
    for (let i = 0; i < this.blueprint.nodes.length; i++) {
      const n = this.blueprint.nodes[i];
      if (n.x < minWX - 15 || n.x > maxWX + 15) continue;
      const sx = this.worldToScreenX(n.x);
      const sy = this.worldToScreenY(n.y);
      const isSelected = n.id === this.selectedNodeId;
      const isHover = n.id === this.hoverNodeId;
      const isLocked = i === 0 || n.x <= START_PAD_LOCK_X;
      const r = isSelected ? 6.5 : isHover ? 5.8 : 4.2;

      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = isSelected ? '#F2D7EE' : isLocked ? '#10B981' : '#0E103D';
      ctx.fill();
      ctx.lineWidth = isSelected || isHover ? 2.5 : 1.8;
      ctx.strokeStyle = isSelected ? '#A5668B' : isHover ? '#FFFFFF' : isLocked ? '#A7F3D0' : '#F2D7EE';
      ctx.stroke();
    }

    // 12. Precision Crosshair
    if (this.hoverWorldX !== null && this.hoverWorldY !== null) {
      const cx = this.worldToScreenX(this.hoverWorldX);
      const cy = this.worldToScreenY(this.hoverWorldY);
      ctx.strokeStyle = 'rgba(242, 215, 238, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, h - bottomBarH);
      ctx.moveTo(rulerW, cy);
      ctx.lineTo(w, cy);
      ctx.stroke();
    }

    ctx.restore();

    // Left Elevation Y-Axis Ruler
    ctx.fillStyle = '#0D1038';
    ctx.fillRect(0, 0, rulerW, h);
    ctx.strokeStyle = 'rgba(165, 102, 139, 0.34)';
    ctx.beginPath();
    ctx.moveTo(rulerW + 0.5, 0);
    ctx.lineTo(rulerW + 0.5, h);
    ctx.stroke();

    ctx.fillStyle = '#94A3B8';
    ctx.font = '600 10px monospace';
    ctx.textAlign = 'right';
    for (let y = startMajorY; y <= maxWY; y += majorStepY) {
      const sy = this.worldToScreenY(y);
      if (sy < 12 || sy > h - bottomBarH - 6) continue;
      ctx.fillText(`${y}m`, rulerW - 6, sy + 3);
    }

    // Bottom X-Axis Meter Ruler
    ctx.fillStyle = '#0D1038';
    ctx.fillRect(rulerW, h - bottomBarH, w - rulerW, bottomBarH);
    ctx.strokeStyle = 'rgba(165, 102, 139, 0.34)';
    ctx.beginPath();
    ctx.moveTo(rulerW, h - bottomBarH + 0.5);
    ctx.lineTo(w, h - bottomBarH + 0.5);
    ctx.stroke();

    ctx.fillStyle = '#CBD5E1';
    ctx.font = '600 10px monospace';
    ctx.textAlign = 'center';
    for (let x = startMajorX; x <= maxWX; x += majorStepX) {
      if (x < 0 || x > MAX_TRACK_X) continue;
      const sx = this.worldToScreenX(x);
      if (sx < rulerW + 18 || sx > w - 16) continue;
      ctx.fillText(`${x}m`, sx, h - 7);
    }
  }

  private drawObject(
    ctx: CanvasRenderingContext2D,
    obj: CustomTrackObject,
    selected: boolean,
    hover: boolean
  ): void {
    const meta = CUSTOM_OBJECT_META[obj.kind];
    const color = selected ? '#F2D7EE' : meta.color;

    if (obj.kind === 'suspension-bridge' || obj.kind === 'collapsing-bridge') {
      const span = obj.spanM ?? 26;
      const x0 = obj.x;
      const x1 = obj.x + span;
      const y0 = sampleCompiledTrackHeight(this.compiled, x0);
      const y1 = sampleCompiledTrackHeight(this.compiled, x1);
      const sx0 = this.worldToScreenX(x0);
      const sx1 = this.worldToScreenX(x1);
      const sy0 = this.worldToScreenY(y0);
      const sy1 = this.worldToScreenY(y1);
      const midSX = (sx0 + sx1) * 0.5;
      const midSY = this.worldToScreenY((y0 + y1) * 0.5 + 0.65);

      // Towers
      ctx.strokeStyle = color;
      ctx.lineWidth = selected || hover ? 3 : 2;
      ctx.beginPath();
      ctx.moveTo(sx0, sy0);
      ctx.lineTo(sx0, sy0 - 18);
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx1, sy1 - 18);
      ctx.stroke();

      // Suspension cable arc
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(sx0, sy0 - 17);
      ctx.quadraticCurveTo(midSX, midSY - 6, sx1, sy1 - 17);
      ctx.stroke();

      // Deck
      ctx.lineWidth = selected ? 4.5 : 3.5;
      if (obj.kind === 'collapsing-bridge') ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(sx0, sy0);
      ctx.quadraticCurveTo(midSX, midSY, sx1, sy1);
      ctx.stroke();
      ctx.setLineDash([]);

      // Selection handle pill
      ctx.fillStyle = selected ? '#F2D7EE' : 'rgba(9,11,41,0.9)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      const tag = `${obj.kind === 'collapsing-bridge' ? 'COLLAPSE' : 'BRIDGE'} ${span}m`;
      ctx.font = '800 8.5px sans-serif';
      const tw = ctx.measureText(tag).width + 8;
      const ty = Math.min(sy0, sy1) - 29;
      ctx.fillRect(midSX - tw * 0.5, ty, tw, 13);
      ctx.strokeRect(midSX - tw * 0.5, ty, tw, 13);
      ctx.fillStyle = selected ? '#0E103D' : color;
      ctx.textAlign = 'center';
      ctx.fillText(tag, midSX, ty + 9.5);
      return;
    }

    if (obj.kind === 'launch-ramp') {
      const len = obj.lengthM ?? 9;
      const ang = obj.angleDeg ?? 16;
      const rise = len * Math.tan((ang * Math.PI) / 180) * 0.9;
      const y0 = sampleCompiledTrackHeight(this.compiled, obj.x);
      const sx0 = this.worldToScreenX(obj.x);
      const sx1 = this.worldToScreenX(obj.x + len);
      const sy0 = this.worldToScreenY(y0);
      const sy1 = this.worldToScreenY(y0 + rise);
      const syBot = this.worldToScreenY(sampleCompiledTrackHeight(this.compiled, obj.x + len));

      ctx.fillStyle = `${meta.color}44`;
      ctx.strokeStyle = color;
      ctx.lineWidth = selected || hover ? 2.8 : 2;
      ctx.beginPath();
      ctx.moveTo(sx0, sy0);
      ctx.quadraticCurveTo(sx0 + (sx1 - sx0) * 0.25, sy0, sx1, sy1);
      ctx.lineTo(sx1, Math.max(syBot, sy0));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.font = '800 8.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`RAMP ${ang}°`, (sx0 + sx1) * 0.5, sy1 - 6);
      return;
    }

    if (obj.kind === 'hazard-black-ice') {
      const zw = obj.zoneWidthM ?? 28;
      ctx.strokeStyle = color;
      ctx.lineWidth = selected || hover ? 6 : 4.5;
      ctx.beginPath();
      const segs = 12;
      for (let i = 0; i <= segs; i++) {
        const wx = obj.x + (i / segs) * zw;
        const sx = this.worldToScreenX(wx);
        const sy = this.worldToScreenY(sampleCompiledTrackHeight(this.compiled, wx) + 0.15);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      const midX = obj.x + zw * 0.5;
      ctx.fillStyle = color;
      ctx.font = '800 8.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`ICE ${zw}m`, this.worldToScreenX(midX), this.worldToScreenY(sampleCompiledTrackHeight(this.compiled, midX) + 2.2));
      return;
    }

    if (obj.kind === 'coin-arc') {
      const count = obj.coinCount ?? 7;
      const arcH = obj.arcHeightM ?? 1.8;
      const half = (count - 1) * 0.5;
      ctx.fillStyle = color;
      for (let i = 0; i < count; i++) {
        const off = i - half;
        const ix = obj.x + off * 2.1;
        const norm = half > 0 ? off / half : 0;
        const par = Math.max(0, 1 - norm * norm);
        const iy = this.getDisplaySurfaceY(ix) + 0.9 + arcH * par;
        ctx.beginPath();
        ctx.arc(this.worldToScreenX(ix), this.worldToScreenY(iy), selected || hover ? 3.4 : 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }

    if (obj.kind === 'finish-arch') {
      const sx = this.worldToScreenX(obj.x);
      const sy = this.worldToScreenY(sampleCompiledTrackHeight(this.compiled, obj.x));
      ctx.strokeStyle = '#F2D7EE';
      ctx.lineWidth = selected || hover ? 3.5 : 2.5;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy - 42);
      ctx.stroke();

      // Checkered flag box
      const fw = 26;
      const fh = 14;
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 4; c++) {
          ctx.fillStyle = (r + c) % 2 === 0 ? '#F2D7EE' : '#0E103D';
          ctx.fillRect(sx + c * (fw / 4), sy - 42 + r * (fh / 2), fw / 4, fh / 2);
        }
      }
      ctx.strokeStyle = '#A5668B';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx, sy - 42, fw, fh);
      ctx.fillStyle = '#F2D7EE';
      ctx.font = '800 9.5px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`FINISH ${Math.round(obj.x)}m`, sx, sy - 48);
      return;
    }

    // Point icon markers: fuel-canister, prop-cluster, hazard-boulder, hazard-geyser
    const pt = this.getObjectAnchorScreen(obj);
    const groundSY = this.worldToScreenY(this.getDisplaySurfaceY(obj.x));
    ctx.strokeStyle = `${meta.color}88`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pt.sx, groundSY);
    ctx.lineTo(pt.sx, pt.sy);
    ctx.stroke();

    const r = selected ? 9.5 : hover ? 8.5 : 7.2;
    ctx.fillStyle = 'rgba(9,11,41,0.92)';
    ctx.strokeStyle = color;
    ctx.lineWidth = selected ? 2.5 : 1.8;
    ctx.beginPath();
    ctx.arc(pt.sx, pt.sy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const glyph =
      obj.kind === 'fuel-canister'
        ? 'F'
        : obj.kind === 'prop-cluster'
        ? 'P'
        : obj.kind === 'hazard-boulder'
        ? 'B'
        : 'G';
    ctx.fillStyle = color;
    ctx.font = '900 9px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(glyph, pt.sx, pt.sy + 0.5);
    ctx.textBaseline = 'alphabetic';
  }

  private drawMinimap(): void {
    const ctx = this.minimapCtx;
    const w = this.miniW;
    const h = this.miniH;
    if (w < 20 || h < 12) return;

    ctx.fillStyle = '#0A0C2D';
    ctx.fillRect(0, 0, w, h);

    const minY = Math.min(-6, this.validation.minElevationM - 4);
    const maxY = Math.max(18, this.validation.maxElevationM + 6);
    const ySpan = Math.max(10, maxY - minY);
    const toMX = (wx: number) => (wx / MAX_TRACK_X) * w;
    const toMY = (wy: number) => h - 6 - ((wy - minY) / ySpan) * (h - 14);

    // Spline silhouette
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= this.compiled.maxX; x += 12) {
      ctx.lineTo(toMX(x), toMY(sampleCompiledTrackHeight(this.compiled, x)));
    }
    ctx.lineTo(toMX(this.compiled.maxX), h);
    ctx.closePath();
    ctx.fillStyle = 'rgba(165, 102, 139, 0.22)';
    ctx.fill();

    ctx.beginPath();
    for (let x = 0; x <= this.compiled.maxX; x += 10) {
      const mx = toMX(x);
      const my = toMY(sampleCompiledTrackHeight(this.compiled, x));
      if (x === 0) ctx.moveTo(mx, my);
      else ctx.lineTo(mx, my);
    }
    ctx.strokeStyle = 'rgba(242, 215, 238, 0.72)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Object ticks (fuel green, bridges sky, hazards red, finish pink)
    for (const o of this.blueprint.objects) {
      const mx = toMX(o.x);
      ctx.fillStyle = CUSTOM_OBJECT_META[o.kind].color;
      if (o.kind === 'finish-arch') {
        ctx.fillRect(mx - 1, 2, 2.5, h - 4);
      } else {
        ctx.fillRect(mx - 1, h - 8, 2.5, 5);
      }
    }

    // Last run pin & AI fail pin
    if (this.lastRunPinX !== null) {
      ctx.fillStyle = '#F2D7EE';
      ctx.fillRect(toMX(this.lastRunPinX) - 1, 2, 2, h - 4);
    }
    if (this.aiResult?.failX !== null && this.aiResult?.failX !== undefined) {
      ctx.fillStyle = '#EF4444';
      ctx.fillRect(toMX(this.aiResult.failX) - 1.5, 2, 3, h - 4);
    }

    // Active viewport window frame
    const visibleW = (this.canvasW - 48) / this.pxPerM;
    const vx0 = Math.max(0, toMX(this.viewX));
    const vx1 = Math.min(w, toMX(this.viewX + visibleW));
    ctx.fillStyle = 'rgba(242, 215, 238, 0.14)';
    ctx.fillRect(vx0, 1, Math.max(12, vx1 - vx0), h - 2);
    ctx.strokeStyle = '#F2D7EE';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(vx0 + 0.5, 1.5, Math.max(12, vx1 - vx0) - 1, h - 3);
  }

  public dispose(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.statusToastTimer !== null) {
      window.clearTimeout(this.statusToastTimer);
      this.statusToastTimer = null;
    }
    this.resizeObserver?.disconnect();
    window.removeEventListener('keydown', this.handleKeyDownBound);
    window.removeEventListener('keyup', this.handleKeyUpBound);
    window.removeEventListener('pointermove', this.handleWindowPointerMoveBound);
    window.removeEventListener('pointerup', this.handleWindowPointerUpBound);
    this.overlay.remove();
  }
}
