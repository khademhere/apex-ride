import * as THREE from 'three';
import { BiomeId, GraphicsPreset } from './types';

export interface BiomeTextures {
  surfaceAlbedo: THREE.CanvasTexture;
  surfaceNormal: THREE.CanvasTexture;
  surfaceRoughness: THREE.CanvasTexture;
  surfaceAO: THREE.CanvasTexture;
  cliffAlbedo: THREE.CanvasTexture;
  cliffNormal: THREE.CanvasTexture;
  cliffAO: THREE.CanvasTexture;
  cliffEmissive: THREE.CanvasTexture | null;
}

export interface SharedVehicleTextures {
  tireAlbedo: THREE.CanvasTexture;
  tireNormal: THREE.CanvasTexture;
  carbonAlbedo: THREE.CanvasTexture;
  carbonNormal: THREE.CanvasTexture;
  carbonRoughness: THREE.CanvasTexture;
  brushedMetalRoughness: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
}

function hash2D(x: number, y: number, seed: number): number {
  const n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  const t = (n ^ (n >>> 13)) * 1274126177;
  return ((t ^ (t >>> 16)) >>> 0) / 4294967295;
}

function tileNoise(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const ux = xf * xf * (3 - 2 * xf);
  const uy = yf * yf * (3 - 2 * yf);

  const x0 = ((xi % period) + period) % period;
  const y0 = ((yi % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;

  const a = hash2D(x0, y0, seed);
  const b = hash2D(x1, y0, seed);
  const c = hash2D(x0, y1, seed);
  const d = hash2D(x1, y1, seed);

  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbmTiled(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = baseFreq;
  for (let i = 0; i < octaves; i++) {
    sum += amp * tileNoise(u * freq, v * freq, freq, seed + i * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function heightBufferToNormalTexture(
  heights: Float32Array,
  size: number,
  strength: number,
  anisotropy: number,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    const rowM = ym * size;
    const row0 = y * size;
    const rowP = yp * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      // 3x3 Sobel filter for crisp micro-relief normal vectors
      const tl = heights[rowM + xm];
      const tc = heights[rowM + x];
      const tr = heights[rowM + xp];
      const ml = heights[row0 + xm];
      const mr = heights[row0 + xp];
      const bl = heights[rowP + xm];
      const bc = heights[rowP + x];
      const br = heights[rowP + xp];

      const gx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * (strength * 0.25);
      const gy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * (strength * 0.25);
      const invLen = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const nx = -gx * invLen;
      const ny = -gy * invLen;
      const nz = invLen;
      const idx = (row0 + x) * 4;
      data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

function heightBufferToAoTexture(
  heights: Float32Array,
  size: number,
  anisotropy: number,
  strength = 1.6
): THREE.CanvasTexture {
  const ao = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    const rowM = ym * size;
    const row0 = y * size;
    const rowP = yp * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const h = heights[row0 + x];
      const avgNeighbors =
        (heights[rowM + x] + heights[rowP + x] + heights[row0 + xm] + heights[row0 + xp]) * 0.25;
      const cavity = Math.max(0, avgNeighbors - h);
      const val = Math.max(0.28, Math.min(1.0, 0.94 - cavity * strength + h * 0.08));
      ao[row0 + x] = val;
    }
  }
  return createGrayTexture(ao, size, anisotropy);
}

function createGrayTexture(
  values: Float32Array,
  size: number,
  anisotropy: number,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;
  for (let i = 0; i < values.length; i++) {
    const g = Math.max(0, Math.min(255, Math.round(values[i] * 255)));
    const idx = i * 4;
    data[idx] = g;
    data[idx + 1] = g;
    data[idx + 2] = g;
    data[idx + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

export class ProceduralTextureLibrary {
  private readonly isSoftwareGl: boolean;
  private texSize: number;
  private biomeTexSize: number;
  private readonly anisotropy: number;
  private readonly biomeCache = new Map<string, BiomeTextures>();
  public readonly vehicle: SharedVehicleTextures;

  constructor(
    renderer: THREE.WebGLRenderer,
    isSoftwareGl: boolean,
    initialPreset: GraphicsPreset = 'ultra'
  ) {
    this.isSoftwareGl = isSoftwareGl;
    this.texSize = isSoftwareGl ? 512 : 1024;
    this.biomeTexSize = isSoftwareGl ? 512 : initialPreset === 'high' ? 1024 : 2048;
    this.anisotropy = isSoftwareGl ? 1 : renderer.capabilities.getMaxAnisotropy();
    this.vehicle = this.buildVehicleTextures();
  }

  public setPreset(preset: GraphicsPreset): boolean {
    const nextSize = this.isSoftwareGl ? 512 : preset === 'high' ? 1024 : 2048;
    if (nextSize === this.biomeTexSize) return false;
    this.biomeTexSize = nextSize;
    return true;
  }

  public get sharedTextureSet(): ReadonlySet<THREE.Texture> {
    const set = new Set<THREE.Texture>([
      this.vehicle.tireAlbedo,
      this.vehicle.tireNormal,
      this.vehicle.carbonAlbedo,
      this.vehicle.carbonNormal,
      this.vehicle.carbonRoughness,
      this.vehicle.brushedMetalRoughness,
      this.vehicle.contactShadow,
    ]);
    for (const bt of this.biomeCache.values()) {
      set.add(bt.surfaceAlbedo);
      set.add(bt.surfaceNormal);
      set.add(bt.surfaceRoughness);
      set.add(bt.surfaceAO);
      set.add(bt.cliffAlbedo);
      set.add(bt.cliffNormal);
      set.add(bt.cliffAO);
      if (bt.cliffEmissive) set.add(bt.cliffEmissive);
    }
    return set;
  }

  public getBiomeTextures(biomeId: BiomeId): BiomeTextures {
    const key = `${biomeId}:${this.biomeTexSize}`;
    const cached = this.biomeCache.get(key);
    if (cached) return cached;
    const built = this.buildBiomeTextures(biomeId, this.biomeTexSize);
    this.biomeCache.set(key, built);
    return built;
  }

  private buildBiomeTextures(biomeId: BiomeId, S: number): BiomeTextures {
    const surfHeights = new Float32Array(S * S);
    const surfRough = new Float32Array(S * S);
    const surfCanvas = document.createElement('canvas');
    surfCanvas.width = S;
    surfCanvas.height = S;
    const sCtx = surfCanvas.getContext('2d')!;
    const sImg = sCtx.createImageData(S, S);
    const sData = sImg.data;

    const cliffHeights = new Float32Array(S * S);
    const cliffCanvas = document.createElement('canvas');
    cliffCanvas.width = S;
    cliffCanvas.height = S;
    const cCtx = cliffCanvas.getContext('2d')!;
    const cImg = cCtx.createImageData(S, S);
    const cData = cImg.data;

    let emissiveCanvas: HTMLCanvasElement | null = null;
    let eCtx: CanvasRenderingContext2D | null = null;
    let eImg: ImageData | null = null;
    if (biomeId === 'volcanic' || biomeId === 'cyber-canyon') {
      emissiveCanvas = document.createElement('canvas');
      emissiveCanvas.width = S;
      emissiveCanvas.height = S;
      eCtx = emissiveCanvas.getContext('2d')!;
      eImg = eCtx.createImageData(S, S);
    }

    const seed =
      biomeId === 'alpine'
        ? 11
        : biomeId === 'volcanic'
          ? 37
          : biomeId === 'cyber-canyon'
            ? 109
            : biomeId === 'monsoon'
              ? 151
              : 73;

    // Precompute smooth low-frequency macro & vein fields on a 256x256 grid so 2048px generation is <120ms
    const MS = 256;
    const macroField = new Float32Array(MS * MS);
    const veinField = new Float32Array(MS * MS);
    const rockGrainField = new Float32Array(MS * MS);
    const crackField = new Float32Array(MS * MS);
    for (let my = 0; my < MS; my++) {
      const mv = my / MS;
      for (let mx = 0; mx < MS; mx++) {
        const mu = mx / MS;
        const mi = my * MS + mx;
        macroField[mi] = fbmTiled(mu, mv, 6, 4, seed);
        veinField[mi] = fbmTiled(mu * 1.4, mv * 0.9, 6, 3, seed + 41);
        rockGrainField[mi] = fbmTiled(mu, mv, 10, 4, seed + 61);
        crackField[mi] = fbmTiled(mu, mv, 8, 3, seed + 31);
      }
    }

    const sampleField = (field: Float32Array, u: number, v: number): number => {
      const fx = u * MS;
      const fy = v * MS;
      const x0 = Math.floor(fx) % MS;
      const y0 = Math.floor(fy) % MS;
      const x1 = (x0 + 1) % MS;
      const y1 = (y0 + 1) % MS;
      const tx = fx - Math.floor(fx);
      const ty = fy - Math.floor(fy);
      const a = field[y0 * MS + x0];
      const b = field[y0 * MS + x1];
      const c = field[y1 * MS + x0];
      const d = field[y1 * MS + x1];
      return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    };

    for (let y = 0; y < S; y++) {
      const v = y / S;
      // Subtle tire-rut profile across road width (v in 0..1)
      const rut =
        Math.exp(-Math.pow((v - 0.34) * 9, 2)) +
        Math.exp(-Math.pow((v - 0.66) * 9, 2));

      for (let x = 0; x < S; x++) {
        const u = x / S;
        const idx = y * S + x;
        const pIdx = idx * 4;

        const macro = sampleField(macroField, u, v);
        const grit = tileNoise(u * 48, v * 48, 48, seed + 5);
        const pebble = Math.pow(tileNoise(u * 20, v * 20, 20, seed + 19), 2.2);

        if (biomeId === 'alpine') {
          const h = macro * 0.55 + pebble * 0.3 + grit * 0.15 - rut * 0.18;
          surfHeights[idx] = h;
          const wetMud = rut * 0.35 + (1 - macro) * 0.15;
          surfRough[idx] = Math.max(0.28, Math.min(0.95, 0.86 - wetMud * 0.55 + grit * 0.08));

          const baseR = 114 + macro * 42 - rut * 22 + pebble * 28;
          const baseG = 90 + macro * 34 - rut * 18 + pebble * 22;
          const baseB = 67 + macro * 24 - rut * 14 + pebble * 18;
          sData[pIdx] = Math.min(255, baseR);
          sData[pIdx + 1] = Math.min(255, baseG);
          sData[pIdx + 2] = Math.min(255, baseB);
          sData[pIdx + 3] = 255;
        } else if (biomeId === 'volcanic') {
          const crack = Math.abs(sampleField(crackField, u, v) - 0.5);
          const fissure = crack < 0.032 ? (0.032 - crack) / 0.032 : 0;
          const h = macro * 0.5 + pebble * 0.35 + grit * 0.15 - fissure * 0.45 - rut * 0.12;
          surfHeights[idx] = h;
          surfRough[idx] = Math.max(0.45, Math.min(0.96, 0.82 - fissure * 0.3 + grit * 0.12));

          sData[pIdx] = Math.min(255, 38 + macro * 24 + fissure * 165);
          sData[pIdx + 1] = Math.min(255, 34 + macro * 20 + fissure * 55);
          sData[pIdx + 2] = Math.min(255, 36 + macro * 20 + fissure * 10);
          sData[pIdx + 3] = 255;
        } else if (biomeId === 'cyber-canyon') {
          // Dark obsidian-basalt road surface with subtle terracotta edge grit & purple specular flecks
          const fleck = tileNoise(u * 42, v * 42, 42, seed + 29) > 0.86 ? 1 : 0;
          const h = macro * 0.42 + pebble * 0.25 + grit * 0.14 - rut * 0.15;
          surfHeights[idx] = h;
          surfRough[idx] = Math.max(0.24, Math.min(0.76, 0.56 - rut * 0.22 - fleck * 0.18 + grit * 0.08));

          const edgeTerracotta = Math.max(0, Math.abs(v - 0.5) * 2 - 0.62) * 2.6;
          sData[pIdx] = Math.min(255, 24 + macro * 18 + fleck * 44 + edgeTerracotta * 110);
          sData[pIdx + 1] = Math.min(255, 22 + macro * 16 + fleck * 18 + edgeTerracotta * 42);
          sData[pIdx + 2] = Math.min(255, 40 + macro * 22 + fleck * 58 + edgeTerracotta * 24);
          sData[pIdx + 3] = 255;
        } else if (biomeId === 'monsoon') {
          // Rain-slicked dark peat & moss-lined highland cobblestone trail
          const cobble = Math.sin(u * Math.PI * 16) * Math.sin(v * Math.PI * 12) * 0.12;
          const wetStreak = sampleField(macroField, (u * 1.2) % 1, (v * 0.6) % 1);
          const h = macro * 0.48 + pebble * 0.28 + cobble - rut * 0.22;
          surfHeights[idx] = h;
          surfRough[idx] = Math.max(0.12, Math.min(0.68, 0.48 - rut * 0.3 - (1 - wetStreak) * 0.16));

          const mossEdge = Math.max(0, Math.abs(v - 0.5) * 2 - 0.68) * 2.4;
          sData[pIdx] = Math.min(255, 42 + macro * 28 - rut * 12 + mossEdge * 12);
          sData[pIdx + 1] = Math.min(255, 52 + macro * 34 - rut * 14 + mossEdge * 48);
          sData[pIdx + 2] = Math.min(255, 44 + macro * 26 - rut * 10 + mossEdge * 22);
          sData[pIdx + 3] = 255;
        } else {
          // Glacial Aurora ice & compacted snow
          const icePatch = Math.max(0, Math.min(1, (macro - 0.42) * 3.2));
          const h = macro * 0.45 + grit * 0.12 + pebble * 0.12 - rut * 0.16;
          surfHeights[idx] = h;
          surfRough[idx] = Math.max(0.12, Math.min(0.88, 0.72 - icePatch * 0.56 - rut * 0.2));

          const r = 186 + macro * 45 - icePatch * 30;
          const g = 212 + macro * 32 - icePatch * 10;
          const b = 236 + macro * 18;
          sData[pIdx] = Math.min(255, r);
          sData[pIdx + 1] = Math.min(255, g);
          sData[pIdx + 2] = Math.min(255, b);
          sData[pIdx + 3] = 255;
        }

        // Stratified cliff cross-section
        const strataWave = Math.sin(v * Math.PI * 14 + macro * 4.5) * 0.5 + 0.5;
        const vein = Math.abs(sampleField(veinField, u, v) - 0.5);
        const rockGrain = sampleField(rockGrainField, u, v);
        cliffHeights[idx] = rockGrain * 0.65 + strataWave * 0.25 + grit * 0.1;

        if (biomeId === 'alpine') {
          cData[pIdx] = Math.min(255, 58 + strataWave * 40 + rockGrain * 34);
          cData[pIdx + 1] = Math.min(255, 48 + strataWave * 30 + rockGrain * 26);
          cData[pIdx + 2] = Math.min(255, 42 + strataWave * 22 + rockGrain * 22);
          cData[pIdx + 3] = 255;
        } else if (biomeId === 'volcanic') {
          const lavaVein = vein < 0.028 ? Math.pow((0.028 - vein) / 0.028, 1.35) : 0;
          cData[pIdx] = Math.min(255, 28 + rockGrain * 22 + lavaVein * 220);
          cData[pIdx + 1] = Math.min(255, 23 + rockGrain * 18 + lavaVein * 82);
          cData[pIdx + 2] = Math.min(255, 26 + rockGrain * 18 + lavaVein * 14);
          cData[pIdx + 3] = 255;
          if (eImg) {
            eImg.data[pIdx] = Math.min(255, Math.round(lavaVein * 255));
            eImg.data[pIdx + 1] = Math.min(255, Math.round(lavaVein * 95));
            eImg.data[pIdx + 2] = Math.min(255, Math.round(lavaVein * 12));
            eImg.data[pIdx + 3] = 255;
          }
        } else if (biomeId === 'cyber-canyon') {
          // Martian terracotta / iron-oxide strata bands + faint cyber mineral veins
          const band = Math.sin(v * Math.PI * 18 + macro * 2.5) * 0.5 + 0.5;
          const cyberVein = vein < 0.018 ? Math.pow((0.018 - vein) / 0.018, 1.4) : 0;
          cData[pIdx] = Math.min(255, 92 + strataWave * 68 + band * 34 + cyberVein * 110);
          cData[pIdx + 1] = Math.min(255, 38 + strataWave * 26 + band * 18 + cyberVein * 45);
          cData[pIdx + 2] = Math.min(255, 26 + strataWave * 16 + cyberVein * 145);
          cData[pIdx + 3] = 255;
          if (eImg) {
            eImg.data[pIdx] = Math.min(255, Math.round(cyberVein * 180));
            eImg.data[pIdx + 1] = Math.min(255, Math.round(cyberVein * 80));
            eImg.data[pIdx + 2] = Math.min(255, Math.round(cyberVein * 165));
            eImg.data[pIdx + 3] = 255;
          }
        } else if (biomeId === 'monsoon') {
          // Wet slate & moss strata with vertical water drainage streaks
          const waterStreak = fbmTiled(u * 4.0, v * 0.35, 8, 3, seed + 83);
          const mossBand = Math.max(0, 1 - v * 2.8) * 0.6 + strataWave * 0.25;
          cliffHeights[idx] -= waterStreak * 0.14;
          cData[pIdx] = Math.min(255, 24 + rockGrain * 26 + mossBand * 16 - waterStreak * 8);
          cData[pIdx + 1] = Math.min(255, 52 + rockGrain * 34 + mossBand * 48 - waterStreak * 10);
          cData[pIdx + 2] = Math.min(255, 42 + rockGrain * 28 + mossBand * 22 - waterStreak * 8);
          cData[pIdx + 3] = 255;
        } else {
          cData[pIdx] = Math.min(255, 42 + strataWave * 38 + rockGrain * 35);
          cData[pIdx + 1] = Math.min(255, 68 + strataWave * 48 + rockGrain * 38);
          cData[pIdx + 2] = Math.min(255, 96 + strataWave * 54 + rockGrain * 42);
          cData[pIdx + 3] = 255;
        }
      }
    }

    sCtx.putImageData(sImg, 0, 0);
    const surfaceAlbedo = new THREE.CanvasTexture(surfCanvas);
    surfaceAlbedo.wrapS = THREE.RepeatWrapping;
    surfaceAlbedo.wrapT = THREE.RepeatWrapping;
    surfaceAlbedo.anisotropy = this.anisotropy;
    surfaceAlbedo.colorSpace = THREE.SRGBColorSpace;

    cCtx.putImageData(cImg, 0, 0);
    const cliffAlbedo = new THREE.CanvasTexture(cliffCanvas);
    cliffAlbedo.wrapS = THREE.RepeatWrapping;
    cliffAlbedo.wrapT = THREE.RepeatWrapping;
    cliffAlbedo.anisotropy = this.anisotropy;
    cliffAlbedo.colorSpace = THREE.SRGBColorSpace;

    let cliffEmissive: THREE.CanvasTexture | null = null;
    if (emissiveCanvas && eCtx && eImg) {
      eCtx.putImageData(eImg, 0, 0);
      cliffEmissive = new THREE.CanvasTexture(emissiveCanvas);
      cliffEmissive.wrapS = THREE.RepeatWrapping;
      cliffEmissive.wrapT = THREE.RepeatWrapping;
      cliffEmissive.anisotropy = this.anisotropy;
      cliffEmissive.colorSpace = THREE.SRGBColorSpace;
    }

    return {
      surfaceAlbedo,
      surfaceNormal: heightBufferToNormalTexture(surfHeights, S, 4.8, this.anisotropy),
      surfaceRoughness: createGrayTexture(surfRough, S, this.anisotropy),
      surfaceAO: heightBufferToAoTexture(surfHeights, S, this.anisotropy, 1.55),
      cliffAlbedo,
      cliffNormal: heightBufferToNormalTexture(cliffHeights, S, 5.8, this.anisotropy),
      cliffAO: heightBufferToAoTexture(cliffHeights, S, this.anisotropy, 1.85),
      cliffEmissive,
    };
  }

  private buildVehicleTextures(): SharedVehicleTextures {
    const S = this.texSize;

    // 1. Directional off-road knobby tire tread
    const tireHeights = new Float32Array(S * S);
    const tireCanvas = document.createElement('canvas');
    tireCanvas.width = S;
    tireCanvas.height = S;
    const tCtx = tireCanvas.getContext('2d')!;
    const tImg = tCtx.createImageData(S, S);
    const tData = tImg.data;

    // 2. Woven carbon fiber twill
    const carbonHeights = new Float32Array(S * S);
    const carbonRough = new Float32Array(S * S);
    const carbonCanvas = document.createElement('canvas');
    carbonCanvas.width = S;
    carbonCanvas.height = S;
    const cbCtx = carbonCanvas.getContext('2d')!;
    const cbImg = cbCtx.createImageData(S, S);
    const cbData = cbImg.data;

    // 3. Brushed aluminum roughness
    const brushedRough = new Float32Array(S * S);

    for (let y = 0; y < S; y++) {
      const v = y / S;
      const streak = tileNoise(0.5, v * 140, 140, 91);
      for (let x = 0; x < S; x++) {
        const u = x / S;
        const idx = y * S + x;
        const pIdx = idx * 4;

        // Tire tread chevrons
        const chevron = Math.sin((u * 18 + Math.abs(v - 0.5) * 4.5) * Math.PI * 2);
        const lug = chevron > 0.08 ? 1.0 : 0.2;
        const centerGroove = Math.abs(v - 0.5) < 0.055 ? 0.18 : 1.0;
        const sideLugs = Math.abs(v - 0.5) > 0.36 ? (Math.sin(u * 24 * Math.PI * 2) > 0 ? 1.0 : 0.25) : 1.0;
        const treadH = Math.min(lug, centerGroove, sideLugs);
        const rubberGrain = tileNoise(u * 64, v * 64, 64, 15) * 0.08;
        tireHeights[idx] = treadH + rubberGrain;

        const shade = Math.round(28 + treadH * 14 + rubberGrain * 40);
        tData[pIdx] = shade;
        tData[pIdx + 1] = shade;
        tData[pIdx + 2] = shade + 2;
        tData[pIdx + 3] = 255;

        // Carbon twill 2x2 weave
        const cellX = Math.floor(u * 48);
        const cellY = Math.floor(v * 48);
        const weave = ((cellX + cellY) % 4) < 2;
        const fiber = weave ? Math.sin((u * 48 - cellX) * Math.PI) : Math.sin((v * 48 - cellY) * Math.PI);
        carbonHeights[idx] = 0.4 + fiber * 0.5;
        carbonRough[idx] = weave ? 0.24 : 0.42;
        const cVal = Math.round(22 + fiber * 28 + (weave ? 8 : 0));
        cbData[pIdx] = cVal;
        cbData[pIdx + 1] = cVal + 2;
        cbData[pIdx + 2] = cVal + 6;
        cbData[pIdx + 3] = 255;

        // Brushed metal
        brushedRough[idx] = 0.16 + streak * 0.18 + tileNoise(u * 16, v * 96, 96, 51) * 0.06;
      }
    }

    tCtx.putImageData(tImg, 0, 0);
    const tireAlbedo = new THREE.CanvasTexture(tireCanvas);
    tireAlbedo.wrapS = THREE.RepeatWrapping;
    tireAlbedo.wrapT = THREE.RepeatWrapping;
    tireAlbedo.anisotropy = this.anisotropy;
    tireAlbedo.colorSpace = THREE.SRGBColorSpace;

    cbCtx.putImageData(cbImg, 0, 0);
    const carbonAlbedo = new THREE.CanvasTexture(carbonCanvas);
    carbonAlbedo.wrapS = THREE.RepeatWrapping;
    carbonAlbedo.wrapT = THREE.RepeatWrapping;
    carbonAlbedo.anisotropy = this.anisotropy;
    carbonAlbedo.colorSpace = THREE.SRGBColorSpace;

    // Soft radial contact shadow disc
    const shCanvas = document.createElement('canvas');
    shCanvas.width = 256;
    shCanvas.height = 256;
    const shCtx = shCanvas.getContext('2d')!;
    const grad = shCtx.createRadialGradient(128, 128, 18, 128, 128, 124);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.85)');
    grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.42)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
    shCtx.fillStyle = grad;
    shCtx.fillRect(0, 0, 256, 256);
    const contactShadow = new THREE.CanvasTexture(shCanvas);
    contactShadow.colorSpace = THREE.SRGBColorSpace;

    return {
      tireAlbedo,
      tireNormal: heightBufferToNormalTexture(tireHeights, S, 6.0, this.anisotropy),
      carbonAlbedo,
      carbonNormal: heightBufferToNormalTexture(carbonHeights, S, 2.2, this.anisotropy),
      carbonRoughness: createGrayTexture(carbonRough, S, this.anisotropy),
      brushedMetalRoughness: createGrayTexture(brushedRough, S, this.anisotropy),
      contactShadow,
    };
  }

  public dispose(): void {
    for (const bt of this.biomeCache.values()) {
      bt.surfaceAlbedo.dispose();
      bt.surfaceNormal.dispose();
      bt.surfaceRoughness.dispose();
      bt.surfaceAO.dispose();
      bt.cliffAlbedo.dispose();
      bt.cliffNormal.dispose();
      bt.cliffAO.dispose();
      bt.cliffEmissive?.dispose();
    }
    this.biomeCache.clear();
    this.vehicle.tireAlbedo.dispose();
    this.vehicle.tireNormal.dispose();
    this.vehicle.carbonAlbedo.dispose();
    this.vehicle.carbonNormal.dispose();
    this.vehicle.carbonRoughness.dispose();
    this.vehicle.brushedMetalRoughness.dispose();
    this.vehicle.contactShadow.dispose();
  }
}
