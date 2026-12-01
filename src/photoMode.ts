import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { terrainHeightAt } from './terrain';

export function clampPhotoCameraPosition(
  camX: number,
  camY: number,
  camZ: number,
  groundY: number,
  minClearance = 0.65
): number {
  // Constrain camera above terrain surface along road corridor and nearby flanks
  const roadCorridorBoost = Math.abs(camZ) < 6.5 ? minClearance : 0.35;
  return Math.max(camY, groundY + roadCorridorBoost);
}

export interface PhotoModeDeps {
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  composer: EffectComposer | null;
  bloomPass: UnrealBloomPass | null;
  isSoftwareGl: boolean;
  onExit: () => void;
  onPhotoPostFxBegin?: () => { vignette: number; grain: number };
  onPhotoPostFxChange?: (vignette: number, grain: number) => void;
  onPhotoPostFxExit?: () => void;
  onPhotoCaptured?: () => void;
  onCycleFocus?: () => { label: string; x: number; y: number; z: number } | null;
}

export class PhotoModeController {
  public active = false;
  public uiHidden = false;
  public focusLabel = 'Focus: Player';

  private readonly deps: PhotoModeDeps;
  private readonly controls: OrbitControls;
  private readonly barEl: HTMLElement;
  private readonly showUiChip: HTMLButtonElement;

  private readonly focusBtn: HTMLButtonElement;
  private readonly autoOrbitBtn: HTMLButtonElement;
  private readonly fovSlider: HTMLInputElement;
  private readonly fovValEl: HTMLElement;
  private readonly exposureSlider: HTMLInputElement;
  private readonly exposureValEl: HTMLElement;
  private readonly bloomSlider: HTMLInputElement;
  private readonly bloomValEl: HTMLElement;
  private readonly vignetteSlider: HTMLInputElement;
  private readonly vignetteValEl: HTMLElement;
  private readonly grainSlider: HTMLInputElement;
  private readonly grainValEl: HTMLElement;
  private readonly hideUiBtn: HTMLButtonElement;
  private readonly captureBtn: HTMLButtonElement;
  private readonly exitBtn: HTMLButtonElement;

  private readonly savedPos = new THREE.Vector3();
  private readonly savedTarget = new THREE.Vector3();
  private savedFov = 48;
  private savedExposure = 1.12;
  private savedBloomStrength = 0.36;

