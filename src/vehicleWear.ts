import * as THREE from 'three';
import { BiomeId, WearKind, WearTelemetry } from './types';

export interface BiomeWearProfile {
  kind: WearKind;
  colorHex: string;
  label: string;
  mudBuildMult: number;
}

export function getWearProfileForBiome(biomeId: BiomeId): BiomeWearProfile {
  switch (biomeId) {
    case 'volcanic':
      return { kind: 'ash', colorHex: '#2f2928', label: 'VOLCANIC ASH', mudBuildMult: 1.0 };
    case 'cyber-canyon':
      return { kind: 'canyon-dust', colorHex: '#8d533d', label: 'CANYON DUST', mudBuildMult: 1.1 };
    case 'aurora':
      return { kind: 'frost', colorHex: '#dcebf7', label: 'FROST RIME', mudBuildMult: 0.95 };
    case 'monsoon':
      return { kind: 'mud', colorHex: '#463827', label: 'MONSOON MUD', mudBuildMult: 1.3 };
    case 'alpine':
    default:
      return { kind: 'mud', colorHex: '#594734', label: 'TRAIL MUD', mudBuildMult: 1.0 };
  }
}

export interface WearStepResult {
  wearLevel: number;
  wetnessLevel: number;
  washing: boolean;
  justRinsedPuddle: boolean;
}

/**
 * Pure simulation logic for progressive biome dirt/frost/ash accumulation,
 * puddle rinsing, natural drying, and 0.8s pressurized Garage wash cycle.
 */
export class WearSimulator {
  public wearLevel = 0;
  public wetnessLevel = 0;
  public washTimer = 0;
  public biomeId: BiomeId;

  private wasOnWetPatch = false;
  private puddleRinseCooldown = 0;

  constructor(initialBiome: BiomeId = 'alpine') {
    this.biomeId = initialBiome;
  }

  public setBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;
  }

  public triggerWash(): boolean {
    if (this.washTimer > 0.05) return false;
    this.washTimer = 0.8;
    return true;
  }

  public resetRun(): void {
    this.wearLevel = 0;
    this.wetnessLevel = 0;
    this.washTimer = 0;
    this.wasOnWetPatch = false;
    this.puddleRinseCooldown = 0;
  }

  public step(
    dt: number,
    speedMs: number,
    wheelSlipMax: number,
    groundedWheels: number,
    wetPatchStrength: number
  ): WearStepResult {
    const safeDt = Math.max(0, dt);
    if (this.puddleRinseCooldown > 0) {
      this.puddleRinseCooldown = Math.max(0, this.puddleRinseCooldown - safeDt);
    }

    let justRinsedPuddle = false;

    if (this.washTimer > 0) {
      this.washTimer = Math.max(0, this.washTimer - safeDt);
      const t = 1 - this.washTimer / 0.8;
      this.wearLevel = Math.max(0, this.wearLevel * (1 - Math.min(1, safeDt * 6.5)));
      if (this.washTimer === 0) {
        this.wearLevel = 0;
      }
      // Glossy wet sheen rises during wash rinse then settles
      this.wetnessLevel =
        t < 0.7
          ? Math.min(1, this.wetnessLevel + safeDt * 2.8)
          : Math.max(0.35, this.wetnessLevel - safeDt * 0.6);
      return {
        wearLevel: this.wearLevel,
        wetnessLevel: this.wetnessLevel,
        washing: true,
        justRinsedPuddle: false,
      };
    }

    const onWet = wetPatchStrength > 0.12 && groundedWheels > 0;
    if (onWet && speedMs > 8.0) {
      this.wetnessLevel = Math.min(
        1,
        this.wetnessLevel + safeDt * 3.4 * Math.min(1, wetPatchStrength + 0.3)
      );
      if (!this.wasOnWetPatch && this.puddleRinseCooldown <= 0) {
        this.wearLevel = Math.max(0, this.wearLevel - 0.08);
        this.puddleRinseCooldown = 0.9;
        justRinsedPuddle = true;
      }
    } else {
      // Natural drying over ~12 seconds
      this.wetnessLevel = Math.max(0, this.wetnessLevel - safeDt / 12.0);
    }
    this.wasOnWetPatch = onWet;

    // Accumulate dirt/ash/frost proportionally to speed & wheel slip while grounded
    if (groundedWheels > 0 && speedMs > 1.2 && !onWet) {
      const profile = getWearProfileForBiome(this.biomeId);
      const speedFactor = Math.min(2.2, speedMs / 16);
      const slipFactor = 0.008 + Math.min(1.5, wheelSlipMax) * 0.022;
      const gain = speedFactor * slipFactor * profile.mudBuildMult * safeDt;
      this.wearLevel = Math.min(1, this.wearLevel + gain);
    }

    return {
      wearLevel: this.wearLevel,
      wetnessLevel: this.wetnessLevel,
      washing: false,
      justRinsedPuddle,
    };
  }

  public getTelemetry(): WearTelemetry {
    const profile = getWearProfileForBiome(this.biomeId);
    return {
      wearLevel: this.wearLevel,
      wetnessLevel: this.wetnessLevel,
      kind: profile.kind,
    };
  }
}

