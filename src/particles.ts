import * as THREE from 'three';
import { BIOMES, BiomeId } from './types';

interface ParticleSlot {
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
  scale1: number;
  kind: 0 | 1 | 2; // 0 = dust/mud, 1 = flame/spark, 2 = ambient
}

const MAX_DUST = 240;
const MAX_GLOW = 160;
const MAX_AMBIENT = 140;

const _dummy = new THREE.Object3D();
const _col = new THREE.Color();

export class ParticleSystem {
  public readonly root = new THREE.Group();

  private dustMesh: THREE.InstancedMesh;
  private glowMesh: THREE.InstancedMesh;
  private ambientMesh: THREE.InstancedMesh;

  private dustPool: ParticleSlot[] = [];
  private glowPool: ParticleSlot[] = [];
  private ambientPool: ParticleSlot[] = [];

  private dustCursor = 0;
  private glowCursor = 0;
  private activeCamX = 0;
  private activeDustCount = 0;
  private activeGlowCount = 0;

  private dustColor = new THREE.Color(BIOMES.alpine.dustColor);
  private ambientColor = new THREE.Color(BIOMES.alpine.ambientParticleColor);
  private ambientMode: 'pollen' | 'embers' | 'snow' | 'dust-motes' | 'rain' = 'pollen';