  constructor(container: HTMLElement, deps: PhotoModeDeps) {
    this.deps = deps;

    this.controls = new OrbitControls(deps.camera, deps.renderer.domElement);
    this.controls.enabled = false;
    this.controls.enableDamping = !deps.isSoftwareGl;
    this.controls.dampingFactor = 0.08;
    this.controls.enableRotate = true;
    this.controls.enableZoom = true;
    this.controls.enablePan = true;
    this.controls.minDistance = 3.2;
    this.controls.maxDistance = 36;
    this.controls.maxPolarAngle = Math.PI * 0.56;
    this.controls.autoRotate = false;
    this.controls.autoRotateSpeed = 1.6;

    // Sleek dark frosted-glass Photo Bar pinned to bottom center (no backdrop-filter)
    this.barEl = document.createElement('div');
    this.barEl.dataset.el = 'photo-bar';
    this.barEl.className =
      'fixed bottom-5 left-1/2 -translate-x-1/2 z-30 hidden max-w-[96vw] hud-glass-strong rounded-2xl px-3.5 py-2.5 flex-wrap md:flex-nowrap items-center justify-center gap-2.5 sm:gap-3 pointer-events-auto';
    this.barEl.innerHTML = `
      <div class="flex items-center pr-2 border-r border-white/12 shrink-0">
        <span class="text-[11px] font-black tracking-[0.16em] uppercase text-amber-400 whitespace-nowrap">Photo Mode</span>
      </div>

      <button data-photo="focus" type="button" class="cursor-pointer px-2.5 py-1.5 rounded-lg border border-cyan-400/35 bg-cyan-500/12 hover:bg-cyan-500/22 text-[11px] font-bold tracking-wider uppercase text-cyan-200 transition whitespace-nowrap shrink-0">
        Focus: Player
      </button>

      <button data-photo="orbit" type="button" aria-pressed="false" class="cursor-pointer px-2.5 py-1.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-[11px] font-bold tracking-wider uppercase text-slate-200 transition whitespace-nowrap shrink-0">
        Auto-Orbit: Off
      </button>

      <label class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300 whitespace-nowrap shrink-0">
        <span>FOV</span>
        <input data-photo="fov" type="range" min="24" max="75" step="1" value="48" class="w-16 accent-amber-400 cursor-pointer" />
        <span data-photo="fov-val" class="w-7 text-right tabular-nums text-white font-bold">48°</span>
      </label>

      <label class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300 whitespace-nowrap shrink-0">
        <span>Exp</span>
        <input data-photo="exposure" type="range" min="0.7" max="1.6" step="0.02" value="1.12" class="w-16 accent-amber-400 cursor-pointer" />
        <span data-photo="exposure-val" class="w-8 text-right tabular-nums text-white font-bold">1.12</span>
      </label>

      <label class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300 whitespace-nowrap shrink-0">
        <span>Bloom</span>
        <input data-photo="bloom" type="range" min="0" max="0.8" step="0.02" value="0.36" class="w-14 accent-amber-400 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed" />
        <span data-photo="bloom-val" class="w-8 text-right tabular-nums text-white font-bold">0.36</span>
      </label>

      <label class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300 whitespace-nowrap shrink-0">
        <span>Vig</span>
        <input data-photo="vignette" type="range" min="0" max="0.6" step="0.02" value="0.22" class="w-14 accent-amber-400 cursor-pointer" />
        <span data-photo="vignette-val" class="w-8 text-right tabular-nums text-white font-bold">0.22</span>
      </label>

      <label class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300 whitespace-nowrap shrink-0">
        <span>Grain</span>
        <input data-photo="grain" type="range" min="0" max="0.06" step="0.002" value="0.018" class="w-14 accent-amber-400 cursor-pointer" />
        <span data-photo="grain-val" class="w-9 text-right tabular-nums text-white font-bold">0.018</span>
      </label>

      <div class="flex items-center gap-1.5 pl-2 border-l border-white/12 shrink-0">
        <button data-photo="hide-ui" type="button" class="cursor-pointer px-2.5 py-1.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-[11px] font-bold tracking-wider uppercase text-slate-200 transition whitespace-nowrap">
          Hide UI [H]
        </button>
        <button data-photo="capture" type="button" class="cursor-pointer px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 text-[11px] font-black tracking-wider uppercase transition whitespace-nowrap">
          Capture PNG
        </button>
        <button data-photo="exit" type="button" class="cursor-pointer px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 text-white text-[11px] font-bold tracking-wider uppercase transition whitespace-nowrap">
          Exit [P]
        </button>
      </div>
    `;
    container.appendChild(this.barEl);

    this.showUiChip = document.createElement('button');
    this.showUiChip.type = 'button';
    this.showUiChip.dataset.photo = 'show-ui';
    this.showUiChip.className =
      'fixed bottom-4 right-4 z-30 hidden cursor-pointer hud-glass rounded-lg px-3 py-1.5 text-[11px] font-bold tracking-wider uppercase text-slate-200 hover:text-white pointer-events-auto';
    this.showUiChip.textContent = 'Show UI [H]';
    container.appendChild(this.showUiChip);

    this.focusBtn = this.barEl.querySelector('[data-photo="focus"]')!;
    this.autoOrbitBtn = this.barEl.querySelector('[data-photo="orbit"]')!;
    this.fovSlider = this.barEl.querySelector('[data-photo="fov"]')!;
    this.fovValEl = this.barEl.querySelector('[data-photo="fov-val"]')!;
    this.exposureSlider = this.barEl.querySelector('[data-photo="exposure"]')!;
    this.exposureValEl = this.barEl.querySelector('[data-photo="exposure-val"]')!;
    this.bloomSlider = this.barEl.querySelector('[data-photo="bloom"]')!;
    this.bloomValEl = this.barEl.querySelector('[data-photo="bloom-val"]')!;
    this.vignetteSlider = this.barEl.querySelector('[data-photo="vignette"]')!;
    this.vignetteValEl = this.barEl.querySelector('[data-photo="vignette-val"]')!;
    this.grainSlider = this.barEl.querySelector('[data-photo="grain"]')!;
    this.grainValEl = this.barEl.querySelector('[data-photo="grain-val"]')!;
    this.hideUiBtn = this.barEl.querySelector('[data-photo="hide-ui"]')!;
    this.captureBtn = this.barEl.querySelector('[data-photo="capture"]')!;
    this.exitBtn = this.barEl.querySelector('[data-photo="exit"]')!;

    this.bindUi();
  }

