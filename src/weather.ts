import * as THREE from 'three';
import { BiomeId, DynamicWeatherState, GraphicsPreset, WeatherMode, WeatherModeId } from './types';
import { VehiclePhysics } from './physics';
import { normalizeWeatherMode } from './dynamicWeather';
import {
  CHUNK_WIDTH,
  createMulberry32,
  getActiveTerrainSeedUint,
  mixSeed,
  roadSurfaceY,
  terrainSlopeAt,
} from './terrain';

export interface WetPatchSpan {
  centerX: number;
  halfLen: number;
  centerZ: number;
  halfWidth: number;
}

/**
 * Deterministically selects flatter road dips and valleys in a chunk
 * to place glossy rain puddles / obsidian slabs / mirror black-ice sheets.
 */
export function getWetPatchSpansForChunk(chunkIndex: number): WetPatchSpan[] {
  const spans: WetPatchSpan[] = [];
  if (chunkIndex < 0) return spans;

  const startX = chunkIndex * CHUNK_WIDTH;
  const candidateOffsets = [12, 24, 38];
  const rng = createMulberry32(mixSeed(getActiveTerrainSeedUint(), chunkIndex, 37));

  for (let i = 0; i < candidateOffsets.length; i++) {
    const jitter = (rng() - 0.5) * 4.2;
    const lenRoll = rng();
    const widthRoll = rng();
    const zRoll = rng();
    const cx = startX + candidateOffsets[i] + jitter;
    if (cx < 10) continue;

    const slope = Math.abs(terrainSlopeAt(cx));
    const slopeBefore = Math.abs(terrainSlopeAt(cx - 2.5));
    const slopeAfter = Math.abs(terrainSlopeAt(cx + 2.5));
    if (slope < 0.26 && slopeBefore < 0.34 && slopeAfter < 0.34) {
      const halfLen = 2.6 + lenRoll * 2.1;
      const halfWidth = 1.85 + widthRoll * 0.95;
      const centerZ = (zRoll - 0.5) * 1.4;
      spans.push({ centerX: cx, halfLen, centerZ, halfWidth });
    }
  }

  return spans;
}

export function isPointOnWetPatch(x: number, z: number, spans: WetPatchSpan[]): number {
  let maxStrength = 0;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    const dx = (x - s.centerX) / s.halfLen;
    const dz = (z - s.centerZ) / s.halfWidth;
    const distSq = dx * dx + dz * dz;
    if (distSq < 1.0) {
      const strength = 1.0 - distSq;
      if (strength > maxStrength) maxStrength = strength;
    }
  }
  return maxStrength;
}

interface WetPatchChunk {
  index: number;
  mesh: THREE.Mesh;
  spans: WetPatchSpan[];
}

interface WeatherSlot {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  scale: number;
  phase: number;
}

interface SpraySlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  scale0: number;
}

const MAX_PRECIP = 320;
const MAX_MIST = 12;
const MAX_SPRAY = 120;

const _dummy = new THREE.Object3D();
const _col = new THREE.Color();

export class WeatherSystem {
  public readonly root = new THREE.Group();
  private readonly patchRoot = new THREE.Group();
  private readonly precipGroup = new THREE.Group();

  private readonly patchChunks = new Map<number, WetPatchChunk>();
  private readonly wetMaterial: THREE.MeshPhysicalMaterial;
  private readonly rippleNormalTex: THREE.CanvasTexture;
  private readonly patchAlphaTex: THREE.CanvasTexture;
  private readonly volcanicCreviceTex: THREE.CanvasTexture;

  private readonly precipMesh: THREE.InstancedMesh;
  private readonly precipMat: THREE.MeshBasicMaterial;
  private readonly precipPool: WeatherSlot[] = [];

  private readonly mistMesh: THREE.InstancedMesh;
  private readonly mistMat: THREE.MeshBasicMaterial;
  private readonly mistPool: WeatherSlot[] = [];

  private readonly sprayMesh: THREE.InstancedMesh;
  private readonly sprayMat: THREE.MeshBasicMaterial;
  private readonly sprayPool: SpraySlot[] = [];
  private sprayCursor = 0;

