import * as THREE from 'three';
import {
  AiPersonalityId,
  MemorySnapshot,
  UserAppPrefs,
} from './types';

export const PREFS_STORAGE_KEY = 'apex_ridge_prefs_v1';

export const DEFAULT_USER_PREFS: UserAppPrefs = {
  version: 1,
  skipIntroScreen: false,
  showGpuMemory: false,
  aiPersonality: 'stunt-showman',
  damageModel: 'arcade',
};

export function sanitizeAiPersonality(raw: unknown): AiPersonalityId {
  if (raw === 'safe-explorer' || raw === 'stunt-showman' || raw === 'speedrunner') {
    return raw;
  }
  return 'stunt-showman';
}

export function sanitizeUserPrefs(raw: unknown): UserAppPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_USER_PREFS };
  }
  const obj = raw as Partial<UserAppPrefs>;
  return {
    version: 1,
    skipIntroScreen: typeof obj.skipIntroScreen === 'boolean' ? obj.skipIntroScreen : false,
    showGpuMemory: typeof obj.showGpuMemory === 'boolean' ? obj.showGpuMemory : false,
    aiPersonality: sanitizeAiPersonality(obj.aiPersonality),
    damageModel: obj.damageModel === 'simulation' ? 'simulation' : 'arcade',
  };
}

export function loadUserPrefs(): UserAppPrefs {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_USER_PREFS };
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_USER_PREFS };
    return sanitizeUserPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_USER_PREFS };
  }
}

export function saveUserPrefs(prefs: UserAppPrefs): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(sanitizeUserPrefs(prefs)));
  } catch {
    // Ignore restricted/quota storage errors
  }
}

/**
 * Recursively disposes geometries, materials, and non-shared textures on a Three.js hierarchy
 * while optionally preserving shared singleton resources registered in `skipSet`.
 */
export function disposeHierarchy(
  root: THREE.Object3D,
  skipSet?: ReadonlySet<unknown>
): void {
  const disposeTexture = (tex: unknown): void => {
    if (!tex || typeof tex !== 'object') return;
    if (skipSet?.has(tex)) return;
    const maybe = tex as { dispose?: () => void };
    if (typeof maybe.dispose === 'function') {
      maybe.dispose();
    }
  };

  const disposeMaterial = (mat: THREE.Material): void => {
    if (skipSet?.has(mat)) return;
    const matRecord = mat as unknown as Record<string, unknown>;
    const texKeys = [
      'map',
      'normalMap',
      'roughnessMap',
      'metalnessMap',
      'aoMap',
      'emissiveMap',
      'bumpMap',
      'alphaMap',
      'envMap',
      'clearcoatNormalMap',
      'clearcoatRoughnessMap',
    ];
    for (const k of texKeys) {
      disposeTexture(matRecord[k]);
    }
    mat.dispose();
  };

  root.traverse((obj) => {
    const meshLike = obj as unknown as {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    if (meshLike.geometry && !skipSet?.has(meshLike.geometry)) {
      meshLike.geometry.dispose();
    }
    if (Array.isArray(meshLike.material)) {
      for (const m of meshLike.material) {
        if (m) disposeMaterial(m);
      }
    } else if (meshLike.material) {
      disposeMaterial(meshLike.material);
    }
  });
}

export function captureMemorySnapshot(renderer: THREE.WebGLRenderer): MemorySnapshot {
  const info = renderer.info;
  return {
    geometries: info.memory.geometries,
    textures: info.memory.textures,
    programs: Array.isArray(info.programs) ? info.programs.length : 0,
    calls: info.render.calls,
    triangles: info.render.triangles,
  };
}

export function detectGpuRendererName(renderer: THREE.WebGLRenderer): string {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = ext
      ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    const cleaned = String(raw || 'WebGL GPU').replace(/ANGLE \((.*)\)/i, '$1').trim();
    return cleaned.slice(0, 72) || 'WebGL GPU';
  } catch {
    return 'WebGL GPU';
  }
}

export type KeybindAction =
  | 'gas'
  | 'brake'
  | 'nitro'
  | 'lean-up'
  | 'autoplay-toggle'
  | 'camera'
  | 'garage'
  | 'telemetry'
  | 'replay'
  | 'photo'
  | 'mute'
  | 'restart'
  | 'controls'
  | 'track-editor'
  | 'dyno-tune'
  | 'field-repair'
  | 'escape';

/**
 * Conflict-free keybind audit lookup: ensures KeyA is strictly Brake/Reverse (never Autoplay),
 * KeyE / Tab strictly toggle Autoplay (never manual lean), and '?' opens Controls Cheat-Sheet.
 */
export function resolveDrivingKeyAction(
  code: string,
  key: string
): KeybindAction | null {
  if (key === '?' || (code === 'Slash' && key === '?')) return 'controls';
  if (code === 'Escape') return 'escape';
  if (code === 'KeyE' || code === 'Tab') return 'autoplay-toggle';
  if (code === 'KeyW' || code === 'KeyD' || code === 'ArrowUp' || code === 'ArrowRight') {
    return 'gas';
  }
  if (code === 'KeyA' || code === 'KeyS' || code === 'ArrowDown' || code === 'ArrowLeft') {
    return 'brake';
  }
  if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'Space') return 'nitro';
  if (code === 'KeyQ') return 'lean-up';
  if (code === 'KeyC') return 'camera';
  if (code === 'KeyG') return 'garage';
  if (code === 'KeyT') return 'telemetry';
  if (code === 'KeyV') return 'replay';
  if (code === 'KeyP') return 'photo';
  if (code === 'KeyM') return 'mute';
  if (code === 'KeyR') return 'restart';
  if (code === 'KeyB') return 'track-editor';
  if (code === 'KeyU') return 'dyno-tune';
  if (code === 'KeyF') return 'field-repair';
  return null;
}

export class WebGLContextGuard {
  private readonly banner: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly subEl: HTMLElement;
  private lost = false;

  constructor(
    rootEl: HTMLElement,
    canvas: HTMLCanvasElement,
    onLost: () => void,
    onRestored: () => void
  ) {
    this.banner = document.createElement('div');
    this.banner.className =
      'fixed top-5 left-1/2 -translate-x-1/2 z-50 hidden items-center gap-3 px-4 py-2.5 rounded-xl hud-glass-strong border-amber-400/60 shadow-2xl pointer-events-none';
    this.banner.innerHTML = `
      <span class="w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse shrink-0"></span>
      <div>
        <div data-ctx="title" class="text-xs font-black tracking-wider uppercase text-amber-300">WebGL Context Paused</div>
        <div data-ctx="sub" class="text-[11px] text-slate-200">Recovering GPU surface cleanly&hellip;</div>
      </div>
    `;
    this.textEl = this.banner.querySelector('[data-ctx="title"]')!;
    this.subEl = this.banner.querySelector('[data-ctx="sub"]')!;
    rootEl.appendChild(this.banner);

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
      this.textEl.textContent = 'GPU Context Lost — Safe Recovery Active';
      this.subEl.textContent = 'Run state preserved; waiting for browser graphics restore';
      this.banner.classList.remove('hidden');
      this.banner.classList.add('flex');
      onLost();
    });

    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.textEl.textContent = 'GPU Context Restored';
      this.subEl.textContent = 'Rebuilding shaders & textures';
      onRestored();
      window.setTimeout(() => {
        if (!this.lost) {
          this.banner.classList.add('hidden');
          this.banner.classList.remove('flex');
        }
      }, 1800);
    });
  }

  public isLost(): boolean {
    return this.lost;
  }

  public dispose(): void {
    this.banner.remove();
  }
}