export interface SharedWearUniforms {
  uWearLevel: { value: number };
  uWetnessLevel: { value: number };
  uWearColor: { value: THREE.Color };
  uWearFrost: { value: number };
  uWearMap: { value: THREE.CanvasTexture | null };
}

export function createWearSplatterTexture(): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, S, S);

  // Deterministic pseudo-random splatter clusters + horizontal wheel-spray streaks
  let seed = 0x51a77e9;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 420; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const r = 3 + rand() * 24;
    const alpha = 0.25 + rand() * 0.72;
    const g = Math.round(alpha * 255);
    ctx.fillStyle = `rgb(${g},${g},${g})`;
    ctx.beginPath();
    ctx.ellipse(x, y, r * (1.0 + rand() * 1.4), r * (0.45 + rand() * 0.65), rand() * 0.4 - 0.2, 0, Math.PI * 2);
    ctx.fill();
    // Wrap horizontally for seamless tiling
    if (x + r * 2 > S) {
      ctx.beginPath();
      ctx.ellipse(x - S, y, r * 1.3, r * 0.6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2.2, 1.8);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/**
 * Non-destructively augments a MeshStandardMaterial or MeshPhysicalMaterial
 * so biome splatter & puddle wetness layer cleanly on top of any custom livery finish.
 */
export function attachWearToMaterial(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  uniforms: SharedWearUniforms,
  options: { isTire?: boolean; wearScale?: number } = {}
): void {
  const wearScale = options.wearScale ?? 1.0;
  const isTire = Boolean(options.isTire);
  const prevOnBeforeCompile = mat.onBeforeCompile;

  mat.customProgramCacheKey = () => `apex-wear-${isTire ? 'tire' : 'body'}-${wearScale.toFixed(2)}`;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevOnBeforeCompile) {
      prevOnBeforeCompile(shader, renderer);
    }

    shader.uniforms.uWearLevel = uniforms.uWearLevel;
    shader.uniforms.uWetnessLevel = uniforms.uWetnessLevel;
    shader.uniforms.uWearColor = uniforms.uWearColor;
    shader.uniforms.uWearFrost = uniforms.uWearFrost;
    shader.uniforms.uWearMap = uniforms.uWearMap;
    shader.uniforms.uWearScale = { value: wearScale };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWearLocalPos;
        varying vec3 vWearLocalNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vWearLocalPos = position;
        vWearLocalNormal = normal;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWearLevel;
        uniform float uWetnessLevel;
        uniform vec3 uWearColor;
        uniform float uWearFrost;
        uniform sampler2D uWearMap;
        uniform float uWearScale;
        varying vec3 vWearLocalPos;
        varying vec3 vWearLocalNormal;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec2 wearUv = vec2(vWearLocalPos.x * 0.35 + vWearLocalPos.z * 0.25, vWearLocalPos.y * 0.42 + 0.35);
        float splatSample = texture2D(uWearMap, wearUv).r;
        float lowerMask = ${isTire ? '0.95' : 'clamp(1.18 - smoothstep(-0.25, 0.85, vWearLocalPos.y) * 0.72, 0.18, 1.0)'};
        float wearMask = smoothstep(1.0 - uWearLevel * 0.92 * uWearScale, 1.05 - uWearLevel * 0.65 * uWearScale, splatSample * lowerMask + uWearLevel * 0.36);
        wearMask = clamp(wearMask * uWearLevel * 1.35 * uWearScale, 0.0, 0.88);
        diffuseColor.rgb = mix(diffuseColor.rgb, uWearColor, wearMask);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.82, uWetnessLevel * (1.0 - wearMask * 0.5) * 0.32);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        vec2 wearUvR = vec2(vWearLocalPos.x * 0.35 + vWearLocalPos.z * 0.25, vWearLocalPos.y * 0.42 + 0.35);
        float splatR = texture2D(uWearMap, wearUvR).r;
        float lowerR = ${isTire ? '0.95' : 'clamp(1.18 - smoothstep(-0.25, 0.85, vWearLocalPos.y) * 0.72, 0.18, 1.0)'};
        float wearMaskR = clamp(smoothstep(1.0 - uWearLevel * 0.92 * uWearScale, 1.05 - uWearLevel * 0.65 * uWearScale, splatR * lowerR + uWearLevel * 0.36) * uWearLevel * 1.35 * uWearScale, 0.0, 0.88);
        float targetWearRough = mix(0.92, 0.42, uWearFrost);
        roughnessFactor = mix(roughnessFactor, targetWearRough, wearMaskR * 0.82);
        roughnessFactor = mix(roughnessFactor, max(0.06, roughnessFactor * 0.42), uWetnessLevel * 0.88);`
      );
  };
  mat.needsUpdate = true;
}