  constructor() {
    const moteCanvas = document.createElement('canvas');
    moteCanvas.width = 64;
    moteCanvas.height = 64;
    const mCtx = moteCanvas.getContext('2d')!;
    const mGrad = mCtx.createRadialGradient(32, 32, 2, 32, 32, 30);
    mGrad.addColorStop(0, 'rgba(255,255,255,1)');
    mGrad.addColorStop(0.45, 'rgba(255,255,255,0.65)');
    mGrad.addColorStop(1, 'rgba(255,255,255,0)');
    mCtx.fillStyle = mGrad;
    mCtx.fillRect(0, 0, 64, 64);
    const moteTex = new THREE.CanvasTexture(moteCanvas);

    const dustGeo = new THREE.PlaneGeometry(0.76, 0.76);
    const dustMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: moteTex,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
      roughness: 0.98,
      metalness: 0.0,
    });
    this.dustMesh = new THREE.InstancedMesh(dustGeo, dustMat, MAX_DUST);
    this.dustMesh.frustumCulled = false;

    const glowGeo = new THREE.OctahedronGeometry(0.14, 0);
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    this.glowMesh = new THREE.InstancedMesh(glowGeo, glowMat, MAX_GLOW);
    this.glowMesh.frustumCulled = false;

    const ambGeo = new THREE.PlaneGeometry(0.14, 0.14);
    const ambMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: moteTex,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ambientMesh = new THREE.InstancedMesh(ambGeo, ambMat, MAX_AMBIENT);
    this.ambientMesh.frustumCulled = false;

    this.root.add(this.dustMesh, this.glowMesh, this.ambientMesh);

    for (let i = 0; i < MAX_DUST; i++) {
      this.dustPool.push(this.emptySlot(0));
    }
    for (let i = 0; i < MAX_GLOW; i++) {
      this.glowPool.push(this.emptySlot(1));
    }
    for (let i = 0; i < MAX_AMBIENT; i++) {
      const s = this.emptySlot(2);
      s.active = true;
      s.x = (Math.random() - 0.5) * 48;
      s.y = Math.random() * 20 - 4;
      s.z = (Math.random() - 0.5) * 18;
      s.scale0 = 0.6 + Math.random() * 1.1;
      this.ambientPool.push(s);
    }

    this.setBiome('alpine');
  }

  private emptySlot(kind: 0 | 1 | 2): ParticleSlot {
    return {
      active: false,
      x: 0,
      y: -999,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      age: 0,
      life: 1,
      scale0: 1,
      scale1: 0,
      kind,
    };
  }

  public setBiome(biomeId: BiomeId): void {
    const b = BIOMES[biomeId];
    this.dustColor.set(b.dustColor);
    this.ambientColor.set(b.ambientParticleColor);
    this.ambientMode = b.ambientParticleMode;
    (this.dustMesh.material as THREE.MeshStandardMaterial).color.copy(this.dustColor);
    (this.ambientMesh.material as THREE.MeshBasicMaterial).color.copy(this.ambientColor);
  }

  public spawnDust(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    intensity: number,
    isPlayer = true
  ): void {
    if (!isPlayer) {
      if (Math.abs(x - this.activeCamX) > 42 || this.activeDustCount >= MAX_DUST * 0.5) {
        return;
      }
    }
    const slot = this.dustPool[this.dustCursor];
    this.dustCursor = (this.dustCursor + 1) % MAX_DUST;

    if (!slot.active) this.activeDustCount++;
    slot.active = true;
    slot.x = x + (Math.random() - 0.5) * 0.25;
    slot.y = y + Math.random() * 0.14;
    slot.z = z + (Math.random() - 0.5) * 0.3;
    slot.vx = vx + (Math.random() - 0.5) * 1.8;
    slot.vy = vy + 0.8 + Math.random() * 2.2 * intensity;
    slot.vz = (Math.random() - 0.5) * 1.4;
    slot.age = 0;
    slot.life = 0.45 + Math.random() * 0.45;
    slot.scale0 = 0.45 + intensity * 0.75;
    slot.scale1 = 1.6 + intensity * 1.2;
  }

  public spawnFlameOrSpark(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    isSpark: boolean,
    nitroBoost = false,
    isPlayer = true
  ): void {
    if (!isPlayer) {
      if (Math.abs(x - this.activeCamX) > 42 || this.activeGlowCount >= MAX_GLOW * 0.5) {
        return;
      }
    }
    const slot = this.glowPool[this.glowCursor];
    const idx = this.glowCursor;
    this.glowCursor = (this.glowCursor + 1) % MAX_GLOW;

    if (!slot.active) this.activeGlowCount++;
    slot.active = true;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.vx = vx + (Math.random() - 0.5) * (isSpark ? 7 : nitroBoost ? 2.4 : 1.5);
    slot.vy = vy + (Math.random() - 0.2) * (isSpark ? 6 : nitroBoost ? 1.8 : 1.2);
    slot.vz = (Math.random() - 0.5) * (isSpark ? 4 : 0.6);
    slot.age = 0;
    slot.life = isSpark ? 0.28 + Math.random() * 0.22 : nitroBoost ? 0.17 + Math.random() * 0.09 : 0.12 + Math.random() * 0.08;
    slot.scale0 = isSpark ? 0.55 : nitroBoost ? 1.85 : 1.25;
    slot.scale1 = 0.05;

    if (isSpark) {
      if (nitroBoost) {
        _col.setRGB(0.08, 0.72, 1.0);
      } else {
        _col.setRGB(1.0, 0.78, 0.25);
      }
    } else if (nitroBoost) {
      _col.setRGB(0.02, 0.44, 1.0).lerp(new THREE.Color(0.08, 0.88, 1.0), Math.random() * 0.7);
    } else {
      _col.setRGB(0.45, 0.75, 1.0).lerp(new THREE.Color(1, 0.45, 0.1), Math.random());
    }
    this.glowMesh.setColorAt(idx, _col);
    if (this.glowMesh.instanceColor) this.glowMesh.instanceColor.needsUpdate = true;
  }

  public spawnWetSplash(x: number, y: number, z: number, vx: number): void {
    for (let i = 0; i < 6; i++) {
      const slot = this.glowPool[this.glowCursor];
      const idx = this.glowCursor;
      this.glowCursor = (this.glowCursor + 1) % MAX_GLOW;

      if (!slot.active) this.activeGlowCount++;
      slot.active = true;
      slot.x = x + (Math.random() - 0.5) * 0.6;
      slot.y = y + 0.1 + Math.random() * 0.25;
      slot.z = z + (Math.random() - 0.5) * 0.9;
      slot.vx = -vx * 0.25 + (Math.random() - 0.5) * 3.8;
      slot.vy = 2.6 + Math.random() * 3.4;
      slot.vz = (Math.random() - 0.5) * 3.2;
      slot.age = 0;
      slot.life = 0.26 + Math.random() * 0.18;
      slot.scale0 = 0.72;
      slot.scale1 = 0.08;
      _col.setRGB(0.62, 0.92, 1.0);
      this.glowMesh.setColorAt(idx, _col);
    }
    if (this.glowMesh.instanceColor) this.glowMesh.instanceColor.needsUpdate = true;
  }

  public spawnWashMistRing(x: number, y: number): void {
    const count = 28;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2;
      const slot = this.glowPool[this.glowCursor];
      const idx = this.glowCursor;
      this.glowCursor = (this.glowCursor + 1) % MAX_GLOW;

      if (!slot.active) this.activeGlowCount++;
      slot.active = true;
      slot.x = x + Math.cos(ang) * 1.4;
      slot.y = y + 0.45 + Math.random() * 0.4;
      slot.z = Math.sin(ang) * 1.4;
      slot.vx = Math.cos(ang) * (2.6 + Math.random() * 1.6);
      slot.vy = 1.4 + Math.random() * 2.2;
      slot.vz = Math.sin(ang) * (2.6 + Math.random() * 1.6);
      slot.age = 0;
      slot.life = 0.48 + Math.random() * 0.25;
      slot.scale0 = 1.45;
      slot.scale1 = 0.12;
      _col.setRGB(0.45, 0.95, 1.0).lerp(new THREE.Color(1, 1, 1), Math.random() * 0.65);
      this.glowMesh.setColorAt(idx, _col);
    }
    if (this.glowMesh.instanceColor) this.glowMesh.instanceColor.needsUpdate = true;
  }

  public spawnDamageSmoke(
    x: number,
    y: number,
    z: number,
    vx: number,
    intensity: number
  ): void {
    const count = intensity > 0.65 ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const slot = this.dustPool[this.dustCursor];
      this.dustCursor = (this.dustCursor + 1) % MAX_DUST;
      if (!slot.active) this.activeDustCount++;
      slot.active = true;
      slot.x = x + (Math.random() - 0.5) * 0.35;
      slot.y = y + 0.1 + Math.random() * 0.2;
      slot.z = z + (Math.random() - 0.5) * 0.35;
      slot.vx = vx * 0.35 + (Math.random() - 0.5) * 1.1;
      slot.vy = 2.0 + Math.random() * 2.1 * (0.6 + intensity);
      slot.vz = (Math.random() - 0.5) * 0.8;
      slot.age = 0;
      slot.life = 0.55 + Math.random() * 0.45;
      slot.scale0 = 0.55 + intensity * 0.65;
      slot.scale1 = 1.9 + intensity * 1.6;
    }
    // Occasional hot ember spark when engine is critically damaged
    if (intensity > 0.72 && Math.random() < 0.32) {
      const gSlot = this.glowPool[this.glowCursor];
      const gIdx = this.glowCursor;
      this.glowCursor = (this.glowCursor + 1) % MAX_GLOW;
      if (!gSlot.active) this.activeGlowCount++;
      gSlot.active = true;
      gSlot.x = x + (Math.random() - 0.5) * 0.3;
      gSlot.y = y + 0.15;
      gSlot.z = z + (Math.random() - 0.5) * 0.3;
      gSlot.vx = vx * 0.25 + (Math.random() - 0.5) * 3.5;
      gSlot.vy = 2.4 + Math.random() * 3.0;
      gSlot.vz = (Math.random() - 0.5) * 2.5;
      gSlot.age = 0;
      gSlot.life = 0.24 + Math.random() * 0.16;
      gSlot.scale0 = 0.65;
      gSlot.scale1 = 0.08;
      _col.setRGB(1.0, 0.42, 0.08);
      this.glowMesh.setColorAt(gIdx, _col);
      if (this.glowMesh.instanceColor) this.glowMesh.instanceColor.needsUpdate = true;
    }
  }

  public spawnPitStopBurst(x: number, y: number, z = 0): void {
    const count = 24;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2;
      const slot = this.glowPool[this.glowCursor];
      const idx = this.glowCursor;
      this.glowCursor = (this.glowCursor + 1) % MAX_GLOW;
      if (!slot.active) this.activeGlowCount++;
      slot.active = true;
      slot.x = x + Math.cos(ang) * 1.35;
      slot.y = y + 0.35 + Math.random() * 0.65;
      slot.z = z + Math.sin(ang) * 1.25;
      slot.vx = Math.cos(ang) * (2.8 + Math.random() * 2.1);
      slot.vy = 1.8 + Math.random() * 2.8;
      slot.vz = Math.sin(ang) * (2.4 + Math.random() * 1.6);
      slot.age = 0;
      slot.life = 0.42 + Math.random() * 0.26;
      slot.scale0 = 1.25;
      slot.scale1 = 0.1;
      // Crisp emerald + white compressed-air repair burst
      _col.setRGB(0.18, 0.96, 0.68).lerp(new THREE.Color(1, 1, 1), Math.random() * 0.5);
      this.glowMesh.setColorAt(idx, _col);
    }
    if (this.glowMesh.instanceColor) this.glowMesh.instanceColor.needsUpdate = true;
  }

  public update(dt: number, cameraX: number, cameraY: number): void {
    this.activeCamX = cameraX;
    let dustActive = 0;
    // 1. Dust / mud plumes
    for (let i = 0; i < MAX_DUST; i++) {
      const s = this.dustPool[i];
      if (!s.active) {
        _dummy.position.set(0, -9999, 0);
        _dummy.scale.set(0.001, 0.001, 0.001);
        _dummy.updateMatrix();
        this.dustMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }
      s.age += dt;
      if (s.age >= s.life) {
        s.active = false;
        continue;
      }
      dustActive++;
      const t = s.age / s.life;
      s.vy -= 4.2 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      const sc = (s.scale0 + (s.scale1 - s.scale0) * t) * (1 - t * 0.85);
      _dummy.position.set(s.x, s.y, s.z);
      _dummy.rotation.set(0, 0, s.age * 2.2 + i * 0.7);
      _dummy.scale.setScalar(Math.max(0.01, sc));
      _dummy.updateMatrix();
      this.dustMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.activeDustCount = dustActive;
    this.dustMesh.instanceMatrix.needsUpdate = true;

    // 2. Exhaust flames & sparks
    let glowActive = 0;
    for (let i = 0; i < MAX_GLOW; i++) {
      const s = this.glowPool[i];
      if (!s.active) {
        _dummy.position.set(0, -9999, 0);
        _dummy.scale.set(0.001, 0.001, 0.001);
        _dummy.updateMatrix();
        this.glowMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }
      s.age += dt;
      if (s.age >= s.life) {
        s.active = false;
        continue;
      }
      glowActive++;
      const t = s.age / s.life;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      const sc = s.scale0 * (1 - t);
      _dummy.position.set(s.x, s.y, s.z);
      _dummy.rotation.set(s.age * 8, s.age * 6, 0);
      _dummy.scale.setScalar(Math.max(0.01, sc));
      _dummy.updateMatrix();
      this.glowMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.activeGlowCount = glowActive;
    this.glowMesh.instanceMatrix.needsUpdate = true;

    // 3. Ambient Biome Particles (snow, volcanic embers, dust-motes, rain, sunlit pollen)
    for (let i = 0; i < MAX_AMBIENT; i++) {
      const s = this.ambientPool[i];
      if (this.ambientMode === 'snow') {
        s.x -= 2.2 * dt;
        s.y -= 3.6 * dt;
      } else if (this.ambientMode === 'rain') {
        s.x -= 5.8 * dt;
        s.y -= 18.0 * dt;
      } else if (this.ambientMode === 'embers') {
        s.x += Math.sin(s.age * 2 + i) * 1.4 * dt;
        s.y += 2.8 * dt;
      } else if (this.ambientMode === 'dust-motes') {
        s.x -= (1.1 + Math.sin(s.age + i) * 0.45) * dt;
        s.y += Math.sin(s.age * 1.5 + i) * 0.5 * dt;
      } else {
        s.x += Math.cos(s.age + i) * 0.6 * dt;
        s.y += Math.sin(s.age * 1.4 + i) * 0.4 * dt;
      }
      s.age += dt;

      // Wrap around camera window
      if (s.x < cameraX - 28) s.x += 56;
      if (s.x > cameraX + 28) s.x -= 56;
      if (s.y < cameraY - 12) s.y += 26;
      if (s.y > cameraY + 14) s.y -= 26;

      _dummy.position.set(s.x, s.y, s.z);
      _dummy.rotation.set(0, 0, this.ambientMode === 'rain' ? -0.25 : s.age * 1.5);
      _dummy.scale.set(
        s.scale0 * (this.ambientMode === 'rain' ? 0.35 : 1),
        s.scale0 * (this.ambientMode === 'rain' ? 2.8 : 1),
        s.scale0
      );
      _dummy.updateMatrix();
      this.ambientMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.ambientMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.dustMesh.geometry.dispose();
    (this.dustMesh.material as THREE.Material).dispose();
    this.glowMesh.geometry.dispose();
    (this.glowMesh.material as THREE.Material).dispose();
    this.ambientMesh.geometry.dispose();
    const ambMat = this.ambientMesh.material as THREE.MeshBasicMaterial;
    ambMat.map?.dispose();
    ambMat.dispose();
  }
}
