import * as THREE from 'three';
import { BIOMES, BiomeId, CollectibleItem } from './types';
import { ProceduralTextureLibrary } from './textures';

export const CHUNK_WIDTH = 48;
export const ROAD_HALF_WIDTH = 4.3;
export const DEFAULT_SEED_CODE = 'APEX-2026';

const SEED_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeSeedCode(raw: string): string {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  if (!cleaned) return DEFAULT_SEED_CODE;
  if (cleaned.length <= 4) return cleaned;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

export function hashSeedToUint32(seedStr: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function mixSeed(worldSeed: number, chunkIndex: number, streamTag: number): number {
  let h = worldSeed >>> 0;
  h ^= Math.imul(chunkIndex | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h ^= Math.imul(streamTag | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2f);
  return (h ^ (h >>> 16)) >>> 0;
}

export function generateRandomSeedCode(): string {
  let code = '';
  for (let i = 0; i < 8; i++) {
    const idx = Math.floor(Math.random() * SEED_ALPHABET.length);
    code += SEED_ALPHABET[idx];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

let activeSeedCode = DEFAULT_SEED_CODE;
let activeSeedUint = hashSeedToUint32(DEFAULT_SEED_CODE);
const DEFAULT_SEED_UINT = activeSeedUint;

export function setActiveTerrainSeed(seedCodeOrRaw: string): string {
  activeSeedCode = normalizeSeedCode(seedCodeOrRaw);
  activeSeedUint = hashSeedToUint32(activeSeedCode);
  return activeSeedCode;
}

export function getActiveTerrainSeedCode(): string {
  return activeSeedCode;
}

export function getActiveTerrainSeedUint(): number {
  return activeSeedUint;
}

function hash1D(n: number, streamTag = 1): number {
  const s = mixSeed(activeSeedUint, n | 0, streamTag);
  return (s & 0xffffff) / 0x1000000;
}

function smoothNoise1D(x: number, streamTag = 2): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash1D(i, streamTag) * (1 - u) + hash1D(i + 1, streamTag) * u;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic procedural elevation curve for APEX RIDGE.
 * Starts flat at x <= 4 for clean spawn, then ramps smoothly into rolling hills,
 * jump crests, and progressive climbs parameterized cleanly by active world seed.
 */
export function terrainHeightAt(x: number): number {
  if (x <= -10) {
    return Math.abs(x + 10) * 0.28;
  }
  if (x <= 4) {
    return 0;
  }

  const introBlend = smoothstep(4, 28, x);
  const diff = Math.min(1, Math.max(0, (x - 40) / 1400));

  // Derive deterministic phase offsets from activeSeedUint (0 phase offset on default seed keeps baseline smooth)
  const seedDelta = activeSeedUint === DEFAULT_SEED_UINT ? 0 : (activeSeedUint & 0xffff) / 65536;
  const p1 = seedDelta * Math.PI * 2;
  const p2 = ((activeSeedUint >>> 16) & 0xffff) / 65536 * Math.PI * 2;

  // Long macro mountain climb & valley undulation
  const macro =
    Math.sin(x * 0.022 + p1) * (3.5 + diff * 3.4) +
    Math.cos(x * 0.011 + 1.2 + p2 * 0.5) * (2.7 + diff * 2.2) +
    Math.max(0, x - 30) * 0.017;

  // Medium jump hills and rolling rhythm
  const medium =
    Math.sin(x * 0.088 + 0.4 + p2) * (1.35 + diff * 0.95) +
    (smoothNoise1D(x * 0.065, 2) - 0.5) * (2.6 + diff * 1.75);

  // Technical off-road bumps & rock steps
  const detail =
    Math.sin(x * 0.24 + p1 * 0.7) * (0.24 + diff * 0.35) +
    (smoothNoise1D(x * 0.22 + 19.3, 3) - 0.5) * (0.42 + diff * 0.62);

  return introBlend * (macro + medium + detail);
}

export function terrainSlopeAt(x: number): number {
  const eps = 0.2;
  return (terrainHeightAt(x + eps) - terrainHeightAt(x - eps)) / (2 * eps);
}

export function terrainNormalAt(x: number): { nx: number; ny: number } {
  const s = terrainSlopeAt(x);
  const inv = 1 / Math.sqrt(s * s + 1);
  return { nx: -s * inv, ny: inv };
}

export function roadCrownOffsetAt(z: number): number {
  const az = Math.abs(z);
  if (az <= 1.6) {
    return (az / 1.6) * 0.04;
  }
  if (az <= 3.5) {
    return (1 - (az - 1.6) / 1.9) * 0.04;
  }
  if (az <= ROAD_HALF_WIDTH) {
    return -((az - 3.5) / (ROAD_HALF_WIDTH - 3.5)) * 0.22;
  }
  return -0.22;
}

export function roadSurfaceY(x: number, z: number): number {
  return terrainHeightAt(x) + roadCrownOffsetAt(z);
}

/**
 * Generates deterministic collectibles for a given chunk index.
 * In eco-fuel mode (`fuelSpacingMultiplier >= 1.35`), fuel canisters spawn less frequently.
 */
export function generateChunkCollectibles(
  chunkIndex: number,
  fuelSpacingMultiplier = 1
): CollectibleItem[] {
  const items: CollectibleItem[] = [];
  if (chunkIndex < 0) return items;

  const startX = chunkIndex * CHUNK_WIDTH;
  const baseId = chunkIndex * 100;
  const rng = createMulberry32(mixSeed(activeSeedUint, chunkIndex, 17));

  // Place 2 coin arcs per chunk (skip very early spawn x < 18)
  for (let arcIdx = 0; arcIdx < 2; arcIdx++) {
    const centerOffset = 14 + arcIdx * 22 + (rng() - 0.5) * 5;
    const cx = startX + centerOffset;
    if (cx < 20) continue;

    // Sample curvature to lift coins higher over crests
    const hCenter = terrainHeightAt(cx);
    const hAvg = (terrainHeightAt(cx - 4) + terrainHeightAt(cx + 4)) * 0.5;
    const isCrest = hCenter > hAvg + 0.15;
    const arcHeight = isCrest ? 1.85 : 1.05;

    for (let i = -2; i <= 2; i++) {
      const ix = cx + i * 2.1;
      const par = 1 - (i * i) / 6.5;
      const iy = terrainHeightAt(ix) + 0.85 + arcHeight * par;
      items.push({
        id: baseId + arcIdx * 10 + (i + 2),
        type: 'coin',
        x: ix,
        y: iy,
        collected: false,
      });
    }
  }

  // Standard fuel every 4 chunks (~192m); Eco-Fuel mode ~35% wider spacing (every 5-6 chunks -> mod 6)
  const stride = fuelSpacingMultiplier >= 1.3 ? 6 : 4;
  const startChunk = fuelSpacingMultiplier >= 1.3 ? 4 : 3;
  if (chunkIndex >= startChunk && (chunkIndex - startChunk) % stride === 0) {
    const fx = startX + CHUNK_WIDTH * (0.44 + rng() * 0.16);
    items.push({
      id: baseId + 90,
      type: 'fuel',
      x: fx,
      y: terrainHeightAt(fx) + 1.05,
      collected: false,
    });
  }

  return items;
}

interface TerrainChunk {
  index: number;
  group: THREE.Group;
  collectibles: CollectibleItem[];
  coinMeshes: Map<number, THREE.Group>;
  fuelMeshes: Map<number, THREE.Group>;
}

export class TerrainManager {
  public readonly root = new THREE.Group();
  private readonly chunks = new Map<number, TerrainChunk>();
  private readonly textures: ProceduralTextureLibrary;
  private biomeId: BiomeId;
  private fuelSpacingMultiplier = 1;

  private roadMaterial: THREE.MeshStandardMaterial;
  private shoulderMaterial: THREE.MeshStandardMaterial;
  private cliffMaterial: THREE.MeshStandardMaterial;
  private rockMaterial: THREE.MeshStandardMaterial;
  private trunkMaterial: THREE.MeshStandardMaterial;
  private foliagePrimaryMat: THREE.MeshStandardMaterial;
  private foliageSecondaryMat: THREE.MeshStandardMaterial;

  private coinGeo: THREE.CylinderGeometry;
  private coinRimGeo: THREE.TorusGeometry;
  private coinMat: THREE.MeshStandardMaterial;
  private fuelBodyGeo: THREE.BoxGeometry;
  private fuelMat: THREE.MeshStandardMaterial;
  private fuelAccentMat: THREE.MeshStandardMaterial;
  private fuelGlowMat: THREE.MeshBasicMaterial;

  private mountainLayers: THREE.Mesh[] = [];
  private mountainMaterials: THREE.MeshBasicMaterial[] = [];
  private waterfallGroup: THREE.Group | null = null;
  private waterfallTex: THREE.CanvasTexture | null = null;
  private waterfallMat: THREE.MeshBasicMaterial | null = null;
  private beaconGroup: THREE.Group | null = null;
  private beaconMat: THREE.MeshBasicMaterial | null = null;

  private readonly terrainSlopeUniforms = {
    uShoulderColor: { value: new THREE.Color(0x52483e) },
    uCliffColor: { value: new THREE.Color(0x4b423a) },
  };

  constructor(textures: ProceduralTextureLibrary, initialBiome: BiomeId) {
    this.textures = textures;
    this.biomeId = initialBiome;

    const biome = BIOMES[initialBiome];
    const bTex = this.textures.getBiomeTextures(initialBiome);
    this.terrainSlopeUniforms.uShoulderColor.value.set(biome.shoulderColor);
    this.terrainSlopeUniforms.uCliffColor.value.set(biome.cliffBaseColor);

    this.roadMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(biome.surfaceTint),
      map: bTex.surfaceAlbedo,
      normalMap: bTex.surfaceNormal,
      normalScale: new THREE.Vector2(1.25, 1.25),
      roughnessMap: bTex.surfaceRoughness,
      aoMap: bTex.surfaceAO,
      aoMapIntensity: 0.65,
      roughness: biome.surfaceRoughnessBase,
      metalness: 0.05,
    });
    this.attachTerrainTriplanarShader(this.roadMaterial, true);

    this.shoulderMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(biome.shoulderColor),
      roughness: 0.9,
      metalness: 0.02,
    });

    this.cliffMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: bTex.cliffAlbedo,
      normalMap: bTex.cliffNormal,
      normalScale: new THREE.Vector2(1.45, 1.45),
      aoMap: bTex.cliffAO,
      aoMapIntensity: 0.72,
      emissiveMap: bTex.cliffEmissive,
      emissive: new THREE.Color(biome.emissiveColor),
      emissiveIntensity: biome.emissiveIntensity,
      roughness: 0.88,
      metalness: 0.06,
      vertexColors: true,
    });
    this.attachTerrainTriplanarShader(this.cliffMaterial, false);

    this.rockMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(biome.rockColor),
      roughness: 0.86,
      metalness: 0.08,
      flatShading: true,
    });

    this.trunkMaterial = new THREE.MeshStandardMaterial({
      color: 0x422d1f,
      roughness: 0.92,
      metalness: 0.02,
    });

    this.foliagePrimaryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(biome.foliagePrimary),
      roughness: 0.84,
      metalness: 0.02,
      flatShading: true,
    });

    this.foliageSecondaryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(biome.foliageSecondary),
      roughness: 0.72,
      metalness: 0.04,
      flatShading: true,
    });

    // Shared collectible geometries/materials
    this.coinGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.09, 20);
    this.coinGeo.rotateX(Math.PI / 2);
    this.coinRimGeo = new THREE.TorusGeometry(0.42, 0.045, 8, 24);
    this.coinMat = new THREE.MeshStandardMaterial({
      color: 0xffd04d,
      emissive: 0xff9b1a,
      emissiveIntensity: 0.55,
      metalness: 0.88,
      roughness: 0.18,
    });

    this.fuelBodyGeo = new THREE.BoxGeometry(0.68, 0.88, 0.44);
    this.fuelMat = new THREE.MeshStandardMaterial({
      color: 0xe11d48,
      emissive: 0x9f1239,
      emissiveIntensity: 0.35,
      roughness: 0.32,
      metalness: 0.25,
    });
    this.fuelAccentMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.65,
      roughness: 0.25,
      metalness: 0.5,
    });
    this.fuelGlowMat = new THREE.MeshBasicMaterial({
      color: 0xff4d6d,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.buildParallaxMountains();
  }

  private buildParallaxMountains(): void {
    const biome = BIOMES[this.biomeId];
    const depths = [-165, -105, -62, -30];
    const heights = [58, 42, 28, 18];
    const freqs = [0.011, 0.017, 0.025, 0.036];

    for (let layer = 0; layer < 4; layer++) {
      const span = 560;
      const segs = 160;
      const geo = new THREE.BufferGeometry();
      const positions = new Float32Array((segs + 1) * 2 * 3);
      const indices: number[] = [];

      for (let i = 0; i <= segs; i++) {
        const x = -span * 0.5 + (i / segs) * span;
        const n1 = Math.sin(x * freqs[layer] + layer * 2.1);
        const n2 = Math.cos(x * freqs[layer] * 2.3 + layer * 4.7) * 0.5;
        const ridge = Math.abs(Math.sin(x * freqs[layer] * 1.45 + layer)) * 0.85;
        const topY = (n1 * 0.5 + n2 * 0.4 + ridge) * heights[layer] + heights[layer] * 0.42 - 6;
        const botY = -95;

        const vIdx = i * 2;
        positions[vIdx * 3] = x;
        positions[vIdx * 3 + 1] = topY;
        positions[vIdx * 3 + 2] = 0;

        positions[(vIdx + 1) * 3] = x;
        positions[(vIdx + 1) * 3 + 1] = botY;
        positions[(vIdx + 1) * 3 + 2] = 0;

        if (i < segs) {
          const a = vIdx;
          const b = vIdx + 1;
          const c = vIdx + 2;
          const d = vIdx + 3;
          indices.push(a, b, c, c, b, d);
        }
      }

      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();

      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(biome.mountainColors[layer]),
        fog: true,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.z = depths[layer];
      this.mountainLayers.push(mesh);
      this.mountainMaterials.push(mat);
      this.root.add(mesh);
    }

    // Monsoon mid-background animated scrolling waterfall ribbons
    const wfCanvas = document.createElement('canvas');
    wfCanvas.width = 128;
    wfCanvas.height = 256;
    const wCtx = wfCanvas.getContext('2d')!;
    wCtx.clearRect(0, 0, 128, 256);
    const wGrad = wCtx.createLinearGradient(0, 0, 128, 0);
    wGrad.addColorStop(0.0, 'rgba(180,245,235,0)');
    wGrad.addColorStop(0.22, 'rgba(190,248,238,0.55)');
    wGrad.addColorStop(0.5, 'rgba(235,255,252,0.85)');
    wGrad.addColorStop(0.78, 'rgba(190,248,238,0.55)');
    wGrad.addColorStop(1.0, 'rgba(180,245,235,0)');
    wCtx.fillStyle = wGrad;
    wCtx.fillRect(0, 0, 128, 256);
    for (let s = 0; s < 26; s++) {
      const sx = 14 + ((s * 37) % 100);
      const sy = (s * 53) % 256;
      const sh = 26 + ((s * 19) % 44);
      wCtx.fillStyle = s % 2 === 0 ? 'rgba(255,255,255,0.68)' : 'rgba(140,230,210,0.45)';
      wCtx.fillRect(sx, sy, 4 + (s % 4), sh);
      wCtx.fillRect(sx, sy - 256, 4 + (s % 4), sh);
    }
    this.waterfallTex = new THREE.CanvasTexture(wfCanvas);
    this.waterfallTex.wrapS = THREE.ClampToEdgeWrapping;
    this.waterfallTex.wrapT = THREE.RepeatWrapping;
    this.waterfallTex.repeat.set(1, 2.2);
    this.waterfallTex.colorSpace = THREE.SRGBColorSpace;

    this.waterfallMat = new THREE.MeshBasicMaterial({
      map: this.waterfallTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      fog: true,
      side: THREE.DoubleSide,
    });
    this.waterfallGroup = new THREE.Group();
    const wfOffsets = [-190, -110, -35, 42, 120, 200];
    for (let i = 0; i < wfOffsets.length; i++) {
      const wPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(3.2 + (i % 2) * 1.4, 46),
        this.waterfallMat
      );
      wPlane.position.set(wfOffsets[i], -6, 0.4);
      this.waterfallGroup.add(wPlane);
    }
    this.waterfallGroup.visible = Boolean(biome.hasWaterfalls);
    this.mountainLayers[2].add(this.waterfallGroup);

    // Cyber-canyon glowing horizon beacon spires
    this.beaconMat = new THREE.MeshBasicMaterial({
      color: 0xf2d7ee,
      transparent: true,
      opacity: 0.65,
      fog: true,
    });
    this.beaconGroup = new THREE.Group();
    const spireOffsets = [-210, -125, -45, 38, 118, 195];
    for (let i = 0; i < spireOffsets.length; i++) {
      const spire = new THREE.Mesh(
        new THREE.BoxGeometry(0.95, 22 + (i % 3) * 8, 0.95),
        this.beaconMat
      );
      spire.position.set(spireOffsets[i], 14, 0.35);
      const tip = new THREE.Mesh(
        new THREE.OctahedronGeometry(1.15, 0),
        this.beaconMat
      );
      tip.position.set(spireOffsets[i], 26 + (i % 3) * 8, 0.35);
      this.beaconGroup.add(spire, tip);
    }
    this.beaconGroup.visible = this.biomeId === 'cyber-canyon';
    this.mountainLayers[2].add(this.beaconGroup);
  }

  private attachTerrainTriplanarShader(
    mat: THREE.MeshStandardMaterial,
    isRoad: boolean
  ): void {
    mat.customProgramCacheKey = () => `apex-terrain-triplanar-${isRoad ? 'road' : 'cliff'}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uShoulderColor = this.terrainSlopeUniforms.uShoulderColor;
      shader.uniforms.uCliffColor = this.terrainSlopeUniforms.uCliffColor;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vTerrainWorldPos;
          varying vec3 vTerrainWorldNormal;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vec4 tWorldPos = modelMatrix * vec4(transformed, 1.0);
          vTerrainWorldPos = tWorldPos.xyz;
          vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uShoulderColor;
          uniform vec3 uCliffColor;
          varying vec3 vTerrainWorldPos;
          varying vec3 vTerrainWorldNormal;
          float tHash21(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }
          float tMacroNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = tHash21(i);
            float b = tHash21(i + vec2(1.0, 0.0));
            float c = tHash21(i + vec2(0.0, 1.0));
            float d = tHash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float slopeWeight = smoothstep(0.42, 0.78, clamp(vTerrainWorldNormal.y, 0.0, 1.0));
          float macroBreakup = tMacroNoise(vTerrainWorldPos.xz * 0.045);
          diffuseColor.rgb *= (0.86 + macroBreakup * 0.28);
          ${
            isRoad
              ? `float zBevel = smoothstep(3.15, ${ROAD_HALF_WIDTH.toFixed(2)}, abs(vTerrainWorldPos.z));
          diffuseColor.rgb = mix(diffuseColor.rgb, uCliffColor * (0.9 + macroBreakup * 0.22), (1.0 - slopeWeight) * 0.42);
          diffuseColor.rgb = mix(diffuseColor.rgb, uShoulderColor * (0.85 + macroBreakup * 0.25), zBevel * 0.65);`
              : `diffuseColor.rgb = mix(diffuseColor.rgb, uShoulderColor, slopeWeight * 0.25);`
          }`
        );
    };
    mat.needsUpdate = true;
  }

  public refreshTextures(): void {
    const bTex = this.textures.getBiomeTextures(this.biomeId);
    this.roadMaterial.map = bTex.surfaceAlbedo;
    this.roadMaterial.normalMap = bTex.surfaceNormal;
    this.roadMaterial.roughnessMap = bTex.surfaceRoughness;
    this.roadMaterial.aoMap = bTex.surfaceAO;
    this.roadMaterial.needsUpdate = true;

    this.cliffMaterial.map = bTex.cliffAlbedo;
    this.cliffMaterial.normalMap = bTex.cliffNormal;
    this.cliffMaterial.aoMap = bTex.cliffAO;
    this.cliffMaterial.emissiveMap = bTex.cliffEmissive;
    this.cliffMaterial.needsUpdate = true;
  }

  public setBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;
    const biome = BIOMES[biomeId];
    const bTex = this.textures.getBiomeTextures(biomeId);

    this.terrainSlopeUniforms.uShoulderColor.value.set(biome.shoulderColor);
    this.terrainSlopeUniforms.uCliffColor.value.set(biome.cliffBaseColor);

    this.roadMaterial.color.set(biome.surfaceTint);
    this.roadMaterial.map = bTex.surfaceAlbedo;
    this.roadMaterial.normalMap = bTex.surfaceNormal;
    this.roadMaterial.roughnessMap = bTex.surfaceRoughness;
    this.roadMaterial.aoMap = bTex.surfaceAO;
    this.roadMaterial.roughness = biome.surfaceRoughnessBase;
    this.roadMaterial.needsUpdate = true;

    this.shoulderMaterial.color.set(biome.shoulderColor);

    this.cliffMaterial.map = bTex.cliffAlbedo;
    this.cliffMaterial.normalMap = bTex.cliffNormal;
    this.cliffMaterial.aoMap = bTex.cliffAO;
    this.cliffMaterial.emissiveMap = bTex.cliffEmissive;
    this.cliffMaterial.emissive.set(biome.emissiveColor);
    this.cliffMaterial.emissiveIntensity = biome.emissiveIntensity;
    this.cliffMaterial.needsUpdate = true;

    this.rockMaterial.color.set(biome.rockColor);
    this.foliagePrimaryMat.color.set(biome.foliagePrimary);
    this.foliageSecondaryMat.color.set(biome.foliageSecondary);

    for (let i = 0; i < this.mountainMaterials.length; i++) {
      this.mountainMaterials[i].color.set(biome.mountainColors[i]);
    }
    if (this.waterfallGroup) {
      this.waterfallGroup.visible = Boolean(biome.hasWaterfalls);
    }
    if (this.beaconGroup) {
      this.beaconGroup.visible = biomeId === 'cyber-canyon';
    }
    // Rebuild chunks so trackside flora/rocks reflect new biome silhouette cleanly
    this.resetCollectibles();
  }

  public setFuelSpacing(mult: number): void {
    const clamped = Math.max(0.5, mult);
    if (Math.abs(clamped - this.fuelSpacingMultiplier) > 0.01) {
      this.fuelSpacingMultiplier = clamped;
      this.resetCollectibles();
    }
  }

  public update(vehicleX: number, timeSec: number): void {
    const currentChunk = Math.floor(vehicleX / CHUNK_WIDTH);
    const minChunk = currentChunk - 1;
    const maxChunk = currentChunk + 3;

    // Remove out-of-range chunks
    for (const [idx, chunk] of this.chunks.entries()) {
      if (idx < minChunk || idx > maxChunk) {
        this.disposeChunk(chunk);
        this.chunks.delete(idx);
      }
    }

    // Build missing chunks
    for (let idx = minChunk; idx <= maxChunk; idx++) {
      if (!this.chunks.has(idx)) {
        const chunk = this.buildChunk(idx);
        this.chunks.set(idx, chunk);
        this.root.add(chunk.group);
      }
    }

    // Animate visible collectibles
    for (const chunk of this.chunks.values()) {
      for (const [id, coinGroup] of chunk.coinMeshes.entries()) {
        const item = chunk.collectibles.find((c) => c.id === id);
        if (item && item.collected) {
          coinGroup.visible = false;
        } else {
          coinGroup.rotation.y = timeSec * 3.1 + id * 0.4;
          coinGroup.position.y += Math.sin(timeSec * 3.5 + id) * 0.0018;
        }
      }
      for (const [id, fuelGroup] of chunk.fuelMeshes.entries()) {
        const item = chunk.collectibles.find((c) => c.id === id);
        if (item && item.collected) {
          fuelGroup.visible = false;
        } else {
          fuelGroup.rotation.y = Math.sin(timeSec * 1.8 + id) * 0.32;
        }
      }
    }

    // Parallax mountain layers follow camera smoothly with depth parallax
    const parallaxScales = [0.94, 0.86, 0.72, 0.54];
    const baseY = terrainHeightAt(vehicleX) * 0.35;
    for (let i = 0; i < this.mountainLayers.length; i++) {
      const m = this.mountainLayers[i];
      const p = parallaxScales[i];
      m.position.x = vehicleX * p + (Math.floor((vehicleX * (1 - p)) / 240) * 240);
      m.position.y = baseY - 2;
    }

    // Animate scrolling waterfalls in Monsoon Highlands
    if (this.waterfallTex && this.waterfallGroup?.visible) {
      this.waterfallTex.offset.y = (timeSec * 0.65) % 1;
    }
  }

  public getNearbyCollectibles(vehicleX: number): CollectibleItem[] {
    const cIdx = Math.floor(vehicleX / CHUNK_WIDTH);
    const out: CollectibleItem[] = [];
    for (let i = cIdx - 1; i <= cIdx + 2; i++) {
      const c = this.chunks.get(i);
      if (c) {
        for (const item of c.collectibles) {
          if (!item.collected) out.push(item);
        }
      }
    }
    return out;
  }

  public resetCollectibles(): void {
    for (const chunk of this.chunks.values()) {
      this.disposeChunk(chunk);
    }
    this.chunks.clear();
  }

  private disposeChunk(chunk: TerrainChunk): void {
    this.root.remove(chunk.group);
    chunk.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        if (
          mesh.geometry !== this.coinGeo &&
          mesh.geometry !== this.coinRimGeo &&
          mesh.geometry !== this.fuelBodyGeo
        ) {
          mesh.geometry.dispose();
        }
      }
    });
  }

  private buildChunk(chunkIndex: number): TerrainChunk {
    const group = new THREE.Group();
    const startX = chunkIndex * CHUNK_WIDTH;
    const stepX = 0.5;
    const numSamples = Math.round(CHUNK_WIDTH / stepX);

    // 1. Road Ribbon Geometry (multi-strip Z cross-section for tire-track crown & bevels)
    const zSlices = [-ROAD_HALF_WIDTH, -3.5, -1.6, 0, 1.6, 3.5, ROAD_HALF_WIDTH];
    const zOffsets = [-0.22, 0.0, 0.04, 0.0, 0.04, 0.0, -0.22];
    const nz = zSlices.length;
    const roadPos = new Float32Array((numSamples + 1) * nz * 3);
    const roadUv = new Float32Array((numSamples + 1) * nz * 2);
    const roadIdx: number[] = [];

    for (let ix = 0; ix <= numSamples; ix++) {
      const wx = startX + ix * stepX;
      const wy = terrainHeightAt(wx);
      const u = wx * 0.14;
      for (let iz = 0; iz < nz; iz++) {
        const vIdx = ix * nz + iz;
        roadPos[vIdx * 3] = wx;
        roadPos[vIdx * 3 + 1] = wy + zOffsets[iz];
        roadPos[vIdx * 3 + 2] = zSlices[iz];

        roadUv[vIdx * 2] = u;
        roadUv[vIdx * 2 + 1] = (zSlices[iz] + ROAD_HALF_WIDTH) / (ROAD_HALF_WIDTH * 2);
      }

      if (ix < numSamples) {
        for (let iz = 0; iz < nz - 1; iz++) {
          const a = ix * nz + iz;
          const b = a + 1;
          const c = (ix + 1) * nz + iz;
          const d = c + 1;
          roadIdx.push(a, b, c, c, b, d);
        }
      }
    }

    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute('position', new THREE.BufferAttribute(roadPos, 3));
    roadGeo.setAttribute('uv', new THREE.BufferAttribute(roadUv, 2));
    roadGeo.setAttribute('uv2', new THREE.BufferAttribute(roadUv, 2));
    roadGeo.setIndex(roadIdx);
    roadGeo.computeVertexNormals();
    const roadMesh = new THREE.Mesh(roadGeo, this.roadMaterial);
    roadMesh.receiveShadow = true;
    roadMesh.castShadow = false;
    group.add(roadMesh);

    // 2. Shoulder Trim Strips & Back-Side Valley Apron (prevents any background gap behind road)
    for (const side of [-1, 1]) {
      const shPos = new Float32Array((numSamples + 1) * 2 * 3);
      const shIdx: number[] = [];
      const zInner = side * (ROAD_HALF_WIDTH - 0.15);
      const zOuter = side < 0 ? -(ROAD_HALF_WIDTH + 18.0) : ROAD_HALF_WIDTH + 0.55;
      for (let ix = 0; ix <= numSamples; ix++) {
        const wx = startX + ix * stepX;
        const wy = terrainHeightAt(wx);
        const vIdx = ix * 2;
        if (side < 0) {
          const backUndulation = Math.sin(wx * 0.14) * 1.1 + 1.8;
          shPos[vIdx * 3] = wx;
          shPos[vIdx * 3 + 1] = wy - backUndulation;
          shPos[vIdx * 3 + 2] = zOuter;

          shPos[(vIdx + 1) * 3] = wx;
          shPos[(vIdx + 1) * 3 + 1] = wy - 0.16;
          shPos[(vIdx + 1) * 3 + 2] = zInner;
        } else {
          shPos[vIdx * 3] = wx;
          shPos[vIdx * 3 + 1] = wy - 0.16;
          shPos[vIdx * 3 + 2] = zInner;

          shPos[(vIdx + 1) * 3] = wx;
          shPos[(vIdx + 1) * 3 + 1] = wy - 0.28;
          shPos[(vIdx + 1) * 3 + 2] = zOuter;
        }

        if (ix < numSamples) {
          const a = vIdx;
          const b = vIdx + 1;
          const c = vIdx + 2;
          const d = vIdx + 3;
          shIdx.push(a, b, c, c, b, d);
        }
      }
      const shGeo = new THREE.BufferGeometry();
      shGeo.setAttribute('position', new THREE.BufferAttribute(shPos, 3));
      shGeo.setIndex(shIdx);
      shGeo.computeVertexNormals();
      const shMesh = new THREE.Mesh(shGeo, this.shoulderMaterial);
      shMesh.receiveShadow = true;
      group.add(shMesh);
    }

    // 3. Stratified Cliff Cross-Section facing camera (z = +ROAD_HALF_WIDTH)
    const cliffRows = 6;
    const cliffDepth = 28;
    const cliffPos = new Float32Array((numSamples + 1) * cliffRows * 3);
    const cliffUv = new Float32Array((numSamples + 1) * cliffRows * 2);
    const cliffColors = new Float32Array((numSamples + 1) * cliffRows * 3);
    const cliffIdx: number[] = [];
    const baseCol = new THREE.Color(0x9a938d);
    const deepCol = new THREE.Color(0x3a3432);

    for (let ix = 0; ix <= numSamples; ix++) {
      const wx = startX + ix * stepX;
      const topY = terrainHeightAt(wx) - 0.22;
      for (let ir = 0; ir < cliffRows; ir++) {
        const t = ir / (cliffRows - 1);
        const wy = topY - t * cliffDepth;
        // Subtle geological overhang & ledge relief in Z
        const zBump =
          ir === 0
            ? 0
            : Math.sin(wx * 0.26 + ir * 1.4) * 0.35 + Math.cos(wx * 0.11 - ir * 0.8) * 0.25;
        const vIdx = ix * cliffRows + ir;
        cliffPos[vIdx * 3] = wx;
        cliffPos[vIdx * 3 + 1] = wy;
        cliffPos[vIdx * 3 + 2] = ROAD_HALF_WIDTH + 0.52 + zBump;

        cliffUv[vIdx * 2] = wx * 0.08;
        cliffUv[vIdx * 2 + 1] = 1 - t * 2.2;

        const shade = 1 - t * 0.58;
        const c = baseCol.clone().lerp(deepCol, t).multiplyScalar(shade);
        cliffColors[vIdx * 3] = c.r;
        cliffColors[vIdx * 3 + 1] = c.g;
        cliffColors[vIdx * 3 + 2] = c.b;
      }

      if (ix < numSamples) {
        for (let ir = 0; ir < cliffRows - 1; ir++) {
          const a = ix * cliffRows + ir;
          const b = a + 1;
          const c = (ix + 1) * cliffRows + ir;
          const d = c + 1;
          cliffIdx.push(a, b, c, c, b, d);
        }
      }
    }

    const cliffGeo = new THREE.BufferGeometry();
    cliffGeo.setAttribute('position', new THREE.BufferAttribute(cliffPos, 3));
    cliffGeo.setAttribute('uv', new THREE.BufferAttribute(cliffUv, 2));
    cliffGeo.setAttribute('uv2', new THREE.BufferAttribute(cliffUv, 2));
    cliffGeo.setAttribute('color', new THREE.BufferAttribute(cliffColors, 3));
    cliffGeo.setIndex(cliffIdx);
    cliffGeo.computeVertexNormals();
    const cliffMesh = new THREE.Mesh(cliffGeo, this.cliffMaterial);
    cliffMesh.receiveShadow = true;
    group.add(cliffMesh);

    // 4. Trackside Composite 3D Trees, Boulders & Distance Mileposts (deterministic per active seed)
    const propRng = createMulberry32(mixSeed(activeSeedUint, chunkIndex, 29));
    for (let i = 0; i < 6; i++) {
      const h = propRng();
      const px = startX + 4 + i * 7.5 + h * 3.5;
      const py = terrainHeightAt(px);
      const pz = -5.6 - propRng() * 7.2;

      if (h > 0.28) {
        const tree = this.buildCompositeTree(0.85 + h * 0.75);
        tree.position.set(px, py - 0.15, pz);
        tree.rotation.y = h * Math.PI * 2;
        group.add(tree);
      } else {
        const rock = this.buildCompositeBoulder(0.7 + h * 1.4);
        rock.position.set(px, py - 0.15, pz + 1.1);
        rock.rotation.set(h * 0.4, h * 3.1, 0);
        group.add(rock);
      }
    }

    // Distance milepost every 100m (or near multiples of 100 within chunk)
    const firstHundred = Math.ceil(startX / 100) * 100;
    if (firstHundred >= 100 && firstHundred < startX + CHUNK_WIDTH) {
      const py = terrainHeightAt(firstHundred);
      const sign = this.buildDistanceMarker(firstHundred);
      sign.position.set(firstHundred, py - 0.05, -ROAD_HALF_WIDTH - 0.65);
      group.add(sign);
    }

    // 5. Collectibles (Coins & Fuel Canisters)
    const collectibles = generateChunkCollectibles(chunkIndex, this.fuelSpacingMultiplier);
    const coinMeshes = new Map<number, THREE.Group>();
    const fuelMeshes = new Map<number, THREE.Group>();

    for (const item of collectibles) {
      if (item.type === 'coin') {
        const cg = new THREE.Group();
        const disc = new THREE.Mesh(this.coinGeo, this.coinMat);
        const rim = new THREE.Mesh(this.coinRimGeo, this.coinMat);
        cg.add(disc, rim);
        cg.position.set(item.x, item.y, 0);
        group.add(cg);
        coinMeshes.set(item.id, cg);
      } else {
        const fg = this.buildFuelCanisterMesh();
        fg.position.set(item.x, item.y, 0);
        group.add(fg);
        fuelMeshes.set(item.id, fg);
      }
    }

    return {
      index: chunkIndex,
      group,
      collectibles,
      coinMeshes,
      fuelMeshes,
    };
  }

  private buildCompositeTree(scale: number): THREE.Group {
    const g = new THREE.Group();
    if (this.biomeId === 'cyber-canyon') {
      // Sculpted desert spire / agave silhouette
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(0.45 * scale, 0.82 * scale, 2.2 * scale, 6),
        this.rockMaterial
      );
      base.position.y = 1.1 * scale;
      base.castShadow = true;
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18 * scale, 0.52 * scale, 1.45 * scale, 6),
        this.foliageSecondaryMat
      );
      cap.position.y = 2.75 * scale;
      cap.castShadow = true;
      const crystal = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.42 * scale, 0),
        this.foliagePrimaryMat
      );
      crystal.position.set(0.45 * scale, 0.65 * scale, 0.35 * scale);
      g.add(base, cap, crystal);
      return g;
    }

    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14 * scale, 0.24 * scale, 1.35 * scale, 7),
      this.trunkMaterial
    );
    trunk.position.y = 0.65 * scale;
    trunk.castShadow = true;
    g.add(trunk);

    if (this.biomeId === 'monsoon') {
      // Broad layered highland rainforest canopy
      for (let t = 0; t < 3; t++) {
        const canopy = new THREE.Mesh(
          new THREE.DodecahedronGeometry((1.28 - t * 0.22) * scale, 0),
          t === 2 ? this.foliageSecondaryMat : this.foliagePrimaryMat
        );
        canopy.scale.set(1.25, 0.62, 1.15);
        canopy.position.set((t - 1) * 0.32 * scale, (1.75 + t * 0.72) * scale, 0);
        canopy.castShadow = true;
        canopy.receiveShadow = true;
        g.add(canopy);
      }
      return g;
    }

    for (let t = 0; t < 3; t++) {
      const tier = new THREE.Mesh(
        new THREE.ConeGeometry((1.45 - t * 0.34) * scale, (2.1 - t * 0.3) * scale, 7),
        t === 2 ? this.foliageSecondaryMat : this.foliagePrimaryMat
      );
      tier.position.y = (1.9 + t * 1.15) * scale;
      tier.rotation.y = t * 0.5;
      tier.castShadow = true;
      tier.receiveShadow = true;
      g.add(tier);
    }
    return g;
  }

  private buildCompositeBoulder(scale: number): THREE.Group {
    const g = new THREE.Group();
    const main = new THREE.Mesh(new THREE.DodecahedronGeometry(0.95 * scale, 0), this.rockMaterial);
    main.scale.set(1.2, 0.78, 1.0);
    main.position.y = 0.42 * scale;
    main.castShadow = true;
    main.receiveShadow = true;
    const sub = new THREE.Mesh(new THREE.DodecahedronGeometry(0.55 * scale, 0), this.rockMaterial);
    sub.position.set(0.65 * scale, 0.28 * scale, 0.25 * scale);
    sub.castShadow = true;
    g.add(main, sub);
    return g;
  }

  private buildDistanceMarker(meters: number): THREE.Group {
    const g = new THREE.Group();
    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.07, 2.3, 8),
      this.rockMaterial
    );
    post.position.y = 1.15;
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(1.4, 0.68, 0.1),
      this.fuelAccentMat
    );
    board.position.y = 2.05;

    // Crisp procedural sign canvas
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, 240, 112);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 54px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${meters}M`, 128, 66);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(1.32, 0.6),
      new THREE.MeshBasicMaterial({ map: tex })
    );
    face.position.set(0, 2.05, 0.055);
    g.add(post, board, face);
    return g;
  }

  private buildFuelCanisterMesh(): THREE.Group {
    const g = new THREE.Group();
    const body = new THREE.Mesh(this.fuelBodyGeo, this.fuelMat);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.22, 10), this.fuelAccentMat);
    cap.position.set(0.18, 0.52, 0);
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.12, 0.16), this.fuelMat);
    handle.position.set(-0.1, 0.48, 0);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.71, 0.16, 0.46), this.fuelAccentMat);
    stripe.position.y = 0.05;
    const halo = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.74, 24), this.fuelGlowMat);
    g.add(body, cap, handle, stripe, halo);
    return g;
  }

  public dispose(): void {
    this.resetCollectibles();
    for (const m of this.mountainLayers) {
      this.root.remove(m);
      m.geometry.dispose();
    }
    this.mountainLayers = [];
    for (const mat of this.mountainMaterials) {
      mat.dispose();
    }
    this.mountainMaterials = [];
    if (this.waterfallGroup) {
      this.waterfallGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) (obj as THREE.Mesh).geometry.dispose();
      });
    }
    if (this.beaconGroup) {
      this.beaconGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) (obj as THREE.Mesh).geometry.dispose();
      });
    }
    this.waterfallTex?.dispose();
    this.waterfallMat?.dispose();
    this.beaconMat?.dispose();

    this.roadMaterial.dispose();
    this.shoulderMaterial.dispose();
    this.cliffMaterial.dispose();
    this.rockMaterial.dispose();
    this.trunkMaterial.dispose();
    this.foliagePrimaryMat.dispose();
    this.foliageSecondaryMat.dispose();
    this.coinGeo.dispose();
    this.coinRimGeo.dispose();
    this.coinMat.dispose();
    this.fuelBodyGeo.dispose();
    this.fuelMat.dispose();
    this.fuelAccentMat.dispose();
    this.fuelGlowMat.dispose();
  }
}