  private biomeId: BiomeId;
  private weatherMode: WeatherModeId = 'dynamic-fronts';
  private preset: GraphicsPreset = 'ultra';
  private activePrecipCount = 240;
  private frontPrecipScale = 1.0;
  private frontWindVx = 0;

  constructor(renderer: THREE.WebGLRenderer, isSoftwareGl: boolean, initialBiome: BiomeId) {
    this.biomeId = initialBiome;
    const anisotropy = isSoftwareGl ? 1 : renderer.capabilities.getMaxAnisotropy();

    this.rippleNormalTex = this.buildRippleNormalTexture(anisotropy);
    this.patchAlphaTex = this.buildOvalAlphaTexture();
    this.volcanicCreviceTex = this.buildVolcanicCreviceTexture();

    this.wetMaterial = new THREE.MeshPhysicalMaterial({
      color: 0x2c2219,
      roughness: 0.06,
      metalness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 2.2,
      normalMap: this.rippleNormalTex,
      normalScale: new THREE.Vector2(0.32, 0.32),
      alphaMap: this.patchAlphaTex,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.root.add(this.patchRoot, this.precipGroup);

    // Lightweight GPU-friendly precipitation InstancedMesh
    const precipGeo = new THREE.BoxGeometry(1, 1, 1);
    this.precipMat = new THREE.MeshBasicMaterial({
      color: 0xd8ecff,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.precipMesh = new THREE.InstancedMesh(precipGeo, this.precipMat, MAX_PRECIP);
    this.precipMesh.frustumCulled = false;

    for (let i = 0; i < MAX_PRECIP; i++) {
      this.precipPool.push({
        x: (Math.random() - 0.5) * 52,
        y: (Math.random() - 0.5) * 28,
        z: -12 + Math.random() * 20,
        vx: 0,
        vy: 0,
        vz: 0,
        scale: 0.7 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
      });
    }

    // Soft mist / atmospheric haze layers
    const mistTex = this.buildMistTexture();
    const mistGeo = new THREE.PlaneGeometry(16, 3.8);
    this.mistMat = new THREE.MeshBasicMaterial({
      color: 0xdceeff,
      map: mistTex,
      transparent: true,
      opacity: 0.15,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mistMesh = new THREE.InstancedMesh(mistGeo, this.mistMat, MAX_MIST);
    this.mistMesh.frustumCulled = false;
    for (let i = 0; i < MAX_MIST; i++) {
      this.mistPool.push({
        x: (Math.random() - 0.5) * 60,
        y: -2 + Math.random() * 6,
        z: -10 + Math.random() * 14,
        vx: 0.6 + Math.random() * 0.7,
        vy: 0,
        vz: 0,
        scale: 0.8 + Math.random() * 0.6,
        phase: Math.random() * Math.PI * 2,
      });
    }

    this.precipGroup.add(this.precipMesh, this.mistMesh);

    // Extra wheel wet/slush/spark spray ring buffer
    const sprayGeo = new THREE.OctahedronGeometry(0.11, 0);
    this.sprayMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    });
    this.sprayMesh = new THREE.InstancedMesh(sprayGeo, this.sprayMat, MAX_SPRAY);
    this.sprayMesh.frustumCulled = false;

    _col.setRGB(1, 1, 1);
    for (let i = 0; i < MAX_SPRAY; i++) {
      this.sprayPool.push({
        active: false,
        x: 0,
        y: -9999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 0.5,
        scale0: 1,
      });
      _dummy.position.set(0, -9999, 0);
      _dummy.scale.set(0.001, 0.001, 0.001);
      _dummy.updateMatrix();
      this.sprayMesh.setMatrixAt(i, _dummy.matrix);
      this.sprayMesh.setColorAt(i, _col);
    }
    this.sprayMesh.instanceMatrix.needsUpdate = true;
    if (this.sprayMesh.instanceColor) this.sprayMesh.instanceColor.needsUpdate = true;
    this.root.add(this.sprayMesh);

    this.setBiome(initialBiome);
    this.setPreset('ultra');
  }

  private buildRippleNormalTexture(anisotropy: number): THREE.CanvasTexture {
    const S = 256;
    const heights = new Float32Array(S * S);
    for (let y = 0; y < S; y++) {
      const v = (y / S) * Math.PI * 2;
      for (let x = 0; x < S; x++) {
        const u = (x / S) * Math.PI * 2;
        const w1 = Math.sin(u * 3 + Math.cos(v * 2) * 1.1) * 0.45;
        const w2 = Math.cos(v * 4 - Math.sin(u * 3) * 0.9) * 0.35;
        const ring = Math.sin(Math.hypot(x / S - 0.5, y / S - 0.5) * 32) * 0.2;
        heights[y * S + x] = (w1 + w2 + ring) * 0.5;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(S, S);
    const data = img.data;
    const strength = 2.6;
    for (let y = 0; y < S; y++) {
      const ym = (y - 1 + S) % S;
      const yp = (y + 1) % S;
      for (let x = 0; x < S; x++) {
        const xm = (x - 1 + S) % S;
        const xp = (x + 1) % S;
        const dx = (heights[y * S + xp] - heights[y * S + xm]) * strength;
        const dy = (heights[yp * S + x] - heights[ym * S + x]) * strength;
        const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
        const idx = (y * S + x) * 4;
        data[idx] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
        data[idx + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
        data[idx + 2] = Math.round((inv * 0.5 + 0.5) * 255);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    tex.anisotropy = anisotropy;
    tex.colorSpace = THREE.NoColorSpace;
    return tex;
  }

  private buildOvalAlphaTexture(): THREE.CanvasTexture {
    const S = 128;
    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, S, S);
    const grad = ctx.createRadialGradient(S * 0.5, S * 0.5, S * 0.14, S * 0.5, S * 0.5, S * 0.49);
    grad.addColorStop(0.0, '#ffffff');
    grad.addColorStop(0.65, '#dcdcdc');
    grad.addColorStop(0.88, '#555555');
    grad.addColorStop(1.0, '#000000');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.NoColorSpace;
    return tex;
  }

  private buildVolcanicCreviceTexture(): THREE.CanvasTexture {
    const S = 128;
    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = '#ff5a14';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(18, 64);
    ctx.lineTo(44, 52);
    ctx.lineTo(74, 72);
    ctx.lineTo(108, 60);
    ctx.moveTo(44, 52);
    ctx.lineTo(58, 30);
    ctx.stroke();
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private buildMistTexture(): THREE.CanvasTexture {
    const S = 128;
    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(S * 0.5, S * 0.5, 4, S * 0.5, S * 0.5, S * 0.5);
    grad.addColorStop(0, 'rgba(255,255,255,0.72)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.28)');
    grad.addColorStop(1, 'rgba(255,255,255,0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  public setPreset(preset: GraphicsPreset): void {
    this.preset = preset;
    this.activePrecipCount =
      preset === 'high' ? 140 : preset === 'ultra' ? 240 : MAX_PRECIP;
    this.precipMesh.count = Math.round(this.activePrecipCount * this.frontPrecipScale);
  }

  public setWeatherMode(mode: WeatherMode): void {
    this.weatherMode = normalizeWeatherMode(mode);
    this.precipGroup.visible = this.weatherMode !== 'clear';
  }

  public getWeatherMode(): WeatherModeId {
    return this.weatherMode;
  }

  public applyDynamicFront(state: DynamicWeatherState): void {
    this.weatherMode = state.mode;
    this.precipGroup.visible = state.mode !== 'clear';
    this.frontPrecipScale = state.mode === 'clear' ? 0 : state.precipDensity;
    this.frontWindVx = state.windDirection * state.windSpeedMs;
    this.precipMesh.count = Math.round(this.activePrecipCount * this.frontPrecipScale);

    // Blend puddle roughness & opacity dynamically while preserving icy mirror specularity in Aurora
    if (this.biomeId !== 'aurora') {
      this.wetMaterial.roughness = state.puddleRoughness;
      this.wetMaterial.opacity = state.puddleOpacity;
    }
  }

  public setBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;

    if (biomeId === 'alpine') {
      this.wetMaterial.color.setHex(0x1b1510);
      this.wetMaterial.emissive.setHex(0x000000);
      this.wetMaterial.emissiveMap = null;
      this.wetMaterial.emissiveIntensity = 0;
      this.wetMaterial.roughness = 0.08;
      this.wetMaterial.metalness = 0.18;
      this.wetMaterial.envMapIntensity = 1.45;
      this.wetMaterial.normalScale.set(0.35, 0.35);

      this.precipMat.color.setHex(0xffe4ad);
      this.precipMat.opacity = 0.48;
      this.mistMat.color.setHex(0xf6dec4);
      this.mistMat.opacity = 0.08;
    } else if (biomeId === 'volcanic') {
      this.wetMaterial.color.setHex(0x141016);
      this.wetMaterial.emissive.setHex(0xff4d0a);
      this.wetMaterial.emissiveMap = this.volcanicCreviceTex;
      this.wetMaterial.emissiveIntensity = 0.72;
      this.wetMaterial.roughness = 0.08;
      this.wetMaterial.metalness = 0.42;
      this.wetMaterial.envMapIntensity = 2.4;
      this.wetMaterial.normalScale.set(0.28, 0.28);

      this.precipMat.color.setHex(0xff7b29);
      this.precipMat.opacity = 0.85;
      this.mistMat.color.setHex(0x7c2d12);
      this.mistMat.opacity = 0.16;
    } else if (biomeId === 'cyber-canyon') {
      this.wetMaterial.color.setHex(0x161428);
      this.wetMaterial.emissive.setHex(0x69306d);
      this.wetMaterial.emissiveMap = null;
      this.wetMaterial.emissiveIntensity = 0.24;
      this.wetMaterial.roughness = 0.05;
      this.wetMaterial.metalness = 0.45;
      this.wetMaterial.envMapIntensity = 2.8;
      this.wetMaterial.normalScale.set(0.28, 0.28);

      this.precipMat.color.setHex(0xffb878);
      this.precipMat.opacity = 0.68;
      this.mistMat.color.setHex(0xa5668b);
      this.mistMat.opacity = 0.16;
    } else if (biomeId === 'monsoon') {
      this.wetMaterial.color.setHex(0x14221a);
      this.wetMaterial.emissive.setHex(0x0c241b);
      this.wetMaterial.emissiveMap = null;
      this.wetMaterial.emissiveIntensity = 0.08;
      this.wetMaterial.roughness = 0.04;
      this.wetMaterial.metalness = 0.42;
      this.wetMaterial.envMapIntensity = 3.0;
      this.wetMaterial.normalScale.set(0.65, 0.65);

      this.precipMat.color.setHex(0xc8f4ea);
      this.precipMat.opacity = 0.72;
      this.mistMat.color.setHex(0x95d5b2);
      this.mistMat.opacity = 0.24;
    } else {
      // Aurora pass
      this.wetMaterial.color.setHex(0x0d2136);
      this.wetMaterial.emissive.setHex(0x0c4252);
      this.wetMaterial.emissiveMap = null;
      this.wetMaterial.emissiveIntensity = 0.18;
      this.wetMaterial.roughness = 0.04;
      this.wetMaterial.metalness = 0.48;
      this.wetMaterial.envMapIntensity = 2.8;
      this.wetMaterial.normalScale.set(0.22, 0.22);

      this.precipMat.color.setHex(0xeaf6ff);
      this.precipMat.opacity = 0.82;
      this.mistMat.color.setHex(0x8ee8d8);
      this.mistMat.opacity = 0.11;
    }

    this.wetMaterial.needsUpdate = true;
  }

  public reset(): void {
    for (const c of this.patchChunks.values()) {
      this.patchRoot.remove(c.mesh);
      c.mesh.geometry.dispose();
    }
    this.patchChunks.clear();

    for (let i = 0; i < MAX_SPRAY; i++) {
      this.sprayPool[i].active = false;
      _dummy.position.set(0, -9999, 0);
      _dummy.scale.set(0.001, 0.001, 0.001);
      _dummy.updateMatrix();
      this.sprayMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.sprayMesh.instanceMatrix.needsUpdate = true;
  }

  private buildPatchChunk(chunkIndex: number): WetPatchChunk {
    const spans = getWetPatchSpansForChunk(chunkIndex);
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const xSegs = 12;
    const zSegs = 5;
    let vertexOffset = 0;

    for (const s of spans) {
      for (let ix = 0; ix <= xSegs; ix++) {
        const u = ix / xSegs;
        const wx = s.centerX + (u * 2 - 1) * s.halfLen;
        for (let iz = 0; iz <= zSegs; iz++) {
          const v = iz / zSegs;
          const wz = s.centerZ + (v * 2 - 1) * s.halfWidth;
          const wy = roadSurfaceY(wx, wz) + 0.022;
          positions.push(wx, wy, wz);
          uvs.push(u, v);
        }
      }

      const stride = zSegs + 1;
      for (let ix = 0; ix < xSegs; ix++) {
        for (let iz = 0; iz < zSegs; iz++) {
          const a = vertexOffset + ix * stride + iz;
          const b = a + 1;
          const c = vertexOffset + (ix + 1) * stride + iz;
          const d = c + 1;
          indices.push(a, b, c, c, b, d);
        }
      }
      vertexOffset += (xSegs + 1) * (zSegs + 1);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    if (indices.length > 0) {
      geo.setIndex(indices);
      geo.computeVertexNormals();
    }

    const mesh = new THREE.Mesh(geo, this.wetMaterial);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    mesh.visible = spans.length > 0;
    return { index: chunkIndex, mesh, spans };
  }

  private spawnWetSpray(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    intensity: number
  ): void {
    const slot = this.sprayPool[this.sprayCursor];
    const idx = this.sprayCursor;
    this.sprayCursor = (this.sprayCursor + 1) % MAX_SPRAY;

    slot.active = true;
    slot.x = x + (Math.random() - 0.5) * 0.18;
    slot.y = y + 0.06;
    slot.z = z + (Math.random() - 0.5) * 0.22;
    slot.vx = vx + (Math.random() - 0.5) * 2.4;
    slot.vy = vy + 1.8 + Math.random() * 3.4 * intensity;
    slot.vz = (Math.random() - 0.5) * 2.2;
    slot.age = 0;
    slot.life = 0.28 + Math.random() * 0.25;
    slot.scale0 = 0.55 + intensity * 0.75;

    if (this.biomeId === 'alpine') {
      _col.setRGB(0.75, 0.88, 1.0);
    } else if (this.biomeId === 'volcanic') {
      _col.setRGB(1.0, 0.52, 0.14);
    } else if (this.biomeId === 'cyber-canyon') {
      _col.setRGB(0.92, 0.62, 0.82);
    } else if (this.biomeId === 'monsoon') {
      _col.setRGB(0.68, 0.92, 0.86);
    } else {
      _col.setRGB(0.84, 0.96, 1.0);
    }
    this.sprayMesh.setColorAt(idx, _col);
    if (this.sprayMesh.instanceColor) this.sprayMesh.instanceColor.needsUpdate = true;
  }

  public update(
    physics: VehiclePhysics,
    dt: number,
    timeSec: number,
    cameraX: number,
    cameraY: number,
    frozen: boolean
  ): void {
    // 1. Sync wet surface patch chunks with vehicle X
    const curChunk = Math.floor(physics.x / CHUNK_WIDTH);
    const minChunk = curChunk - 1;
    const maxChunk = curChunk + 3;

    for (const [idx, chunk] of this.patchChunks.entries()) {
      if (idx < minChunk || idx > maxChunk) {
        this.patchRoot.remove(chunk.mesh);
        chunk.mesh.geometry.dispose();
        this.patchChunks.delete(idx);
      }
    }
    for (let idx = minChunk; idx <= maxChunk; idx++) {
      if (!this.patchChunks.has(idx)) {
        const chunk = this.buildPatchChunk(idx);
        this.patchChunks.set(idx, chunk);
        this.patchRoot.add(chunk.mesh);
      }
    }

    if (frozen) return;

    // 2. Subtle animated ripple normal UV drift
    if (this.biomeId === 'alpine') {
      this.rippleNormalTex.offset.x = (timeSec * 0.12) % 1;
      this.rippleNormalTex.offset.y = (timeSec * 0.08) % 1;
    } else if (this.biomeId === 'monsoon') {
      // Lively raindrop surface ripples
      this.rippleNormalTex.offset.x = (timeSec * 0.24) % 1;
      this.rippleNormalTex.offset.y = (timeSec * 0.19) % 1;
    } else if (this.biomeId === 'volcanic') {
      this.rippleNormalTex.offset.x = (timeSec * 0.035) % 1;
      this.rippleNormalTex.offset.y = (timeSec * 0.05) % 1;
    } else if (this.biomeId === 'cyber-canyon') {
      this.rippleNormalTex.offset.x = (timeSec * 0.07) % 1;
      this.rippleNormalTex.offset.y = (timeSec * 0.04) % 1;
    } else {
      this.rippleNormalTex.offset.x = (timeSec * 0.01) % 1;
      this.rippleNormalTex.offset.y = 0;
    }

    // 3. Emit water/slush/spark spray when rolling rapidly across a wet/ice patch
    const speed = Math.hypot(physics.vx, physics.vy);
    if (speed > 4.5) {
      const trackHalf = physics.spec.chassisWidth * 0.48;
      for (const w of physics.wheels) {
        if (!w.grounded) continue;
        const cIdx = Math.floor(w.worldX / CHUNK_WIDTH);
        const chunk = this.patchChunks.get(cIdx);
        if (!chunk) continue;
        const wetness = isPointOnWetPatch(w.worldX, 0, chunk.spans);
        if (wetness > 0.08 && Math.random() < 0.55) {
          const zSide = Math.random() < 0.5 ? trackHalf : -trackHalf;
          this.spawnWetSpray(
            w.worldX - 0.15,
            w.groundY,
            zSide,
            -physics.vx * 0.35,
            0.5,
            Math.min(1.2, (speed / 20) * (0.6 + wetness))
          );
        }
      }
    }

    // Update spray pool
    let sprayDirty = false;
    for (let i = 0; i < MAX_SPRAY; i++) {
      const s = this.sprayPool[i];
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.life) {
        s.active = false;
        _dummy.position.set(0, -9999, 0);
        _dummy.scale.set(0.001, 0.001, 0.001);
        _dummy.updateMatrix();
        this.sprayMesh.setMatrixAt(i, _dummy.matrix);
        sprayDirty = true;
        continue;
      }
      const t = s.age / s.life;
      s.vy -= 14.0 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      const sc = s.scale0 * (1 - t * 0.8);
      _dummy.position.set(s.x, s.y, s.z);
      _dummy.rotation.set(s.age * 7, s.age * 5, 0);
      _dummy.scale.setScalar(Math.max(0.01, sc));
      _dummy.updateMatrix();
      this.sprayMesh.setMatrixAt(i, _dummy.matrix);
      sprayDirty = true;
    }
    if (sprayDirty) {
      this.sprayMesh.instanceMatrix.needsUpdate = true;
    }

    // 4. Update dynamic atmospheric weather volume centered around camera
    if (this.weatherMode === 'clear') return;

    const countNow = this.precipMesh.count;
    const windVx = this.frontWindVx;
    for (let i = 0; i < countNow; i++) {
      const s = this.precipPool[i];
      s.phase += dt;

      if (this.biomeId === 'alpine') {
        // Mountain pollen or storm-front squall rain
        if (this.frontPrecipScale > 0.65) {
          s.x += (windVx * 1.15 - 6.5) * dt;
          s.y -= 26.0 * dt;
          _dummy.rotation.set(0, 0, Math.atan2(windVx - 6.5, 26));
          _dummy.scale.set(0.026, 0.92 * s.scale, 0.026);
        } else {
          s.x += (windVx * 0.45 - 1.1 - Math.sin(s.phase * 1.2 + i) * 0.45) * dt;
          s.y += Math.sin(s.phase * 1.6 + i) * 0.45 * dt;
          _dummy.rotation.set(s.phase, s.phase * 0.6, 0);
          _dummy.scale.setScalar(0.055 * s.scale);
        }
      } else if (this.biomeId === 'monsoon') {
        // Heavier wind-driven angled monsoon rain streaks catching headlights
        s.x += (windVx * 1.15 - 6.2) * dt;
        s.y -= 31.0 * dt;
        _dummy.rotation.set(0, 0, Math.atan2(windVx - 6.2, 31));
        _dummy.scale.set(0.028, 1.08 * s.scale, 0.028);
      } else if (this.biomeId === 'cyber-canyon') {
        // Sunlit drifting red-amber canyon dust motes pushed by gusts
        s.x += (windVx * 0.85 - 2.4 + Math.sin(s.phase * 1.4 + i) * 0.9) * dt;
        s.y += Math.sin(s.phase * 1.8 + i) * 0.75 * dt;
        _dummy.rotation.set(s.phase * 1.2, s.phase * 0.9, 0);
        _dummy.scale.setScalar(0.075 * s.scale);
      } else if (this.biomeId === 'volcanic') {
        // Rising glowing cinders / ash motes blown sideways in gusts
        s.x += (windVx * 0.75 + Math.sin(s.phase * 2.2 + i) * 1.6) * dt;
        s.y += (2.4 + s.scale * 1.4) * dt;
        _dummy.rotation.set(s.phase * 2, s.phase * 1.4, 0);
        _dummy.scale.setScalar(0.08 * s.scale);
      } else {
        // Layered drifting 3D snowflakes slanted by wind gusts
        s.x += (windVx * 0.9 - 2.8 + Math.sin(s.phase + i) * 0.9) * dt;
        s.y -= (3.8 + s.scale * 1.1) * dt;
        _dummy.rotation.set(s.phase, s.phase * 0.7, 0);
        _dummy.scale.setScalar(0.085 * s.scale);
      }

      if (s.x < cameraX - 26) s.x += 52;
      if (s.x > cameraX + 26) s.x -= 52;
      if (s.y < cameraY - 12) s.y += 26;
      if (s.y > cameraY + 14) s.y -= 26;

      _dummy.position.set(s.x, s.y, s.z);
      _dummy.updateMatrix();
      this.precipMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.precipMesh.instanceMatrix.needsUpdate = true;

    // Valley mist / atmospheric haze drift
    const mistLimit = this.preset === 'high' ? 6 : MAX_MIST;
    this.mistMesh.count = mistLimit;
    for (let i = 0; i < mistLimit; i++) {
      const m = this.mistPool[i];
      m.phase += dt * 0.6;
      m.x += m.vx * dt;
      if (m.x < cameraX - 32) m.x += 64;
      if (m.x > cameraX + 32) m.x -= 64;
      const anchorY = roadSurfaceY(m.x, 0) + 1.1 + Math.sin(m.phase + i) * 0.5;
      _dummy.position.set(m.x, anchorY, m.z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(m.scale, m.scale * 0.85, 1);
      _dummy.updateMatrix();
      this.mistMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.mistMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.reset();
    this.wetMaterial.dispose();
    this.rippleNormalTex.dispose();
    this.patchAlphaTex.dispose();
    this.volcanicCreviceTex.dispose();
    this.precipMesh.geometry.dispose();
    this.precipMat.dispose();
    this.mistMesh.geometry.dispose();
    this.mistMat.map?.dispose();
    this.mistMat.dispose();
    this.sprayMesh.geometry.dispose();
    this.sprayMat.dispose();
  }
}