  private bindUi(): void {
    this.focusBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cycleFocusTarget();
    });

    this.autoOrbitBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.controls.autoRotate = !this.controls.autoRotate;
      this.autoOrbitBtn.setAttribute('aria-pressed', String(this.controls.autoRotate));
      this.autoOrbitBtn.textContent = this.controls.autoRotate ? 'Auto-Orbit: On' : 'Auto-Orbit: Off';
      this.autoOrbitBtn.classList.toggle('hud-option-active', this.controls.autoRotate);
    });

    this.fovSlider.addEventListener('input', () => {
      const fov = Number(this.fovSlider.value);
      this.deps.camera.fov = fov;
      this.deps.camera.updateProjectionMatrix();
      this.fovValEl.textContent = `${fov}°`;
    });

    this.exposureSlider.addEventListener('input', () => {
      const exp = Number(this.exposureSlider.value);
      this.deps.renderer.toneMappingExposure = exp;
      this.exposureValEl.textContent = exp.toFixed(2);
    });

    this.bloomSlider.addEventListener('input', () => {
      const bloom = Number(this.bloomSlider.value);
      if (this.deps.bloomPass) {
        this.deps.bloomPass.strength = bloom;
      }
      this.bloomValEl.textContent = bloom.toFixed(2);
    });

    const syncPostFx = () => {
      const vig = Number(this.vignetteSlider.value);
      const gr = Number(this.grainSlider.value);
      this.vignetteValEl.textContent = vig.toFixed(2);
      this.grainValEl.textContent = gr.toFixed(3);
      this.deps.onPhotoPostFxChange?.(vig, gr);
    };
    this.vignetteSlider.addEventListener('input', syncPostFx);
    this.grainSlider.addEventListener('input', syncPostFx);

    this.hideUiBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleUiHidden(true);
    });

    this.showUiChip.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleUiHidden(false);
    });

    this.captureBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.capturePng();
    });

    this.exitBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.deps.onExit();
    });
  }

  public setFocusTarget(label: string, x: number, y: number, z = 0): void {
    this.focusLabel = label;
    this.focusBtn.textContent = label;
    this.controls.target.set(x, y + 0.45, z);
    this.controls.update();
  }

  public cycleFocusTarget(): void {
    const next = this.deps.onCycleFocus?.();
    if (!next) return;
    const dx = next.x - this.controls.target.x;
    const dy = (next.y + 0.45) - this.controls.target.y;
    const dz = next.z - this.controls.target.z;
    this.deps.camera.position.x += dx;
    this.deps.camera.position.y += dy;
    this.deps.camera.position.z += dz;
    this.setFocusTarget(next.label, next.x, next.y, next.z);
  }

  public enter(vehicleX: number, vehicleY: number, currentTarget: THREE.Vector3, laneZ = 0): void {
    if (this.active) return;
    this.active = true;
    this.uiHidden = false;

    this.savedPos.copy(this.deps.camera.position);
    this.savedTarget.copy(currentTarget);
    this.savedFov = this.deps.camera.fov;
    this.savedExposure = this.deps.renderer.toneMappingExposure;
    this.savedBloomStrength = this.deps.bloomPass ? this.deps.bloomPass.strength : 0.36;

    // Sync sliders to current values
    this.fovSlider.value = String(Math.round(this.savedFov));
    this.fovValEl.textContent = `${Math.round(this.savedFov)}°`;
    this.exposureSlider.value = this.savedExposure.toFixed(2);
    this.exposureValEl.textContent = this.savedExposure.toFixed(2);
    this.bloomSlider.value = this.savedBloomStrength.toFixed(2);
    this.bloomValEl.textContent = this.savedBloomStrength.toFixed(2);
    this.bloomSlider.disabled = !this.deps.bloomPass;

    const pfInit = this.deps.onPhotoPostFxBegin?.() ?? { vignette: 0.22, grain: 0.018 };
    this.vignetteSlider.value = pfInit.vignette.toFixed(2);
    this.vignetteValEl.textContent = pfInit.vignette.toFixed(2);
    this.grainSlider.value = pfInit.grain.toFixed(3);
    this.grainValEl.textContent = pfInit.grain.toFixed(3);

    this.focusLabel = 'Focus: Player';
    this.focusBtn.textContent = 'Focus: Player';
    this.controls.target.set(vehicleX, vehicleY + 0.45, laneZ);
    this.controls.autoRotate = false;
    this.autoOrbitBtn.setAttribute('aria-pressed', 'false');
    this.autoOrbitBtn.textContent = 'Auto-Orbit: Off';
    this.autoOrbitBtn.classList.remove('hud-option-active');

    this.controls.enabled = true;
    this.controls.update();

    document.body.dataset.photoMode = 'true';
    this.barEl.classList.remove('hidden');
    this.barEl.classList.add('flex');
    this.showUiChip.classList.add('hidden');
  }

  public exit(): { pos: THREE.Vector3; target: THREE.Vector3 } {
    if (!this.active) {
      return { pos: this.savedPos, target: this.savedTarget };
    }
    this.active = false;
    this.uiHidden = false;
    this.controls.enabled = false;
    this.controls.autoRotate = false;

    this.deps.camera.position.copy(this.savedPos);
    this.deps.camera.lookAt(this.savedTarget);
    this.deps.camera.fov = this.savedFov;
    this.deps.camera.updateProjectionMatrix();
    this.deps.renderer.toneMappingExposure = this.savedExposure;
    if (this.deps.bloomPass) {
      this.deps.bloomPass.strength = this.savedBloomStrength;
    }
    this.deps.onPhotoPostFxExit?.();

    delete document.body.dataset.photoMode;
    this.barEl.classList.add('hidden');
    this.barEl.classList.remove('flex');
    this.showUiChip.classList.add('hidden');

    return { pos: this.savedPos, target: this.savedTarget };
  }

  public toggleUiHidden(force?: boolean): void {
    if (!this.active) return;
    this.uiHidden = force !== undefined ? force : !this.uiHidden;
    this.barEl.classList.toggle('hidden', this.uiHidden);
    this.barEl.classList.toggle('flex', !this.uiHidden);
    this.showUiChip.classList.toggle('hidden', !this.uiHidden);
  }

  public update(): void {
    if (!this.active) return;
    this.controls.update();
    const gy = terrainHeightAt(this.deps.camera.position.x);
    this.deps.camera.position.y = clampPhotoCameraPosition(
      this.deps.camera.position.x,
      this.deps.camera.position.y,
      this.deps.camera.position.z,
      gy
    );
  }

  public capturePng(): string {
    // Render synchronously right before reading the canvas so preserveDrawingBuffer=false never yields a black frame
    if (this.deps.isSoftwareGl || !this.deps.composer) {
      this.deps.renderer.render(this.deps.scene, this.deps.camera);
    } else {
      this.deps.composer.render();
    }

    const dataUrl = this.deps.renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `apex-ridge-photo-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    this.deps.onPhotoCaptured?.();
    return dataUrl;
  }

  public dispose(): void {
    this.controls.dispose();
  }
}
