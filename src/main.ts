import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import './index.css';

import {
  AIStateLabel,
  BIOMES,
  BiomeId,
  CameraMode,
  ControlInput,
  GamePhase,
  GraphicsPreset,
  ResolutionScale,
  TelemetrySnapshot,
  VehicleId,
} from './types';
import { ProceduralTextureLibrary } from './textures';
import { TerrainManager, terrainHeightAt } from './terrain';
import { FIXED_DT, VehiclePhysics } from './physics';
import { PredictiveAutoplay } from './autoplay';
import { VehicleRig } from './vehicleMesh';
import { ParticleSystem } from './particles';
import { ProceduralAudioEngine } from './audio';
import { GameHud } from './hud';

const SKY_VERTEX_SHADER = `
  varying vec3 vWorldDir;
  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform float uTime;
  uniform float uAurora;
  uniform float uIsNight;
  varying vec3 vWorldDir;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float elev = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    float horizonFactor = pow(1.0 - clamp(abs(dir.y), 0.0, 1.0), 3.4);

    vec3 sky = mix(uZenith, uHorizon, pow(1.0 - clamp(dir.y, 0.0, 1.0), 1.75));
    sky = mix(sky, uHorizon * 1.15, horizonFactor * 0.45);

    // Rayleigh / Mie sun scatter & disc
    float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
    float mieGlow = pow(sunDot, 12.0) * 0.48 + pow(sunDot, 96.0) * 0.85;
    float sunDisc = smoothstep(0.9985, 0.9994, sunDot);
    sky += uSunColor * (mieGlow + sunDisc * 2.2);

    // Subtle stars at night
    if (uIsNight > 0.5 && dir.y > 0.05) {
      vec2 starUv = floor(dir.xz / (dir.y + 0.35) * 140.0);
      float starVal = hash(starUv);
      if (starVal > 0.994) {
        float twinkle = 0.65 + 0.35 * sin(uTime * 2.5 + starVal * 60.0);
        sky += vec3(0.85, 0.92, 1.0) * twinkle * smoothstep(0.05, 0.35, dir.y);
      }
    }

    // Animated procedural Aurora Borealis curtains for Glacial Aurora Pass
    if (uAurora > 0.5 && dir.y > 0.02) {
      vec2 p = dir.xz / (dir.y + 0.28);
      float wave1 = sin(p.x * 2.6 + uTime * 0.25 + noise(p * 1.8) * 3.0);
      float wave2 = cos(p.x * 4.2 - uTime * 0.18 + p.y * 1.4);
      float curtain = smoothstep(0.25, 0.95, 0.5 + 0.5 * wave1) * smoothstep(0.0, 0.7, 0.5 + 0.5 * wave2);
      float vertFade = smoothstep(0.02, 0.22, dir.y) * smoothstep(0.85, 0.25, dir.y);
      vec3 auroraCol = mix(vec3(0.08, 0.95, 0.62), vec3(0.45, 0.28, 0.95), smoothstep(-0.5, 0.8, sin(p.x + uTime * 0.15)));
      sky += auroraCol * curtain * vertFade * 0.85;
    }

    gl_FragColor = vec4(sky, 1.0);
  }
`;

function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

class ApexRidgeApp {
  private readonly isSoftwareGl: boolean;
  private readonly mountEl: HTMLDivElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer | null = null;
  private readonly bloomPass: UnrealBloomPass | null = null;

  private readonly skyMesh: THREE.Mesh;
  private readonly skyUniforms: {
    uZenith: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
    uAurora: { value: number };
    uIsNight: { value: number };
  };

  private readonly keyLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly rimLight: THREE.DirectionalLight;
  private readonly fog: THREE.FogExp2;

  private readonly textures: ProceduralTextureLibrary;
  private readonly terrain: TerrainManager;
  private readonly physics: VehiclePhysics;
  private readonly autoplayAI: PredictiveAutoplay;
  private readonly vehicleRig: VehicleRig;
  private readonly particles: ParticleSystem;
  private readonly audio: ProceduralAudioEngine;
  private readonly hud: GameHud;

