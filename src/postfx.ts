import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { BIOMES, BiomeId, GraphicsPreset, PostFxConfig } from './types';

export const POSTFX_STORAGE_KEY = 'apex_ridge_postfx_v1';

export interface ChromaticImpulseState {
  strength: number;
  decayRate: number;
}

export function stepChromaticImpulse(
  state: ChromaticImpulseState,
  dt: number,
  nitroActive: boolean,
  timeSec: number
): number {
  const safeDt = Math.max(0, dt);
  if (state.strength > 0) {
    state.strength = Math.max(0, state.strength - state.decayRate * safeDt);
  }
  const nitroFloor = nitroActive ? 0.0016 + (Math.sin(timeSec * 22) * 0.5 + 0.5) * 0.0006 : 0;
  return Math.max(state.strength, nitroFloor);
}

export function createDefaultPostFxConfig(preset: GraphicsPreset = 'ultra'): PostFxConfig {
  return {
    casEnabled: true,
    casStrength: preset === 'high' ? 0.25 : 0.38,
    vignetteIntensity: 0.22,
    filmGrainIntensity: 0.018,
    anamorphicIntensity: 0.28,
  };
}

const BIOME_STREAK_COLORS: Record<BiomeId, number> = {
  alpine: 0x60a5fa,
  volcanic: 0xff7b29,
  'cyber-canyon': 0xf472b6,
  monsoon: 0x5eead4,
  aurora: 0x38bdf8,
};

