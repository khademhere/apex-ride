import * as THREE from 'three';
import { BiomeId, GraphicsPreset } from './types';
import {
  CHUNK_WIDTH,
  ROAD_HALF_WIDTH,
  createMulberry32,
  getActiveCustomTrack,
  getActiveCustomTrackVersion,
  getActiveTerrainSeedUint,
  mixSeed,
  terrainHeightAt,
} from './terrain';

interface SceneryBucket {
  kind: 'primary' | 'rock' | 'post' | 'accent';
  mesh: THREE.InstancedMesh;
  mat: THREE.MeshStandardMaterial;
  maxCount: number;
}

const WIND_SHADER_CACHE_PREFIX = 'apex-scenery-wind-v1';

function attachWindAndProximityFade(
  mat: THREE.MeshStandardMaterial,
  uTimeRef: { value: number },
  uWindMultRef: { value: number },
  uWindBiasRef: { value: number },
  swayAmp: number,
  fadeForeground: boolean
): void {
  mat.customProgramCacheKey = () =>
    `${WIND_SHADER_CACHE_PREFIX}-v2-${swayAmp.toFixed(2)}-${fadeForeground ? 'fg' : 'bg'}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSceneryTime = uTimeRef;
    shader.uniforms.uSwayAmp = { value: swayAmp };
    shader.uniforms.uWindMult = uWindMultRef;
    shader.uniforms.uWindBias = uWindBiasRef;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uSceneryTime;
        uniform float uSwayAmp;
        uniform float uWindMult;
        uniform float uWindBias;
        varying float vInstWorldZ;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 instWorldPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          instWorldPos = instanceMatrix * instWorldPos;
        #endif
        vInstWorldZ = instWorldPos.z;
        if (uSwayAmp > 0.001) {
          float bendH = clamp(position.y, 0.0, 4.0);
          float phase = instWorldPos.x * 0.42 + instWorldPos.z * 0.55;
          transformed.x += (sin(uSceneryTime * 2.2 + phase) * uWindMult + uWindBias) * bendH * uSwayAmp;
          transformed.z += cos(uSceneryTime * 1.7 + phase * 1.3) * bendH * uSwayAmp * 0.45 * uWindMult;
        }`
      );

    if (fadeForeground) {
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vInstWorldZ;`
        )
        .replace(
          '#include <dithering_fragment>',
          `#include <dithering_fragment>
          if (vInstWorldZ > 4.4) {
            float fgFade = 1.0 - smoothstep(4.4, 5.75, vInstWorldZ);
            gl_FragColor.a *= fgFade;
            if (gl_FragColor.a < 0.06) discard;
          }`
        );
    }
  };
  if (fadeForeground) {
    mat.transparent = true;
  }
  mat.needsUpdate = true;
}

/**
 * Deterministic chunk-pooled zero-GC InstancedMesh micro-scenery across all 5 biomes.
 */
export class SceneryManager {
  public readonly root = new THREE.Group();

  private biomeId: BiomeId = 'alpine';
  private preset: GraphicsPreset = 'ultra';
  private readonly uTime = { value: 0 };
  private readonly uWindMult = { value: 1.0 };
  private readonly uWindBias = { value: 0.0 };

  private buckets: SceneryBucket[] = [];
  private lastCenterChunk = Number.NaN;
  private lastSeedUint = -1;
  private lastCustomTrackVersion = -1;

  // Pre-allocated transforms (zero-GC update path)
  private readonly dummy = new THREE.Object3D();

  // Max per-frame capacities across active chunk window (-1..+2 chunks = 192m)
  private static readonly MAX_PRIMARY = 180;
  private static readonly MAX_ROCK = 150;
  private static readonly MAX_POST = 96;
  private static readonly MAX_ACCENT = 240;

  constructor(initialBiome: BiomeId = 'alpine', initialPreset: GraphicsPreset = 'ultra') {
    this.biomeId = initialBiome;
    this.preset = initialPreset;
    this.rebuildBiomeMeshes();
  }

  public setPreset(preset: GraphicsPreset): void {
    if (this.preset === preset) return;
    this.preset = preset;
    this.lastCenterChunk = Number.NaN;
  }

  public setBiome(biomeId: BiomeId): void {
    if (this.biomeId === biomeId) return;
    this.biomeId = biomeId;
    this.rebuildBiomeMeshes();
    this.lastCenterChunk = Number.NaN;
  }

  public reset(): void {
    this.lastCenterChunk = Number.NaN;
  }

  public setWindStrength(windSpeedMs: number, windDirection: -1 | 0 | 1): void {
    const gustRatio = Math.max(0, Math.min(1, windSpeedMs / 14));
    this.uWindMult.value = 1.0 + gustRatio * 1.65;
    this.uWindBias.value = windDirection * gustRatio * 1.45;
  }

  private clearBuckets(): void {
    for (const b of this.buckets) {
      this.root.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mat.dispose();
    }
    this.buckets = [];
  }

  private createPineGeometry(): THREE.BufferGeometry {
    // Low-poly tiered evergreen silhouette merged cleanly into one BufferGeometry
    const cone1 = new THREE.ConeGeometry(0.95, 2.3, 6);
    cone1.translate(0, 1.55, 0);
    const cone2 = new THREE.ConeGeometry(0.7, 1.9, 6);
    cone2.translate(0, 2.75, 0);
    const trunk = new THREE.CylinderGeometry(0.16, 0.24, 1.2, 5);
    trunk.translate(0, 0.6, 0);

    const parts = [trunk, cone1, cone2];
    let totalVerts = 0;
    for (const g of parts) {
      const nonIdx = g.toNonIndexed();
      totalVerts += nonIdx.attributes.position.count;
      nonIdx.dispose();
    }
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    let offset = 0;
    for (const g of parts) {
      const ni = g.toNonIndexed();
      ni.computeVertexNormals();
      const pArr = ni.attributes.position.array as Float32Array;
      const nArr = ni.attributes.normal.array as Float32Array;
      pos.set(pArr, offset);
      norm.set(nArr, offset);
      offset += pArr.length;
      ni.dispose();
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    return merged;
  }

  private rebuildBiomeMeshes(): void {
    this.clearBuckets();

    let primaryGeo: THREE.BufferGeometry;
    let primaryColor = 0x24462c;
    let primaryRough = 0.88;
    let primarySway = 0.045;

    let rockGeo: THREE.BufferGeometry;
    let rockColor = 0x5c636c;
    let rockRough = 0.92;
    let rockEmissive = 0x000000;
    let rockEmissiveInt = 0;

    let postGeo: THREE.BufferGeometry;
    let postColor = 0xd97706;
    let postEmissive = 0x000000;
    let postEmissiveInt = 0;

    let accentGeo: THREE.BufferGeometry;
    let accentColor = 0x4f7736;
    let accentSway = 0.095;
    let accentEmissive = 0x000000;
    let accentEmissiveInt = 0;

    switch (this.biomeId) {
      case 'volcanic': {
        primaryGeo = new THREE.CylinderGeometry(0.14, 0.24, 2.8, 5);
        primaryGeo.translate(0, 1.4, 0);
        primaryColor = 0x252020;
        primaryRough = 0.94;
        primarySway = 0.01;

        rockGeo = new THREE.CylinderGeometry(0.45, 0.56, 2.1, 6);
        rockGeo.translate(0, 1.0, 0);
        rockColor = 0x272326;
        rockEmissive = 0xff4500;
        rockEmissiveInt = 0.35;

        postGeo = new THREE.BoxGeometry(0.18, 1.25, 0.18);
        postGeo.translate(0, 0.62, 0);
        postColor = 0x3b2d26;
        postEmissive = 0xf97316;
        postEmissiveInt = 0.5;

        accentGeo = new THREE.DodecahedronGeometry(0.42, 0);
        accentGeo.translate(0, 0.24, 0);
        accentColor = 0x332220;
        accentEmissive = 0xff5a1f;
        accentEmissiveInt = 0.85;
        accentSway = 0.0;
        break;
      }
      case 'aurora': {
        primaryGeo = this.createPineGeometry();
        primaryColor = 0xdde8f5;
        primaryRough = 0.65;
        primarySway = 0.035;

        rockGeo = new THREE.ConeGeometry(0.52, 2.6, 5);
        rockGeo.translate(0, 1.25, 0);
        rockColor = 0x8ad2f2;
        rockRough = 0.22;
        rockEmissive = 0x22d3ee;
        rockEmissiveInt = 0.28;

        postGeo = new THREE.CylinderGeometry(0.08, 0.11, 1.45, 6);
        postGeo.translate(0, 0.72, 0);
        postColor = 0x0f172a;
        postEmissive = 0x38bdf8;
        postEmissiveInt = 0.85;

        accentGeo = new THREE.SphereGeometry(0.55, 6, 4);
        accentGeo.scale(1.5, 0.48, 1.2);
        accentGeo.translate(0, 0.16, 0);
        accentColor = 0xeef6ff;
        accentSway = 0.0;
        break;
      }
      case 'cyber-canyon': {
        primaryGeo = new THREE.CylinderGeometry(0.42, 0.86, 3.2, 7);
        primaryGeo.translate(0, 1.55, 0);
        primaryColor = 0xa95334;
        primaryRough = 0.86;
        primarySway = 0.0;

        rockGeo = new THREE.BoxGeometry(1.15, 0.65, 0.72);
        rockGeo.translate(0, 0.55, 0);
        rockColor = 0x1f2937;
        rockRough = 0.35;
        rockEmissive = 0x0ea5e9;
        rockEmissiveInt = 0.4;

        postGeo = new THREE.BoxGeometry(0.14, 1.75, 0.14);
        postGeo.translate(0, 0.87, 0);
        postColor = 0x1e293b;
        postEmissive = 0xf43f5e;
        postEmissiveInt = 1.25;

        accentGeo = new THREE.DodecahedronGeometry(0.45, 0);
        accentGeo.translate(0, 0.28, 0);
        accentColor = 0x9c4d31;
        accentSway = 0.0;
        break;
      }
      case 'monsoon': {
        primaryGeo = new THREE.ConeGeometry(0.75, 2.5, 6);
        primaryGeo.translate(0, 1.2, 0);
        primaryColor = 0x1c4a2b;
        primaryRough = 0.42;
        primarySway = 0.06;

        rockGeo = new THREE.DodecahedronGeometry(0.68, 0);
        rockGeo.translate(0, 0.35, 0);
        rockColor = 0x3b4d3e;
        rockRough = 0.38;

        postGeo = new THREE.CylinderGeometry(0.08, 0.10, 1.6, 6);
        postGeo.translate(0, 0.8, 0);
        postColor = 0x627a34;
        postEmissive = 0x10b981;
        postEmissiveInt = 0.3;

        accentGeo = new THREE.ConeGeometry(0.28, 0.85, 4);
        accentGeo.translate(0, 0.42, 0);
        accentColor = 0x2e6f3d;
        accentSway = 0.12;
        break;
      }
      case 'alpine':
      default: {
        primaryGeo = this.createPineGeometry();
        primaryColor = 0x224b2c;
        primaryRough = 0.88;
        primarySway = 0.04;

        rockGeo = new THREE.DodecahedronGeometry(0.62, 0);
        rockGeo.translate(0, 0.32, 0);
        rockColor = 0x646b73;
        rockRough = 0.90;

        postGeo = new THREE.BoxGeometry(0.14, 1.15, 0.14);
        postGeo.translate(0, 0.57, 0);
        postColor = 0x6b4b32;
        postEmissive = 0xf59e0b;
        postEmissiveInt = 0.45;

        accentGeo = new THREE.ConeGeometry(0.22, 0.72, 4);
        accentGeo.translate(0, 0.36, 0);
        accentColor = 0x4f7835;
        accentSway = 0.11;
        break;
      }
    }

    const defs: Array<{
      kind: SceneryBucket['kind'];
      max: number;
      geo: THREE.BufferGeometry;
      color: number;
      rough: number;
      emissive: number;
      emissiveInt: number;
      sway: number;
      fadeFg: boolean;
    }> = [
      {
        kind: 'primary',
        max: SceneryManager.MAX_PRIMARY,
        geo: primaryGeo,
        color: primaryColor,
        rough: primaryRough,
        emissive: 0x000000,
        emissiveInt: 0,
        sway: primarySway,
        fadeFg: true,
      },
      {
        kind: 'rock',
        max: SceneryManager.MAX_ROCK,
        geo: rockGeo,
        color: rockColor,
        rough: rockRough,
        emissive: rockEmissive,
        emissiveInt: rockEmissiveInt,
        sway: 0,
        fadeFg: true,
      },
      {
        kind: 'post',
        max: SceneryManager.MAX_POST,
        geo: postGeo,
        color: postColor,
        rough: 0.65,
        emissive: postEmissive,
        emissiveInt: postEmissiveInt,
        sway: 0,
        fadeFg: true,
      },
      {
        kind: 'accent',
        max: SceneryManager.MAX_ACCENT,
        geo: accentGeo,
        color: accentColor,
        rough: 0.76,
        emissive: accentEmissive,
        emissiveInt: accentEmissiveInt,
        sway: accentSway,
        fadeFg: true,
      },
    ];

    for (const d of defs) {
      const mat = new THREE.MeshStandardMaterial({
        color: d.color,
        roughness: d.rough,
        metalness: 0.08,
        emissive: d.emissive,
        emissiveIntensity: d.emissiveInt,
      });
      attachWindAndProximityFade(mat, this.uTime, this.uWindMult, this.uWindBias, d.sway, d.fadeFg);
      const mesh = new THREE.InstancedMesh(d.geo, mat, d.max);
      mesh.castShadow = d.kind === 'primary' || d.kind === 'rock';
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.root.add(mesh);
      this.buckets.push({
        kind: d.kind,
        mesh,
        mat,
        maxCount: d.max,
      });
    }
  }

  public update(playerX: number, simTime: number): void {
    this.uTime.value = simTime;
    const centerChunk = Math.floor(playerX / CHUNK_WIDTH);
    const activeSeed = getActiveTerrainSeedUint();
    const customVersion = getActiveCustomTrackVersion();
    if (
      centerChunk === this.lastCenterChunk &&
      activeSeed === this.lastSeedUint &&
      customVersion === this.lastCustomTrackVersion
    ) {
      return;
    }
    this.lastCenterChunk = centerChunk;
    this.lastSeedUint = activeSeed;
    this.lastCustomTrackVersion = customVersion;

    const custom = getActiveCustomTrack();
    const exclusionZones: Array<{ a: number; b: number }> = [];
    if (custom) {
      for (const o of custom.blueprint.objects) {
        if (o.kind === 'suspension-bridge' || o.kind === 'collapsing-bridge') {
          exclusionZones.push({ a: o.x - 3, b: o.x + (o.spanM ?? 26) + 3 });
        } else if (o.kind === 'launch-ramp') {
          exclusionZones.push({ a: o.x - 2, b: o.x + (o.lengthM ?? 9) + 2 });
        } else if (o.kind === 'finish-arch') {
          exclusionZones.push({ a: o.x - 4, b: o.x + 4 });
        }
      }
    }
    const isExcluded = (wx: number): boolean => {
      for (let i = 0; i < exclusionZones.length; i++) {
        if (wx >= exclusionZones[i].a && wx <= exclusionZones[i].b) return true;
      }
      return false;
    };

    const densityMult = this.preset === 'high' ? 0.55 : 1.0;

    const counts: Record<SceneryBucket['kind'], number> = {
      primary: 0,
      rock: 0,
      post: 0,
      accent: 0,
    };

    const bucketMap = new Map<SceneryBucket['kind'], SceneryBucket>();
    for (const b of this.buckets) {
      bucketMap.set(b.kind, b);
    }

    const pushInstance = (
      kind: SceneryBucket['kind'],
      x: number,
      y: number,
      z: number,
      rotY: number,
      sx: number,
      sy: number,
      sz: number
    ) => {
      const b = bucketMap.get(kind);
      if (!b || counts[kind] >= b.maxCount) return;
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(0, rotY, 0);
      this.dummy.scale.set(sx, sy, sz);
      this.dummy.updateMatrix();
      b.mesh.setMatrixAt(counts[kind], this.dummy.matrix);
      counts[kind]++;
    };

    for (let c = centerChunk - 1; c <= centerChunk + 2; c++) {
      const baseX = c * CHUNK_WIDTH;
      const rng = createMulberry32(mixSeed(activeSeed, c, 0x73636e));

      const nPrimary = Math.round(26 * densityMult);
      for (let i = 0; i < nPrimary; i++) {
        const x = baseX + rng() * CHUNK_WIDTH;
        const y = terrainHeightAt(x);
        // Place tall flora exclusively on solid backdrop mountain shoulder (-Z) so nothing floats over the foreground cliff
        const z = -(ROAD_HALF_WIDTH + 1.4 + rng() * 14.5);
        const s = 0.72 + rng() * 0.95;
        pushInstance('primary', x, y - 0.32, z, rng() * Math.PI * 2, s, s * (0.85 + rng() * 0.45), s);
      }

      const nRocks = Math.round(22 * densityMult);
      for (let i = 0; i < nRocks; i++) {
        const x = baseX + rng() * CHUNK_WIDTH;
        const side = rng() < 0.82 ? -1 : 1;
        const z = side < 0 ? -(ROAD_HALF_WIDTH + 0.85 + rng() * 10.5) : ROAD_HALF_WIDTH + 0.14 + rng() * 0.24;
        const s = side < 0 ? 0.65 + rng() * 1.1 : 0.32 + rng() * 0.28;
        const rot = rng() * Math.PI * 2;
        const sxm = 0.9 + rng() * 0.5;
        const szm = 0.8 + rng() * 0.4;
        if (side > 0 && isExcluded(x)) continue;
        const y = terrainHeightAt(x);
        pushInstance('rock', x, y - 0.24, z, rot, s * sxm, s, s * szm);
      }

      // Deterministic road mileposts / pylons spaced along shoulder edge
      const nPosts = Math.round(8 * densityMult);
      for (let i = 0; i < nPosts; i++) {
        const x = baseX + (i + 0.35) * (CHUNK_WIDTH / Math.max(1, nPosts));
        if (isExcluded(x)) continue;
        const y = terrainHeightAt(x);
        pushInstance('post', x, y - 0.18, -(ROAD_HALF_WIDTH + 0.42), 0, 1, 1, 1);
      }

      const nAccent = Math.round(34 * densityMult);
      for (let i = 0; i < nAccent; i++) {
        const x = baseX + rng() * CHUNK_WIDTH;
        const side = rng() < 0.78 ? -1 : 1;
        const z = side < 0 ? -(ROAD_HALF_WIDTH + 0.55 + rng() * 10.0) : ROAD_HALF_WIDTH + 0.08 + rng() * 0.24;
        const s = side < 0 ? 0.65 + rng() * 0.9 : 0.45 + rng() * 0.42;
        const rot = rng() * Math.PI * 2;
        const sym = 0.75 + rng() * 0.65;
        if (side > 0 && isExcluded(x)) continue;
        const y = terrainHeightAt(x);
        pushInstance('accent', x, y - 0.22, z, rot, s, s * sym, s);
      }
    }

    for (const b of this.buckets) {
      b.mesh.count = counts[b.kind];
      b.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.clearBuckets();
  }
}