  private phase: GamePhase = 'title';
  private biomeId: BiomeId = 'alpine';
  private vehicleId: VehicleId = 'trophy';
  private cameraMode: CameraMode = 'action';
  private graphicsPreset: GraphicsPreset = 'ultra';
  private resolutionScale: ResolutionScale = 1.0;

  private autoplayEnabled = false;
  private autoRestartEnabled = true;
  private aiStateLabel: AIStateLabel = 'MANUAL';

  private bestDistance = 0;
  private lastComboText = '';
  private lastComboAge = 99;
  private gameOverTimer = 0;

  private readonly keysHeld = new Set<string>();
  private pedalGasHeld = false;
  private pedalBrakeHeld = false;

  private accumulator = 0;
  private lastTimestamp = performance.now();
  private simTime = 0;
  private fpsSmooth = 60;
  private frameId = 0;
  private hudThrottle = 0;

  // Camera state & trauma shake
  private camPos = new THREE.Vector3(-4, 4, 17);
  private camTarget = new THREE.Vector3(3, 1.5, 0);
  private shakeTrauma = 0;
  private readonly scratchExhaust: THREE.Vector3[] = [];
  private exhaustTimer = 0;

  constructor(rootEl: HTMLElement) {
    this.isSoftwareGl = detectSoftwareWebGL();
    this.bestDistance = Number(localStorage.getItem('apex_ridge_best') || '0') || 0;

    // Isolated canvas mount container
    this.mountEl = document.createElement('div');
    this.mountEl.className = 'webgl-mount';
    this.mountEl.dataset.testid = 'webgl-canvas-mount';
    rootEl.appendChild(this.mountEl);

    // WebGLRenderer with ACESFilmic + SRGBColorSpace
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.mountEl.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2(BIOMES.alpine.fogColor, BIOMES.alpine.fogDensity);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(
      48,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.2,
      520
    );

    // Procedural Studio + Sky Environment Reflections via PMREMGenerator
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // Procedural Sky Dome Shader
    this.skyUniforms = {
      uZenith: { value: new THREE.Color(BIOMES.alpine.skyZenith) },
      uHorizon: { value: new THREE.Color(BIOMES.alpine.skyHorizon) },
      uSunColor: { value: new THREE.Color(BIOMES.alpine.sunColor) },
      uSunDir: { value: new THREE.Vector3(0.45, 0.25, -0.85).normalize() },
      uTime: { value: 0 },
      uAurora: { value: 0 },
      uIsNight: { value: 0 },
    };
    const skyGeo = new THREE.SphereGeometry(420, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(this.skyMesh);

    // 3-Point PBR Lighting Rig (1 shadow-casting key + hemisphere + rim)
    this.hemiLight = new THREE.HemisphereLight(
      BIOMES.alpine.hemiSkyColor,
      BIOMES.alpine.hemiGroundColor,
      BIOMES.alpine.hemiIntensity
    );
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(
      BIOMES.alpine.keyLightColor,
      BIOMES.alpine.keyLightIntensity
    );
    this.keyLight.castShadow = !this.isSoftwareGl;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 90;
    const d = 22;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.025;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(
      BIOMES.alpine.rimLightColor,
      BIOMES.alpine.rimLightIntensity
    );
    this.rimLight.position.set(-18, 12, -24);
    this.scene.add(this.rimLight);

    // Subsystems
    this.textures = new ProceduralTextureLibrary(this.renderer, this.isSoftwareGl);
    this.terrain = new TerrainManager(this.textures, this.biomeId);
    this.scene.add(this.terrain.root);

    this.physics = new VehiclePhysics(this.vehicleId);
    this.autoplayAI = new PredictiveAutoplay();
    this.vehicleRig = new VehicleRig(this.textures.vehicle, this.vehicleId);
    this.scene.add(this.vehicleRig.root);

    this.particles = new ParticleSystem();
    this.scene.add(this.particles.root);

    this.audio = new ProceduralAudioEngine();

    // Post-processing pipeline (GPU only; Software WebGL renders direct for crisp non-blocking frame times)
    if (!this.isSoftwareGl) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight),
        0.38,
        0.45,
        0.88
      );
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());
    }

    // HUD
    this.hud = new GameHud(rootEl, {
      onStart: (withAutoplay) => this.startGame(withAutoplay),
      onRestart: () => this.restartRun(),
      onResume: () => this.setPhase('playing'),
      onReturnTitle: () => this.returnToTitle(),
      onTogglePause: () => this.togglePause(),
      onToggleAutoplay: () => this.toggleAutoplay(),
      onToggleAutoRestart: () => {
        this.autoRestartEnabled = !this.autoRestartEnabled;
      },
      onCycleCamera: () => this.cycleCamera(),
      onToggleMute: () => this.toggleMute(),
      onSelectVehicle: (id) => this.selectVehicle(id),
      onSelectBiome: (id) => this.selectBiome(id),
      onSelectPreset: (p) => this.applyGraphicsSettings(p, this.resolutionScale),
      onSelectScale: (s) => this.applyGraphicsSettings(this.graphicsPreset, s),
      onPedalChange: (pedal, pressed) => {
        this.audio.unlock();
        if (pedal === 'gas') this.pedalGasHeld = pressed;
        else this.pedalBrakeHeld = pressed;
      },
    });

    this.applyBiome('alpine');
    this.applyGraphicsSettings('ultra', 1.0);
    this.bindEvents();

    // Check ?autostart=1 query param for instant playable start
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      this.startGame(false);
    } else {
      this.setPhase('title');
    }

    // Warm up chunks & initial camera immediately so frame 0 is lush and ready
    this.terrain.update(this.physics.x, 0);
    this.vehicleRig.sync(this.physics, 1, 0);
    this.updateCameraAndLights(0.016);
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }
    if (this.isSoftwareGl || !this.composer) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }

    this.scheduleNextTick();
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.handleResize());

    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.audio.unlock();

      const code = e.code;

      if (this.phase === 'title') {
        if (code === 'Enter' || code === 'Space') {
          e.preventDefault();
          this.startGame(false);
          return;
        }
      }

      if (code === 'Escape' || code === 'KeyP') {
        if (this.phase === 'playing' || this.phase === 'paused') {
          e.preventDefault();
          this.togglePause();
          return;
        }
      }

      if (code === 'KeyA') {
        if (this.phase === 'playing') {
          e.preventDefault();
          this.toggleAutoplay();
          return;
        }
      }

      if (code === 'KeyC') {
        if (this.phase === 'playing') {
          e.preventDefault();
          this.cycleCamera();
          return;
        }
      }

      if (code === 'KeyR') {
        if (this.phase === 'playing' || this.phase === 'gameover' || this.phase === 'paused') {
          e.preventDefault();
          this.restartRun();
          return;
        }
      }

      if (code === 'KeyM') {
        e.preventDefault();
        this.toggleMute();
        return;
      }

      this.keysHeld.add(code);
    });

    window.addEventListener('keyup', (e) => {
      this.keysHeld.delete(e.code);
    });

    const clearInputs = () => {
      this.keysHeld.clear();
      this.pedalGasHeld = false;
      this.pedalBrakeHeld = false;
    };
    window.addEventListener('blur', clearInputs);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearInputs();
    });
  }

  private handleResize(): void {
    this.applyGraphicsSettings(this.graphicsPreset, this.resolutionScale);
    if (this.isSoftwareGl || !this.composer) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }
  }

  private applyGraphicsSettings(preset: GraphicsPreset, scale: ResolutionScale): void {
    this.graphicsPreset = preset;
    this.resolutionScale = scale;

    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    const nativeDpr = Math.min(window.devicePixelRatio || 1, 3.0);
    const targetPr = this.isSoftwareGl ? 1 : Math.min(3.5, nativeDpr * scale);
    this.renderer.setPixelRatio(targetPr);
    this.renderer.setSize(w, h, false);

    if (this.composer && this.bloomPass) {
      this.composer.setPixelRatio(targetPr);
      this.composer.setSize(w, h);
      this.bloomPass.resolution.set(w, h);
      this.bloomPass.strength = preset === 'cinema' ? 0.42 : preset === 'ultra' ? 0.36 : 0.24;
      this.bloomPass.radius = preset === 'cinema' ? 0.5 : 0.44;
      this.bloomPass.threshold = 0.88;
    }

    if (!this.isSoftwareGl) {
      const shadowRes = preset === 'high' ? 2048 : 4096;
      if (this.keyLight.shadow.mapSize.width !== shadowRes) {
        this.keyLight.shadow.mapSize.set(shadowRes, shadowRes);
        this.keyLight.shadow.map?.dispose();
        this.keyLight.shadow.map = null;
      }
    }
  }

  private applyBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;
    const b = BIOMES[biomeId];

    this.skyUniforms.uZenith.value.set(b.skyZenith);
    this.skyUniforms.uHorizon.value.set(b.skyHorizon);
    this.skyUniforms.uSunColor.value.set(b.sunColor);
    this.skyUniforms.uAurora.value = b.hasAurora ? 1 : 0;
    this.skyUniforms.uIsNight.value = b.isNight ? 1 : 0;

    const elev = b.sunElevation * Math.PI * 0.5;
    const azim = b.sunAzimuth * Math.PI;
    this.skyUniforms.uSunDir.value
      .set(Math.sin(azim) * Math.cos(elev), Math.sin(elev), -Math.cos(azim) * Math.cos(elev))
      .normalize();

    this.fog.color.set(b.fogColor);
    this.fog.density = b.fogDensity;

    this.keyLight.color.set(b.keyLightColor);
    this.keyLight.intensity = b.keyLightIntensity;
    this.hemiLight.color.set(b.hemiSkyColor);
    this.hemiLight.groundColor.set(b.hemiGroundColor);
    this.hemiLight.intensity = b.hemiIntensity;
    this.rimLight.color.set(b.rimLightColor);
    this.rimLight.intensity = b.rimLightIntensity;

    this.terrain.setBiome(biomeId);
    this.particles.setBiome(biomeId);
    this.vehicleRig.setNightBeamStrength(b.isNight);
  }

  private selectVehicle(id: VehicleId): void {
    this.vehicleId = id;
    this.vehicleRig.setVehicle(id);
    this.vehicleRig.setNightBeamStrength(BIOMES[this.biomeId].isNight);
    this.physics.switchVehicleKeepRun(id);
    this.autoplayAI.reset();
  }

  private selectBiome(id: BiomeId): void {
    this.applyBiome(id);
  }

  private startGame(withAutoplay: boolean): void {
    this.autoplayEnabled = withAutoplay;
    this.restartRun();
  }

  private restartRun(): void {
    this.keysHeld.clear();
    this.pedalGasHeld = false;
    this.pedalBrakeHeld = false;
    this.physics.reset(this.vehicleId);
    this.autoplayAI.reset();
    this.terrain.resetCollectibles();
    this.terrain.update(0, this.simTime);
    this.lastComboText = '';
    this.lastComboAge = 99;
    this.gameOverTimer = 0;
    this.shakeTrauma = 0;
    this.setPhase('playing');
  }

  private returnToTitle(): void {
    this.autoplayEnabled = false;
    this.physics.reset(this.vehicleId);
    this.autoplayAI.reset();
    this.terrain.resetCollectibles();
    this.setPhase('title');
  }

  private togglePause(): void {
    if (this.phase === 'playing') {
      this.setPhase('paused');
    } else if (this.phase === 'paused') {
      this.setPhase('playing');
    }
  }

  private setPhase(next: GamePhase): void {
    this.phase = next;
    document.body.dataset.state = next;
    this.audio.setPaused(next === 'paused' || next === 'gameover');
    if (next !== 'playing') {
      this.hud.toggleDrawer(false);
    }
  }

  private toggleAutoplay(): void {
    this.autoplayEnabled = !this.autoplayEnabled;
    this.autoplayAI.reset();
  }

  private cycleCamera(): void {
    const order: CameraMode[] = ['action', 'chase', 'side'];
    const idx = order.indexOf(this.cameraMode);
    this.cameraMode = order[(idx + 1) % order.length];
  }

  private toggleMute(): void {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.muted);
  }

  private readManualInput(): ControlInput {
    const gas =
      this.pedalGasHeld ||
      this.keysHeld.has('KeyD') ||
      this.keysHeld.has('KeyW') ||
      this.keysHeld.has('ArrowRight') ||
      this.keysHeld.has('ArrowUp');

    const brake =
      this.pedalBrakeHeld ||
      this.keysHeld.has('KeyS') ||
      this.keysHeld.has('ArrowLeft') ||
      this.keysHeld.has('ArrowDown');

    let lean = 0;
    if (this.keysHeld.has('KeyQ')) lean += 1;
    if (this.keysHeld.has('KeyE')) lean -= 1;

    this.hud.setPedalVisual(gas, brake);

    return {
      throttle: gas ? 1 : 0,
      brake: brake ? 1 : 0,
      lean,
    };
  }

  private stepSimulation(dt: number): void {
    if (this.phase === 'paused') {
      this.audio.updateContinuous(1100, 0, 0, false);
      return;
    }

    if (this.phase === 'gameover') {
      this.audio.updateContinuous(1100, 0, 0, false);
      if (this.autoplayEnabled && this.autoRestartEnabled) {
        this.gameOverTimer += dt;
        if (this.gameOverTimer > 2.2) {
          this.restartRun();
        }
      }
      return;
    }

    // In 'title' phase, run live AI demo cruise seamlessly across the terrain!
    const isTitleDemo = this.phase === 'title';
    const useAI = isTitleDemo || this.autoplayEnabled;

    this.accumulator += dt;
    let activeInput: ControlInput = { throttle: 0, brake: 0, lean: 0 };

    while (this.accumulator >= FIXED_DT) {
      this.accumulator -= FIXED_DT;
      const nearby = this.terrain.getNearbyCollectibles(this.physics.x);

      if (useAI) {
        const ai = this.autoplayAI.compute(this.physics, nearby, FIXED_DT);
        activeInput = ai.input;
        this.aiStateLabel = ai.stateLabel;
      } else {
        activeInput = this.readManualInput();
        this.aiStateLabel = 'MANUAL';
      }

      const events = this.physics.step(activeInput, nearby, FIXED_DT);

      if (isTitleDemo && (this.physics.wrecked || this.physics.fuel < 15)) {
        // Keep title showcase endlessly alive
        this.physics.fuel = this.physics.spec.fuelCapacity;
        if (this.physics.wrecked) {
          this.physics.reset(this.vehicleId);
          this.terrain.resetCollectibles();
        }
      }

      if (!isTitleDemo) {
        if (events.collectedCoins > 0) this.audio.playCoin();
        if (events.collectedFuel > 0) this.audio.playFuel();
        if (events.landingImpact > 0.25) {
          this.audio.playImpact(events.landingImpact);
          this.shakeTrauma = Math.min(1, this.shakeTrauma + events.landingImpact * 0.48);
        }
        if (events.roofScrape > 0.15) {
          this.audio.playImpact(events.roofScrape);
          this.shakeTrauma = Math.min(1, this.shakeTrauma + 0.45);
          this.particles.spawnFlameOrSpark(this.physics.x, this.physics.y + 0.8, 0, -this.physics.vx * 0.4, 2, true);
        }
        if (events.comboText) {
          this.lastComboText = events.comboText;
          this.lastComboAge = 0;
        }
        if (this.physics.distance > this.bestDistance) {
          this.bestDistance = this.physics.distance;
          localStorage.setItem('apex_ridge_best', String(Math.round(this.bestDistance)));
        }

        if (this.physics.gameOverReason !== null) {
          this.setPhase('gameover');
          break;
        }
      }
    }

    if (useAI) {
      this.hud.setPedalVisual(activeInput.throttle > 0.15, activeInput.brake > 0.15);
    }

    // Spawn dust plumes & exhaust flames scaled to wheel slip & throttle
    let maxSkid = 0;
    for (const w of this.physics.wheels) {
      maxSkid = Math.max(maxSkid, w.skidIntensity);
      if (w.grounded && (w.skidIntensity > 0.18 || Math.abs(this.physics.vx) > 6)) {
        if (Math.random() < 0.45 + w.skidIntensity * 0.5) {
          const zSide = Math.random() < 0.5 ? 0.9 : -0.9;
          this.particles.spawnDust(
            w.worldX - 0.2,
            w.groundY + 0.08,
            zSide,
            -this.physics.vx * 0.25,
            0.4,
            0.35 + w.skidIntensity * 0.65
          );
        }
      }
      // Brake sparks on heavy braking at speed
      if (w.grounded && activeInput.brake > 0.4 && Math.abs(this.physics.vx) > 10 && Math.random() < 0.3) {
        this.particles.spawnFlameOrSpark(w.worldX, w.groundY + 0.15, 0.9, -this.physics.vx * 0.5, 2.2, true);
      }
    }

    this.exhaustTimer += dt;
    if (activeInput.throttle > 0.72 && this.physics.rpm > 4500 && this.exhaustTimer > 0.055) {
      this.exhaustTimer = 0;
      this.vehicleRig.getExhaustWorldPositions(this.scratchExhaust);
      for (const tip of this.scratchExhaust) {
        this.particles.spawnFlameOrSpark(
          tip.x,
          tip.y,
          tip.z,
          this.physics.vx - Math.cos(this.physics.angle) * 5.5,
          this.physics.vy - Math.sin(this.physics.angle) * 5.5,
          false
        );
      }
    }

    this.audio.updateContinuous(
      this.physics.rpm,
      activeInput.throttle,
      maxSkid,
      this.phase === 'playing'
    );

    const alpha = Math.min(1, this.accumulator / FIXED_DT);
    this.vehicleRig.sync(this.physics, alpha, activeInput.brake);
  }

  private updateCameraAndLights(dt: number): void {
    const vx = this.physics.vx;
    const vy = this.physics.vy;
    const speed = Math.hypot(vx, vy);
    const groundUnder = terrainHeightAt(this.physics.x);
    const altitude = Math.max(0, this.physics.y - groundUnder);

    const lookAhead = Math.max(-2, Math.min(7.5, vx * 0.28));
    const speedZoom = Math.min(6.5, speed * 0.22 + altitude * 0.65);

    let offsetX = -3.8 + lookAhead;
    let offsetY = 3.2 + altitude * 0.35;
    let offsetZ = 16.5 + speedZoom;
    let targetX = this.physics.x + lookAhead;
    let targetY = this.physics.y + 0.55;

    if (this.phase === 'title') {
      // Sweeping hero showcase camera angle in Title mode
      const sway = Math.sin(this.simTime * 0.45) * 1.8;
      offsetX = -5.2 + sway;
      offsetY = 2.9;
      offsetZ = 12.6;
      targetX = this.physics.x + 2.4;
      targetY = this.physics.y + 0.9;
    } else if (this.cameraMode === 'chase') {
      offsetX = -6.4 + lookAhead * 0.35;
      offsetY = 2.3 + altitude * 0.3;
      offsetZ = 10.6 + speedZoom * 0.65;
      targetX = this.physics.x + 2.2;
      targetY = this.physics.y + 0.45;
    } else if (this.cameraMode === 'side') {
      offsetX = lookAhead * 0.75;
      offsetY = 1.7 + altitude * 0.35;
      offsetZ = 19.5 + speedZoom;
      targetX = this.physics.x + lookAhead * 0.75;
      targetY = this.physics.y + 0.55;
    }

    const desiredX = this.physics.x + offsetX;
    const desiredY = this.physics.y + offsetY;
    const desiredZ = offsetZ;

    const damp = 1 - Math.exp(-6.5 * dt);
    this.camPos.x += (desiredX - this.camPos.x) * damp;
    this.camPos.y += (desiredY - this.camPos.y) * damp;
    this.camPos.z += (desiredZ - this.camPos.z) * damp;

    const tdamp = 1 - Math.exp(-9.0 * dt);
    this.camTarget.x += (targetX - this.camTarget.x) * tdamp;
    this.camTarget.y += (targetY - this.camTarget.y) * tdamp;

    // Trauma-squared impact shake
    this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 1.9);
    const shake = this.shakeTrauma * this.shakeTrauma;
    const sx = (Math.random() - 0.5) * shake * 0.75;
    const sy = (Math.random() - 0.5) * shake * 0.75;

    this.camera.position.set(this.camPos.x + sx, this.camPos.y + sy, this.camPos.z);
    this.camera.lookAt(this.camTarget.x, this.camTarget.y, 0);

    // Keep sky dome centered on camera
    this.skyMesh.position.copy(this.camera.position);
    this.skyUniforms.uTime.value = this.simTime;

    // Keep tight directional shadow frustum locked smoothly on vehicle
    const sunDir = this.skyUniforms.uSunDir.value;
    this.keyLight.position.set(
      this.physics.x + sunDir.x * 36 + 8,
      this.physics.y + Math.max(16, sunDir.y * 42),
      18
    );
    this.keyLight.target.position.set(this.physics.x + 2, this.physics.y, 0);
    this.keyLight.target.updateMatrixWorld();

    this.rimLight.position.set(this.physics.x - 16, this.physics.y + 10, -20);
  }

  private tick = (): void => {
    const now = performance.now();
    const rawDt = (now - this.lastTimestamp) / 1000;
    this.lastTimestamp = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);
    this.simTime += dt;
    this.lastComboAge += dt;

    if (rawDt > 0.0001) {
      const instFps = Math.min(240, 1 / rawDt);
      this.fpsSmooth += (instFps - this.fpsSmooth) * 0.1;
    }

    this.stepSimulation(dt);
    this.terrain.update(this.physics.x, this.simTime);
    this.updateCameraAndLights(dt);
    this.particles.update(dt, this.camera.position.x, this.camera.position.y);

    // Render frame
    if (this.isSoftwareGl || !this.composer) {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.composer.render();
    }

    // Update HUD at ~20Hz or immediately on phase change
    this.hudThrottle += dt;
    if (this.hudThrottle >= 0.05 || document.body.dataset.state !== this.phase) {
      this.hudThrottle = 0;
      const snap: TelemetrySnapshot = {
        phase: this.phase,
        gameOverReason: this.physics.gameOverReason,
        distance: this.physics.distance,
        bestDistance: this.bestDistance,
        speedKmh: Math.hypot(this.physics.vx, this.physics.vy) * 3.6,
        peakSpeedKmh: this.physics.peakSpeedKmh,
        rpm: this.physics.rpm,
        rpmNorm: Math.max(0, Math.min(1, (this.physics.rpm - 1100) / 6800)),
        fuel: (this.physics.fuel / this.physics.spec.fuelCapacity) * 100,
        coins: this.physics.coins,
        airTime: this.physics.airTime,
        bestAirTime: this.physics.bestAirTime,
        flips: this.physics.flips,
        lastComboText: this.lastComboText,
        lastComboAge: this.lastComboAge,
        autoplay: this.autoplayEnabled,
        autoRestart: this.autoRestartEnabled,
        aiState: this.aiStateLabel,
        biomeId: this.biomeId,
        vehicleId: this.vehicleId,
        cameraMode: this.cameraMode,
        graphicsPreset: this.graphicsPreset,
        resolutionScale: this.resolutionScale,
        fps: this.fpsSmooth,
        renderWidth: this.renderer.domElement.width,
        renderHeight: this.renderer.domElement.height,
        muted: this.audio.muted,
      };
      this.hud.update(snap);
    }

    this.scheduleNextTick();
  };

  private scheduleNextTick(): void {
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(cb, 80);
    }
  }

  public dispose(): void {
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.audio.dispose();
    this.renderer.dispose();
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new ApexRidgeApp(appRoot);
}