const ApexPostFxShader = {
  uniforms: {
    tDiffuse: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uChromaticAmount: { value: 0.0 },
    uCasStrength: { value: 0.38 },
    uStreakIntensity: { value: 0.28 },
    uStreakColor: { value: new THREE.Color(0x60a5fa) },
    uVignette: { value: 0.22 },
    uGrain: { value: 0.018 },
    uTime: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uChromaticAmount;
    uniform float uCasStrength;
    uniform float uStreakIntensity;
    uniform vec3 uStreakColor;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uTime;
    varying vec2 vUv;

    float luma(vec3 c) {
      return dot(c, vec3(0.2126, 0.7152, 0.0722));
    }

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 texel = 1.0 / max(uResolution, vec2(1.0));
      vec2 centered = vUv - 0.5;
      float distFromCenter = length(centered);

      // 1. Impulse-only Radial Chromatic Aberration (zero at rest)
      vec3 baseCol;
      if (uChromaticAmount > 0.00001) {
        vec2 dir = distFromCenter > 0.0001 ? centered / distFromCenter : vec2(0.0);
        float offset = uChromaticAmount * distFromCenter * 2.2;
        float r = texture2D(tDiffuse, clamp(vUv + dir * offset, 0.0, 1.0)).r;
        float g = texture2D(tDiffuse, vUv).g;
        float b = texture2D(tDiffuse, clamp(vUv - dir * offset, 0.0, 1.0)).b;
        baseCol = vec3(r, g, b);
      } else {
        baseCol = texture2D(tDiffuse, vUv).rgb;
      }

      // 2. 5-Tap Adaptive Contrast Sharpening (CAS) with neighbor min/max clamping
      if (uCasStrength > 0.001) {
        vec3 n = texture2D(tDiffuse, clamp(vUv + vec2(0.0, texel.y), 0.0, 1.0)).rgb;
        vec3 s = texture2D(tDiffuse, clamp(vUv - vec2(0.0, texel.y), 0.0, 1.0)).rgb;
        vec3 e = texture2D(tDiffuse, clamp(vUv + vec2(texel.x, 0.0), 0.0, 1.0)).rgb;
        vec3 w = texture2D(tDiffuse, clamp(vUv - vec2(texel.x, 0.0), 0.0, 1.0)).rgb;

        vec3 minN = min(baseCol, min(min(n, s), min(e, w)));
        vec3 maxN = max(baseCol, max(max(n, s), max(e, w)));

        float lC = luma(baseCol);
        float lAvg = 0.25 * (luma(n) + luma(s) + luma(e) + luma(w));
        float contrast = clamp(max(lC, lAvg) - min(lC, lAvg), 0.0, 1.0);
        float weight = uCasStrength * (1.0 - contrast * 0.55);

        vec3 sharpened = baseCol + (baseCol - (n + s + e + w) * 0.25) * (weight * 1.45);
        baseCol = clamp(sharpened, minN, maxN);
      }

      // 3. 7-Tap Horizontal Anamorphic Streaks on ultra-bright specular peaks (> 0.92 luma)
      if (uStreakIntensity > 0.001) {
        vec3 streakAccum = vec3(0.0);
        float weights[4];
        weights[0] = 0.28;
        weights[1] = 0.20;
        weights[2] = 0.11;
        weights[3] = 0.05;
        for (int i = -3; i <= 3; i++) {
          if (i == 0) continue;
          float fi = float(i);
          vec2 uvTap = clamp(vUv + vec2(fi * texel.x * 7.5, 0.0), 0.0, 1.0);
          vec3 tapCol = texture2D(tDiffuse, uvTap).rgb;
          float tapLuma = luma(tapCol);
          float excess = max(0.0, tapLuma - 0.92);
          int idx = i < 0 ? -i : i;
          float wTap = idx == 1 ? weights[1] : (idx == 2 ? weights[2] : weights[3]);
          streakAccum += tapCol * excess * wTap;
        }
        baseCol += streakAccum * uStreakColor * (uStreakIntensity * 3.2);
      }

      // 4. Speed-scaled Vignette + Shadow-weighted Micro Film Grain
      float vigMask = smoothstep(0.32, 0.92, distFromCenter);
      baseCol *= 1.0 - vigMask * uVignette;

      if (uGrain > 0.0001) {
        float lum = luma(baseCol);
        float shadowWeight = 1.0 - smoothstep(0.12, 0.86, lum);
        float noise = hash12(gl_FragCoord.xy + fract(uTime * 19.37) * 512.0) - 0.5;
        baseCol += noise * uGrain * (0.35 + 0.85 * shadowWeight);
      }

      gl_FragColor = vec4(max(baseCol, vec3(0.0)), 1.0);
    }
  `,
};

export class PostFxController {
  private config: PostFxConfig;
  private preset: GraphicsPreset = 'ultra';
  private biomeId: BiomeId = 'alpine';
  private pass: ShaderPass | null = null;
  private impulse: ChromaticImpulseState = { strength: 0, decayRate: 0.012 };

  private photoOverrideActive = false;
  private savedPhotoVignette = 0.22;
  private savedPhotoGrain = 0.018;

  constructor(initialPreset: GraphicsPreset = 'ultra', initialBiome: BiomeId = 'alpine') {
    this.preset = initialPreset;
    this.biomeId = initialBiome;
    this.config = this.loadSettings(initialPreset);
  }

  private loadSettings(preset: GraphicsPreset): PostFxConfig {
    const fallback = createDefaultPostFxConfig(preset);
    try {
      const raw = localStorage.getItem(POSTFX_STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw) as Partial<PostFxConfig>;
      return {
        casEnabled: typeof parsed.casEnabled === 'boolean' ? parsed.casEnabled : fallback.casEnabled,
        casStrength:
          typeof parsed.casStrength === 'number'
            ? Math.max(0, Math.min(0.6, parsed.casStrength))
            : fallback.casStrength,
        vignetteIntensity:
          typeof parsed.vignetteIntensity === 'number'
            ? Math.max(0, Math.min(0.6, parsed.vignetteIntensity))
            : fallback.vignetteIntensity,
        filmGrainIntensity:
          typeof parsed.filmGrainIntensity === 'number'
            ? Math.max(0, Math.min(0.06, parsed.filmGrainIntensity))
            : fallback.filmGrainIntensity,
        anamorphicIntensity:
          typeof parsed.anamorphicIntensity === 'number'
            ? Math.max(0, Math.min(0.6, parsed.anamorphicIntensity))
            : fallback.anamorphicIntensity,
      };
    } catch {
      return fallback;
    }
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(POSTFX_STORAGE_KEY, JSON.stringify(this.config));
    } catch {
      // Ignore blocked storage
    }
  }

  public createPass(): ShaderPass {
    if (!this.pass) {
      this.pass = new ShaderPass(ApexPostFxShader);
      this.syncStaticUniforms();
    }
    return this.pass;
  }

  private syncStaticUniforms(): void {
    if (!this.pass) return;
    const u = this.pass.uniforms;
    const baseCas = this.preset === 'high' ? 0.25 : 0.38;
    u.uCasStrength.value = this.config.casEnabled ? baseCas : 0.0;
    u.uStreakIntensity.value = this.config.anamorphicIntensity;
    u.uStreakColor.value.setHex(BIOME_STREAK_COLORS[this.biomeId] ?? 0x60a5fa);
    u.uVignette.value = this.config.vignetteIntensity;
    u.uGrain.value = this.config.filmGrainIntensity;
  }

  public setResolution(width: number, height: number): void {
    if (!this.pass) return;
    this.pass.uniforms.uResolution.value.set(Math.max(1, width), Math.max(1, height));
  }

  public setPreset(preset: GraphicsPreset): void {
    this.preset = preset;
    this.config.casStrength = preset === 'high' ? 0.25 : 0.38;
    this.syncStaticUniforms();
  }

  public setBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;
    if (this.pass) {
      this.pass.uniforms.uStreakColor.value.setHex(
        BIOME_STREAK_COLORS[biomeId] ?? (BIOMES[biomeId].emissiveIntensity > 0 ? 0xff7b29 : 0x60a5fa)
      );
    }
  }

  public setCasEnabled(enabled: boolean): void {
    this.config.casEnabled = enabled;
    this.saveSettings();
    this.syncStaticUniforms();
  }

  public triggerLandingImpact(impactStrength: number): void {
    const peak = Math.min(0.0035, 0.0018 + impactStrength * 0.0017);
    if (peak > this.impulse.strength) {
      this.impulse.strength = peak;
      this.impulse.decayRate = peak / 0.28;
    }
  }

  public triggerPropShatter(): void {
    const peak = 0.002;
    if (peak > this.impulse.strength) {
      this.impulse.strength = peak;
      this.impulse.decayRate = peak / 0.18;
    }
  }

  public triggerChromaticImpulse(peakStrength: number): void {
    const peak = Math.max(0, Math.min(0.0045, peakStrength));
    if (peak > this.impulse.strength) {
      this.impulse.strength = peak;
      this.impulse.decayRate = Math.max(0.004, peak / 0.22);
    }
  }

  public beginPhotoPreview(): { vignette: number; grain: number } {
    if (!this.photoOverrideActive) {
      this.savedPhotoVignette = this.config.vignetteIntensity;
      this.savedPhotoGrain = this.config.filmGrainIntensity;
      this.photoOverrideActive = true;
    }
    return { vignette: this.config.vignetteIntensity, grain: this.config.filmGrainIntensity };
  }

  public setPhotoPreview(vignette: number, grain: number): void {
    this.config.vignetteIntensity = Math.max(0, Math.min(0.6, vignette));
    this.config.filmGrainIntensity = Math.max(0, Math.min(0.06, grain));
    if (this.pass) {
      this.pass.uniforms.uVignette.value = this.config.vignetteIntensity;
      this.pass.uniforms.uGrain.value = this.config.filmGrainIntensity;
    }
  }

  public restoreFromPhotoPreview(): void {
    if (!this.photoOverrideActive) return;
    this.photoOverrideActive = false;
    this.config.vignetteIntensity = this.savedPhotoVignette;
    this.config.filmGrainIntensity = this.savedPhotoGrain;
    this.syncStaticUniforms();
  }

  public update(dt: number, speedMs: number, nitroActive: boolean, timeSec: number): void {
    const ca = stepChromaticImpulse(this.impulse, dt, nitroActive, timeSec);
    if (!this.pass) return;
    const u = this.pass.uniforms;
    u.uChromaticAmount.value = ca;
    u.uTime.value = timeSec;
    if (!this.photoOverrideActive) {
      const speedNorm = Math.max(0, Math.min(1, speedMs / 36));
      u.uVignette.value = 0.18 + speedNorm * 0.16;
      u.uGrain.value = this.config.filmGrainIntensity;
    }
  }

  public getConfig(): PostFxConfig {
    return { ...this.config };
  }

  public dispose(): void {
    this.pass?.dispose();
    this.pass = null;
  }
}
