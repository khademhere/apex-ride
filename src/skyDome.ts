import * as THREE from 'three';
import { BiomeId, GraphicsPreset } from './types';
import { TimeOfDayLightingState } from './director';

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uTime;
  uniform float uAurora;
  uniform float uIsNight;
  uniform float uCloudSteps;
  uniform float uCloudDensity;
  uniform float uCloudDarken;
  uniform float uLightningGlow;
  uniform float uVolcanicHaze;
  uniform float uCyberHaze;
  varying vec3 vWorldDir;

  float hash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float hash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }

  float noise3D(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, f.x);
    float nx10 = mix(n010, n110, f.x);
    float nx01 = mix(n001, n101, f.x);
    float nx11 = mix(n011, n111, f.x);
    float nxy0 = mix(nx00, nx10, f.y);
    float nxy1 = mix(nx01, nx11, f.y);
    return mix(nxy0, nxy1, f.z);
  }

  float fbmCloud(vec3 p) {
    float v = 0.0;
    float a = 0.54;
    for (int i = 0; i < 3; i++) {
      v += a * noise3D(p);
      p = p * 2.04 + vec3(1.7, -0.9, 2.3);
      a *= 0.48;
    }
    return v;
  }

  float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * 3.14159 * pow(max(0.05, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sunDir = normalize(uSunDir);
    float horizonFactor = pow(1.0 - clamp(abs(dir.y), 0.0, 1.0), 3.2);

    // Rayleigh gradient + warm atmospheric horizon scatter
    vec3 sky = mix(uZenith, uHorizon, pow(1.0 - clamp(dir.y, 0.0, 1.0), 1.68));
    sky = mix(sky, uHorizon * 1.18, horizonFactor * 0.48);

    // Mie forward scatter halo + crisp solar disc
    float sunDot = max(dot(dir, sunDir), 0.0);
    float mieGlow = pow(sunDot, 10.0) * 0.42 + pow(sunDot, 84.0) * 0.85;
    float sunDisc = smoothstep(0.9985, 0.99945, sunDot);
    sky += uSunColor * (mieGlow + sunDisc * 2.3);

    // Twinkling procedural night sky stars
    float starVis = smoothstep(0.20, 0.86, uIsNight);
    if (starVis > 0.01 && dir.y > 0.04) {
      vec2 starUv = floor(dir.xz / (dir.y + 0.34) * 145.0);
      float starVal = hash21(starUv);
      if (starVal > 0.9935) {
        float twinkle = 0.65 + 0.35 * sin(uTime * 2.4 + starVal * 64.0);
        sky += vec3(0.86, 0.93, 1.0) * twinkle * starVis * smoothstep(0.04, 0.32, dir.y);
      }
    }

    // Aurora Borealis procedural shimmering curtains
    if (uAurora > 0.01 && dir.y > 0.02) {
      vec2 p = dir.xz / (dir.y + 0.28);
      float n = noise3D(vec3(p * 1.4, uTime * 0.08));
      float wave1 = sin(p.x * 2.7 + uTime * 0.24 + n * 3.2);
      float wave2 = cos(p.x * 4.3 - uTime * 0.17 + p.y * 1.5);
      float curtain = smoothstep(0.24, 0.95, 0.5 + 0.5 * wave1) * smoothstep(0.0, 0.72, 0.5 + 0.5 * wave2);
      float vertFade = smoothstep(0.02, 0.22, dir.y) * smoothstep(0.86, 0.26, dir.y);
      vec3 auroraCol = mix(vec3(0.08, 0.96, 0.64), vec3(0.46, 0.28, 0.96), smoothstep(-0.5, 0.8, sin(p.x + uTime * 0.15)));
      sky += auroraCol * curtain * vertFade * 0.92 * uAurora;
    }

    // Ray-marched volumetric multi-layer FBM cloudscape with Henyey-Greenstein + Beer-Lambert self-shadowing
    if (dir.y > 0.025 && uCloudDensity > 0.01) {
      float cloudSteps = uCloudSteps;
      float baseH = 1.6;
      float topH = 2.6;
      float tStart = baseH / max(0.08, dir.y);
      float tEnd = topH / max(0.08, dir.y);
      float dtMarch = (tEnd - tStart) / cloudSteps;
      float transmittance = 1.0;
      vec3 cloudAccum = vec3(0.0);
      float cosTheta = dot(dir, sunDir);
      float phase = 0.55 + hgPhase(cosTheta, 0.58) * 1.65;

      vec3 cloudBaseAmbient = mix(uHorizon, uZenith, 0.42) * (1.0 - uIsNight * 0.65) * (1.0 - uCloudDarken * 0.62);
      vec3 sunLightCol = mix(uSunColor, vec3(1.0, 0.95, 0.90), 0.35) * (1.05 - uIsNight * 0.72) * (1.0 - uCloudDarken * 0.45);
      cloudBaseAmbient += vec3(0.45, 0.65, 0.95) * uLightningGlow * 0.55;

      for (int i = 0; i < 6; i++) {
        if (float(i) >= cloudSteps) break;
        float fi = (float(i) + 0.5) / cloudSteps;
        float t = mix(tStart, tEnd, fi);
        vec3 samplePos = dir * t * 1.35 + vec3(uTime * 0.022, 0.0, uTime * 0.008);
        float d = fbmCloud(samplePos * vec3(1.2, 2.2, 1.2));
        float verticalEnv = smoothstep(0.0, 0.25, fi) * smoothstep(1.0, 0.58, fi);
        float density = max(0.0, d - (0.48 - uCloudDensity * 0.16)) * verticalEnv * 2.15;

        if (density > 0.004) {
          // 1-tap directional sun self-shadow check
          float shadowSample = fbmCloud((samplePos + sunDir * 0.32) * vec3(1.2, 2.2, 1.2));
          float selfShadow = exp(-max(0.0, shadowSample - 0.42) * 3.1);
          vec3 litColor = cloudBaseAmbient * 0.78 + sunLightCol * selfShadow * phase * 0.92;
          float stepAlpha = 1.0 - exp(-density * dtMarch * 0.55);
          cloudAccum += transmittance * litColor * stepAlpha;
          transmittance *= (1.0 - stepAlpha);
          if (transmittance < 0.05) break;
        }
      }

      float horizonFade = smoothstep(0.025, 0.18, dir.y);
      vec3 cloudFinal = mix(sky, cloudAccum + sky * transmittance, horizonFade);
      sky = mix(sky, cloudFinal, 0.92);
    }

    if (uLightningGlow > 0.005) {
      sky += vec3(0.45, 0.65, 0.95) * uLightningGlow * 0.24 * smoothstep(0.0, 0.55, dir.y);
    }

    // Volcanic caldera / Cyber Canyon glowing atmospheric horizon mist
    if (uVolcanicHaze > 0.01) {
      float lowGlow = pow(1.0 - clamp(abs(dir.y), 0.0, 1.0), 4.5);
      sky += vec3(0.95, 0.32, 0.06) * lowGlow * 0.48 * uVolcanicHaze;
    }
    if (uCyberHaze > 0.01) {
      float lowGlow = pow(1.0 - clamp(abs(dir.y), 0.0, 1.0), 4.2);
      sky += vec3(0.88, 0.28, 0.65) * lowGlow * 0.38 * uCyberHaze;
    }

    gl_FragColor = vec4(sky, 1.0);
  }
`;

export class SkyDome {
  public readonly mesh: THREE.Mesh;
  public readonly bounceLight: THREE.DirectionalLight;

  public readonly uniforms: {
    uZenith: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
    uAurora: { value: number };
    uIsNight: { value: number };
    uCloudSteps: { value: number };
    uCloudDensity: { value: number };
    uCloudDarken: { value: number };
    uLightningGlow: { value: number };
    uVolcanicHaze: { value: number };
    uCyberHaze: { value: number };
  };

  private readonly groundBounceColor = new THREE.Color(0x6c7a89);
  private baseCloudDensity = 0.85;

  constructor(isSoftwareGl: boolean) {
    this.uniforms = {
      uZenith: { value: new THREE.Color('#1a3968') },
      uHorizon: { value: new THREE.Color('#d29a72') },
      uSunColor: { value: new THREE.Color('#ffd38c') },
      uSunDir: { value: new THREE.Vector3(0.45, 0.25, -0.85).normalize() },
      uTime: { value: 0 },
      uAurora: { value: 0 },
      uIsNight: { value: 0 },
      uCloudSteps: { value: isSoftwareGl ? 2 : 6 },
      uCloudDensity: { value: 0.85 },
      uCloudDarken: { value: 0 },
      uLightningGlow: { value: 0 },
      uVolcanicHaze: { value: 0 },
      uCyberHaze: { value: 0 },
    };

    const geo = new THREE.SphereGeometry(430, 36, 22);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);

    // Subtle upward terrain ground-bounce light so vehicle undercarriages & wheel wells catch realistic soil bounce
    this.bounceLight = new THREE.DirectionalLight(0x8899aa, 0.24);
    this.bounceLight.position.set(0, -14, 4);
    this.bounceLight.castShadow = false;
  }

  public setPreset(preset: GraphicsPreset, isSoftwareGl: boolean): void {
    if (isSoftwareGl) {
      this.uniforms.uCloudSteps.value = 2;
    } else if (preset === 'high') {
      this.uniforms.uCloudSteps.value = 3;
    } else {
      this.uniforms.uCloudSteps.value = 6;
    }
  }

  public setBiome(biomeId: BiomeId): void {
    this.uniforms.uVolcanicHaze.value = biomeId === 'volcanic' ? 1.0 : 0.0;
    this.uniforms.uCyberHaze.value = biomeId === 'cyber-canyon' ? 1.0 : 0.0;

    switch (biomeId) {
      case 'volcanic':
        this.groundBounceColor.set('#5a2614');
        this.baseCloudDensity = 0.78;
        break;
      case 'aurora':
        this.groundBounceColor.set('#7fa2bf');
        this.baseCloudDensity = 0.62;
        break;
      case 'cyber-canyon':
        this.groundBounceColor.set('#a8563a');
        this.baseCloudDensity = 0.68;
        break;
      case 'monsoon':
        this.groundBounceColor.set('#3e4e42');
        this.baseCloudDensity = 1.05;
        break;
      case 'alpine':
      default:
        this.groundBounceColor.set('#6e6858');
        this.baseCloudDensity = 0.85;
        break;
    }
    this.uniforms.uCloudDensity.value = this.baseCloudDensity;
  }

  public setWeatherVisuals(cloudDensityMult: number, cloudDarken: number, lightningGlow: number): void {
    this.uniforms.uCloudDensity.value = this.baseCloudDensity * cloudDensityMult;
    this.uniforms.uCloudDarken.value = Math.max(0, Math.min(1, cloudDarken));
    this.uniforms.uLightningGlow.value = Math.max(0, Math.min(1.5, lightningGlow));
  }

  public updateLighting(
    tod: TimeOfDayLightingState,
    simTime: number,
    camPos: THREE.Vector3,
    focusX: number,
    focusY: number
  ): void {
    this.mesh.position.copy(camPos);
    this.uniforms.uZenith.value.set(tod.skyZenith);
    this.uniforms.uHorizon.value.set(tod.skyHorizon);
    this.uniforms.uSunColor.value.set(tod.sunColor);
    this.uniforms.uAurora.value = tod.auroraStrength;
    this.uniforms.uIsNight.value = tod.nightFactor;
    this.uniforms.uTime.value = simTime;

    const elev = tod.sunElevation * Math.PI * 0.5;
    const azim = tod.sunAzimuth * Math.PI;
    this.uniforms.uSunDir.value
      .set(Math.sin(azim) * Math.cos(elev), Math.sin(elev), -Math.cos(azim) * Math.cos(elev))
      .normalize();

    this.bounceLight.color.copy(this.groundBounceColor);
    this.bounceLight.intensity = 0.14 + tod.brightness * 0.24;
    this.bounceLight.position.set(focusX, focusY - 12, 4);
    this.bounceLight.target.position.set(focusX, focusY, 0);
    this.bounceLight.target.updateMatrixWorld();
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
