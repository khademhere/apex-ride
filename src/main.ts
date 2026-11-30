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
  LookAheadSample,
  ResolutionScale,
  TelemetrySnapshot,
  TimeOfDayMode,
  UpgradeStatKey,
  VehicleId,
  WeatherMode,
} from './types';
import { ProceduralTextureLibrary } from './textures';
import { TerrainManager, terrainHeightAt } from './terrain';
import { FIXED_DT, VehiclePhysics } from './physics';
import { PredictiveAutoplay } from './autoplay';
import { VehicleRig } from './vehicleMesh';
import { ParticleSystem } from './particles';
import { ProceduralAudioEngine } from './audio';
import { GameHud } from './hud';
import { TireTrackSystem } from './tireTracks';
import { WeatherSystem } from './weather';
import { PhotoModeController } from './photoMode';
import { GarageStore } from './garage';
import {
  DirectorController,
  TimeOfDayLightingState,
  computeTimeOfDayLighting,
} from './director';
import { GhostController } from './ghost';
import { ProTelemetryHud, buildProTelemetryFrame } from './telemetry';
import { LiveStateSnapshot, ReplayController, ReplayFrame } from './replay';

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

    // Subtle stars at dusk & night (smooth fade via uIsNight 0..1)
    float starVis = smoothstep(0.22, 0.88, uIsNight);
    if (starVis > 0.01 && dir.y > 0.05) {
      vec2 starUv = floor(dir.xz / (dir.y + 0.35) * 140.0);
      float starVal = hash(starUv);
      if (starVal > 0.994) {
        float twinkle = 0.65 + 0.35 * sin(uTime * 2.5 + starVal * 60.0);
        sky += vec3(0.85, 0.92, 1.0) * twinkle * starVis * smoothstep(0.05, 0.35, dir.y);
      }
    }

    // Animated procedural Aurora Borealis curtains for Glacial Aurora Pass (smooth intensity via uAurora)
    if (uAurora > 0.01 && dir.y > 0.02) {
      vec2 p = dir.xz / (dir.y + 0.28);
      float wave1 = sin(p.x * 2.6 + uTime * 0.25 + noise(p * 1.8) * 3.0);
      float wave2 = cos(p.x * 4.2 - uTime * 0.18 + p.y * 1.4);
      float curtain = smoothstep(0.25, 0.95, 0.5 + 0.5 * wave1) * smoothstep(0.0, 0.7, 0.5 + 0.5 * wave2);
      float vertFade = smoothstep(0.02, 0.22, dir.y) * smoothstep(0.85, 0.25, dir.y);
      vec3 auroraCol = mix(vec3(0.08, 0.95, 0.62), vec3(0.45, 0.28, 0.95), smoothstep(-0.5, 0.8, sin(p.x + uTime * 0.15)));
      sky += auroraCol * curtain * vertFade * 0.9 * uAurora;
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
  private readonly tireTracks: TireTrackSystem;
  private readonly weather: WeatherSystem;
  private readonly physics: VehiclePhysics;
  private readonly autoplayAI: PredictiveAutoplay;
  private readonly vehicleRig: VehicleRig;
  private readonly particles: ParticleSystem;
  private readonly audio: ProceduralAudioEngine;
  private readonly hud: GameHud;
  private readonly photoMode: PhotoModeController;
  private readonly garage: GarageStore;
  private readonly director = new DirectorController();
  private readonly ghost: GhostController;
  private readonly proTelemetry: ProTelemetryHud;
  private readonly replay: ReplayController;

  private phase: GamePhase = 'title';
  private biomeId: BiomeId = 'alpine';
  private vehicleId: VehicleId = 'trophy';
  private cameraMode: CameraMode = 'action';
  private graphicsPreset: GraphicsPreset = 'ultra';
  private resolutionScale: ResolutionScale = 1.0;
  private timeOfDayMode: TimeOfDayMode = 'dynamic';
  private timeOfDayState!: TimeOfDayLightingState;
  private timeOfDayElapsed = 0;

  private autoplayEnabled = false;
  private autoRestartEnabled = true;
  private slowMoEnabled = true;
  private slowMoActive = false;
  private garageOpen = false;
  private proTelemetryOpen = false;
  private aiStateLabel: AIStateLabel = 'MANUAL';
  private runElapsed = 0;
  private lastBrakeInput = 0;
  private readonly lookAheadScratch: LookAheadSample[] = [];
  private replaySavedFov = 48;

  private lastComboText = '';
  private lastComboAge = 99;
  private gameOverTimer = 0;

  private readonly keysHeld = new Set<string>();
  private pedalGasHeld = false;
  private pedalBrakeHeld = false;
  private pedalNitroHeld = false;

  private accumulator = 0;
  private lastTimestamp = performance.now();
  private simTime = 0;
  private fpsSmooth = 60;
  private frameId = 0;
  private hudThrottle = 0;

  // Camera state, FOV surge, bloom baseline & trauma shake
  private camPos = new THREE.Vector3(-4, 4, 17);
  private camTarget = new THREE.Vector3(3, 1.5, 0);
  private baseFov = 48;
  private currentFov = 48;
  private baseBloomStrength = 0.36;
  private nitroBloomBoost = 0;
  private shakeTrauma = 0;
  private readonly scratchExhaust: THREE.Vector3[] = [];
  private exhaustTimer = 0;

  // Throttled PMREM guard
  private pmremEnvTex: THREE.Texture | null = null;
  private envBakeCooldown = 5.5;
  private lastEnvBrightness = 0.85;

  constructor(rootEl: HTMLElement) {
    this.isSoftwareGl = detectSoftwareWebGL();
    this.garage = new GarageStore();
    this.vehicleId = this.garage.getSelectedVehicle();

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

    // Procedural Studio + Sky Environment Reflections via PMREMGenerator (baked once at boot)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.pmremEnvTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = this.pmremEnvTex;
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

    this.weather = new WeatherSystem(this.renderer, this.isSoftwareGl, this.biomeId);
    this.scene.add(this.weather.root);

    this.tireTracks = new TireTrackSystem(this.renderer, this.isSoftwareGl, this.biomeId);
    this.scene.add(this.tireTracks.root);

    this.physics = new VehiclePhysics(
      this.vehicleId,
      this.garage.getMultipliers(this.vehicleId)
    );
    this.autoplayAI = new PredictiveAutoplay();
    this.vehicleRig = new VehicleRig(this.textures.vehicle, this.vehicleId);
    this.scene.add(this.vehicleRig.root);

    this.ghost = new GhostController(this.textures.vehicle);
    this.scene.add(this.ghost.root);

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

    // HUD, Pro Telemetry, Action Replay & 360° Photo Mode
    this.proTelemetry = new ProTelemetryHud(rootEl);

    this.replay = new ReplayController(rootEl, {
      onOpenPhotoMode: () => this.togglePhotoMode(true),
      onExitReplay: () => this.exitReplay(),
      onStateChange: () => this.pushHudSnapshot(),
    });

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
      onToggleSlowMo: () => {
        this.slowMoEnabled = !this.slowMoEnabled;
        this.pushHudSnapshot();
      },
      onCycleCamera: () => this.cycleCamera(),
      onToggleWeather: () => this.toggleWeather(),
      onTogglePhotoMode: () => this.togglePhotoMode(),
      onToggleGarage: (force) => this.toggleGarage(force),
      onToggleGhost: () => this.toggleGhost(),
      onToggleTelemetry: () => this.toggleProTelemetry(),
      onEnterReplay: (fromGameOver) => this.enterReplay(fromGameOver),
      onToggleMute: () => this.toggleMute(),
      onSelectVehicle: (id) => this.selectVehicle(id),
      onSelectBiome: (id) => this.selectBiome(id),
      onSelectPreset: (p) => this.applyGraphicsSettings(p, this.resolutionScale),
      onSelectScale: (s) => this.applyGraphicsSettings(this.graphicsPreset, s),
      onSelectTimeOfDay: (mode) => this.selectTimeOfDay(mode),
      onPurchaseUpgrade: (vid, stat) => this.purchaseUpgrade(vid, stat),
      onResetSave: () => this.resetGarageSave(),
      onPedalChange: (pedal, pressed) => {
        this.audio.unlock();
        if (pedal === 'gas') this.pedalGasHeld = pressed;
        else if (pedal === 'brake') this.pedalBrakeHeld = pressed;
        else this.pedalNitroHeld = pressed;
      },
    });

    this.photoMode = new PhotoModeController(rootEl, {
      camera: this.camera,
      renderer: this.renderer,
      scene: this.scene,
      composer: this.composer,
      bloomPass: this.bloomPass,
      isSoftwareGl: this.isSoftwareGl,
      onExit: () => this.togglePhotoMode(false),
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

      if (code === 'KeyP') {
        if (this.phase === 'playing' || this.replay.active || this.photoMode.active) {
          e.preventDefault();
          this.togglePhotoMode();
          return;
        }
      }

      if (code === 'KeyH') {
        if (this.photoMode.active) {
          e.preventDefault();
          this.photoMode.toggleUiHidden();
          return;
        }
      }

      if (code === 'KeyV') {
        if (!this.photoMode.active && !this.garageOpen && (this.phase === 'playing' || this.phase === 'gameover')) {
          e.preventDefault();
          if (this.replay.active) {
            this.exitReplay();
          } else {
            this.enterReplay(this.phase === 'gameover');
          }
          return;
        }
      }

      if (code === 'KeyT') {
        if (this.phase === 'playing' && !this.photoMode.active && !this.replay.active && !this.garageOpen) {
          e.preventDefault();
          this.toggleProTelemetry();
          return;
        }
      }

      if (code === 'KeyG') {
        if (this.phase === 'playing' && !this.photoMode.active && !this.replay.active) {
          e.preventDefault();
          this.toggleGarage();
          return;
        }
      }

      if (code === 'Escape') {
        if (this.photoMode.active) {
          e.preventDefault();
          this.togglePhotoMode(false);
          return;
        }
        if (this.replay.active) {
          e.preventDefault();
          this.exitReplay();
          return;
        }
        if (this.garageOpen) {
          e.preventDefault();
          this.toggleGarage(false);
          return;
        }
        if (this.phase === 'playing' || this.phase === 'paused') {
          e.preventDefault();
          this.togglePause();
          return;
        }
      }

      if (this.replay.active && !this.photoMode.active) {
        if (code === 'Space') {
          e.preventDefault();
          this.replay.togglePlayPause();
        }
        return;
      }

      if (this.photoMode.active || this.garageOpen) {
        return;
      }

      if (code === 'Space' && this.phase === 'playing') {
        e.preventDefault();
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
      this.pedalNitroHeld = false;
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
      this.baseBloomStrength = preset === 'cinema' ? 0.42 : preset === 'ultra' ? 0.36 : 0.24;
      if (!this.photoMode.active) {
        this.bloomPass.strength = this.baseBloomStrength + this.nitroBloomBoost;
      }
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

    this.tireTracks?.setPreset(preset);
    this.weather?.setPreset(preset);
  }

  private updateTimeOfDayLighting(dt: number, advanceCycle: boolean): void {
    if (advanceCycle && this.timeOfDayMode === 'dynamic') {
      this.timeOfDayElapsed += dt;
    }
    const tod = computeTimeOfDayLighting(this.biomeId, this.timeOfDayMode, this.timeOfDayElapsed);
    this.timeOfDayState = tod;

    this.skyUniforms.uZenith.value.set(tod.skyZenith);
    this.skyUniforms.uHorizon.value.set(tod.skyHorizon);
    this.skyUniforms.uSunColor.value.set(tod.sunColor);
    this.skyUniforms.uAurora.value = tod.auroraStrength;
    this.skyUniforms.uIsNight.value = tod.nightFactor;

    const elev = tod.sunElevation * Math.PI * 0.5;
    const azim = tod.sunAzimuth * Math.PI;
    this.skyUniforms.uSunDir.value
      .set(Math.sin(azim) * Math.cos(elev), Math.sin(elev), -Math.cos(azim) * Math.cos(elev))
      .normalize();

    this.fog.color.set(tod.fogColor);
    this.fog.density = tod.fogDensity;

    this.keyLight.color.set(tod.keyLightColor);
    this.keyLight.intensity = tod.keyLightIntensity;
    this.hemiLight.color.set(tod.hemiSkyColor);
    this.hemiLight.groundColor.set(tod.hemiGroundColor);
    this.hemiLight.intensity = tod.hemiIntensity;
    this.rimLight.color.set(tod.rimLightColor);
    this.rimLight.intensity = tod.rimLightIntensity;

    this.vehicleRig.setNightBeamStrength(tod.nightFactor);

    // Performance-guarded PMREM reflection update (GPU only, at most once every 5.5s on big brightness shifts)
    if (!this.isSoftwareGl) {
      this.envBakeCooldown = Math.max(0, this.envBakeCooldown - dt);
      if (this.envBakeCooldown <= 0 && Math.abs(tod.brightness - this.lastEnvBrightness) > 0.34) {
        this.envBakeCooldown = 5.5;
        this.lastEnvBrightness = tod.brightness;
        const envScene = new THREE.Scene();
        envScene.background = new THREE.Color(tod.skyHorizon).lerp(
          new THREE.Color(tod.skyZenith),
          0.45
        );
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        const nextEnv = pmrem.fromScene(envScene, 0.06).texture;
        pmrem.dispose();
        this.pmremEnvTex?.dispose();
        this.pmremEnvTex = nextEnv;
        this.scene.environment = nextEnv;
      }
    }
  }

  private applyBiome(biomeId: BiomeId): void {
    this.biomeId = biomeId;
    this.terrain.setBiome(biomeId);
    this.tireTracks.setBiome(biomeId);
    this.weather.setBiome(biomeId);
    this.particles.setBiome(biomeId);
    this.replay.buffer.reset();
    this.ghost.loadBiomeGhost(biomeId);
    this.updateTimeOfDayLighting(0, false);
  }

  private selectTimeOfDay(mode: TimeOfDayMode): void {
    this.timeOfDayMode = mode;
    this.updateTimeOfDayLighting(0, false);
    this.pushHudSnapshot();
  }

  private selectVehicle(id: VehicleId): void {
    this.vehicleId = id;
    this.garage.setSelectedVehicle(id);
    this.vehicleRig.setVehicle(id);
    this.vehicleRig.setNightBeamStrength(this.timeOfDayState?.nightFactor ?? 0);
    this.physics.switchVehicleKeepRun(id, this.garage.getMultipliers(id));
    this.autoplayAI.reset();
    this.pushHudSnapshot();
  }

  private purchaseUpgrade(vehicleId: VehicleId, stat: UpgradeStatKey): void {
    const res = this.garage.purchaseUpgrade(vehicleId, stat);
    if (res.ok) {
      this.audio.unlock();
      this.audio.playCoin();
      if (vehicleId === this.vehicleId) {
        this.physics.setUpgrades(this.garage.getMultipliers(vehicleId));
      }
      this.pushHudSnapshot();
    }
  }

  private resetGarageSave(): void {
    this.garage.resetSave();
    this.vehicleId = this.garage.getSelectedVehicle();
    this.vehicleRig.setVehicle(this.vehicleId);
    this.vehicleRig.setNightBeamStrength(this.timeOfDayState?.nightFactor ?? 0);
    this.physics.setUpgrades(this.garage.getMultipliers(this.vehicleId));
    this.pushHudSnapshot();
  }

  private selectBiome(id: BiomeId): void {
    if (this.phase === 'playing') {
      this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance);
    }
    this.applyBiome(id);
    this.ghost.startNewRun(id);
    this.pushHudSnapshot();
  }

  private startGame(withAutoplay: boolean): void {
    this.autoplayEnabled = withAutoplay;
    this.restartRun();
  }

  private restartRun(): void {
    if (this.photoMode.active) {
      this.togglePhotoMode(false);
    }
    if (this.replay.active) {
      this.replay.exit();
    }
    if (this.phase === 'playing' || this.phase === 'gameover') {
      this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance);
    }
    this.garageOpen = false;
    this.keysHeld.clear();
    this.pedalGasHeld = false;
    this.pedalBrakeHeld = false;
    this.pedalNitroHeld = false;
    this.physics.setUpgrades(this.garage.getMultipliers(this.vehicleId));
    this.physics.reset(this.vehicleId);
    this.autoplayAI.reset();
    this.director.reset();
    this.slowMoActive = false;
    this.runElapsed = 0;
    this.lastBrakeInput = 0;
    this.replay.buffer.reset();
    this.proTelemetry.resetHistory();
    this.ghost.startNewRun(this.biomeId);
    this.terrain.resetCollectibles();
    this.terrain.update(0, this.simTime);
    this.tireTracks.reset();
    this.weather.reset();
    this.lastComboText = '';
    this.lastComboAge = 99;
    this.gameOverTimer = 0;
    this.shakeTrauma = 0;
    this.setPhase('playing');
    this.pushHudSnapshot();
  }

  private returnToTitle(): void {
    if (this.photoMode.active) {
      this.togglePhotoMode(false);
    }
    if (this.replay.active) {
      this.replay.exit();
    }
    if (this.phase === 'playing' || this.phase === 'gameover') {
      this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance);
    }
    this.garageOpen = false;
    this.autoplayEnabled = false;
    this.physics.setUpgrades(this.garage.getMultipliers(this.vehicleId));
    this.physics.reset(this.vehicleId);
    this.autoplayAI.reset();
    this.director.reset();
    this.slowMoActive = false;
    this.runElapsed = 0;
    this.lastBrakeInput = 0;
    this.replay.buffer.reset();
    this.proTelemetry.resetHistory();
    this.ghost.startNewRun(this.biomeId);
    this.terrain.resetCollectibles();
    this.tireTracks.reset();
    this.weather.reset();
    this.setPhase('title');
  }

  private togglePause(): void {
    if (this.photoMode.active) {
      this.togglePhotoMode(false);
      return;
    }
    if (this.garageOpen) {
      this.toggleGarage(false);
      return;
    }
    if (this.phase === 'playing') {
      this.setPhase('paused');
    } else if (this.phase === 'paused') {
      this.setPhase('playing');
    }
  }

  private toggleGarage(force?: boolean): void {
    const next = force !== undefined ? force : !this.garageOpen;
    if (next === this.garageOpen) return;
    if (next && this.phase !== 'playing') return;

    this.garageOpen = next;
    this.keysHeld.clear();
    this.pedalGasHeld = false;
    this.pedalBrakeHeld = false;
    this.pedalNitroHeld = false;

    if (next) {
      this.hud.toggleDrawer(false);
      this.audio.setPaused(true);
    } else {
      // Immediately apply updated physics multipliers on close without reloading
      this.physics.setUpgrades(this.garage.getMultipliers(this.vehicleId));
      this.accumulator = 0;
      this.lastTimestamp = performance.now();
      this.audio.setPaused(this.phase === 'paused' || this.phase === 'gameover');
    }
    this.pushHudSnapshot();
  }

  private setPhase(next: GamePhase): void {
    this.phase = next;
    document.body.dataset.state = next;
    this.audio.setPaused(
      next === 'paused' || next === 'gameover' || this.photoMode.active || this.garageOpen
    );
    if (next !== 'playing') {
      this.garageOpen = false;
      this.hud.toggleDrawer(false);
    }
  }

  private toggleAutoplay(): void {
    this.autoplayEnabled = !this.autoplayEnabled;
    this.autoplayAI.reset();
  }

  private cycleCamera(): void {
    const order: CameraMode[] = ['action', 'chase', 'side', 'director'];
    const idx = order.indexOf(this.cameraMode);
    this.cameraMode = order[(idx + 1) % order.length];
    if (this.cameraMode === 'director') {
      this.director.reset();
      this.slowMoEnabled = true;
    }
    this.pushHudSnapshot();
  }

  private toggleWeather(): void {
    const next: WeatherMode = this.weather.getWeatherMode() === 'dynamic' ? 'clear' : 'dynamic';
    this.weather.setWeatherMode(next);
    this.pushHudSnapshot();
  }

  private toggleGhost(): void {
    this.ghost.setEnabled(!this.ghost.enabled, this.biomeId);
    this.pushHudSnapshot();
  }

  private toggleProTelemetry(): void {
    this.proTelemetryOpen = !this.proTelemetryOpen;
    this.proTelemetry.setVisible(this.proTelemetryOpen);
    this.pushHudSnapshot();
  }

  private enterReplay(fromGameOver: boolean): void {
    if (this.replay.active || !this.replay.canEnter()) return;
    if (this.photoMode.active) {
      this.photoMode.exit();
    }
    this.garageOpen = false;
    this.hud.toggleDrawer(false);
    this.keysHeld.clear();
    this.pedalGasHeld = false;
    this.pedalBrakeHeld = false;
    this.pedalNitroHeld = false;
    this.audio.setPaused(true);

    const liveSnapshot: LiveStateSnapshot = {
      x: this.physics.x,
      y: this.physics.y,
      angle: this.physics.angle,
      wheelOffsets: this.physics.wheels.map((w) => w.compression),
      wheelSpins: this.physics.wheels.map((w) => w.spinAngle),
      camPos: this.camPos.clone(),
      camTarget: this.camTarget.clone(),
      camFov: this.currentFov,
      nightFactor: this.timeOfDayState?.nightFactor ?? 0,
    };

    if (this.replay.enter(liveSnapshot, fromGameOver)) {
      this.pushHudSnapshot();
    }
  }

  private exitReplay(): void {
    if (!this.replay.active) return;
    if (this.photoMode.active) {
      this.photoMode.exit();
    }
    const live = this.replay.exit();
    if (live) {
      this.vehicleRig.syncPose(
        live.x,
        live.y,
        live.angle,
        live.wheelOffsets,
        live.wheelSpins,
        0,
        true
      );
      this.vehicleRig.setNightBeamStrength(live.nightFactor);
      this.camPos.copy(live.camPos);
      this.camTarget.copy(live.camTarget);
      this.currentFov = live.camFov;
      this.camera.position.copy(live.camPos);
      this.camera.lookAt(live.camTarget);
      this.camera.fov = live.camFov;
      this.camera.updateProjectionMatrix();
      this.terrain.update(live.x, this.simTime);
      this.ghost.updatePlayback(
        live.x,
        live.y,
        this.runElapsed,
        this.simTime,
        this.phase === 'playing'
      );
    }
    this.accumulator = 0;
    this.lastTimestamp = performance.now();
    this.audio.setPaused(this.phase === 'paused' || this.phase === 'gameover' || this.garageOpen);
    this.pushHudSnapshot();
  }

  private togglePhotoMode(force?: boolean): void {
    const next = force !== undefined ? force : !this.photoMode.active;
    if (next === this.photoMode.active) return;

    if (next) {
      if (this.phase !== 'playing' && !this.replay.active) return;
      this.garageOpen = false;
      this.keysHeld.clear();
      this.pedalGasHeld = false;
      this.pedalBrakeHeld = false;
      this.pedalNitroHeld = false;
      this.hud.toggleDrawer(false);
      this.shakeTrauma = 0;
      this.audio.setPaused(true);

      if (this.replay.active) {
        this.replay.playing = false;
        this.replay.showBar(false);
        const f = this.replay.sampleCurrent();
        this.replaySavedFov = this.camera.fov;
        this.photoMode.enter(
          f.chassisX,
          f.chassisY,
          new THREE.Vector3(f.camTargetX, f.camTargetY, f.camTargetZ)
        );
      } else {
        this.camera.fov = this.baseFov;
        this.camera.updateProjectionMatrix();
        this.photoMode.enter(this.physics.x, this.physics.y, this.camTarget);
      }
    } else {
      const restored = this.photoMode.exit();
      this.camPos.copy(restored.pos);
      this.camTarget.copy(restored.target);
      if (this.replay.active) {
        this.camera.fov = this.replaySavedFov;
        this.camera.updateProjectionMatrix();
        this.replay.showBar(true);
      } else {
        this.currentFov = this.baseFov;
        this.camera.fov = this.baseFov;
        this.camera.updateProjectionMatrix();
        this.accumulator = 0;
        this.lastTimestamp = performance.now();
        this.audio.setPaused(this.phase === 'paused' || this.phase === 'gameover');
      }
    }
    this.pushHudSnapshot();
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

    const nitro =
      this.pedalNitroHeld ||
      this.keysHeld.has('ShiftLeft') ||
      this.keysHeld.has('ShiftRight') ||
      this.keysHeld.has('Space');

    let lean = 0;
    if (this.keysHeld.has('KeyQ')) lean += 1;
    if (this.keysHeld.has('KeyE')) lean -= 1;

    this.hud.setPedalVisual(gas, brake, nitro);

    return {
      throttle: gas ? 1 : 0,
      brake: brake ? 1 : 0,
      lean,
      nitro,
    };
  }

  private stepSimulation(dt: number): void {
    if (this.phase === 'paused' || this.garageOpen) {
      this.audio.updateContinuous(1100, 0, 0, false, false);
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

      const prevRunCoins = this.physics.coins;
      const events = this.physics.step(activeInput, nearby, FIXED_DT);

      if (isTitleDemo && (this.physics.wrecked || this.physics.fuel < 15)) {
        // Keep title showcase endlessly alive
        this.physics.fuel = this.physics.getEffectiveFuelCapacity();
        if (this.physics.wrecked) {
          this.physics.reset(this.vehicleId);
          this.terrain.resetCollectibles();
        }
      }

      if (!isTitleDemo) {
        this.runElapsed += FIXED_DT;
        this.ghost.recordStep(this.physics, FIXED_DT);

        const gainedCoins = this.physics.coins - prevRunCoins;
        if (gainedCoins > 0) {
          this.garage.addCoins(gainedCoins);
        }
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
        this.garage.recordBestDistance(this.biomeId, this.physics.distance);

        if (this.physics.gameOverReason !== null) {
          this.ghost.finalizeRun(this.biomeId, this.vehicleId, this.physics.distance);
          this.setPhase('gameover');
          break;
        }
      }
    }
    this.lastBrakeInput = activeInput.brake;

    if (useAI) {
      this.hud.setPedalVisual(
        activeInput.throttle > 0.15,
        activeInput.brake > 0.15,
        this.physics.nitroActive
      );
    }

    // Spawn dust plumes & exhaust flames scaled to wheel slip, throttle & Nitro boost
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

    const nitroActive = this.physics.nitroActive;
    const exhaustInterval = nitroActive ? 0.028 : 0.055;
    this.exhaustTimer += dt;
    if (
      (nitroActive || (activeInput.throttle > 0.72 && this.physics.rpm > 4500)) &&
      this.exhaustTimer > exhaustInterval
    ) {
      this.exhaustTimer = 0;
      this.vehicleRig.getExhaustWorldPositions(this.scratchExhaust);
      for (const tip of this.scratchExhaust) {
        this.particles.spawnFlameOrSpark(
          tip.x,
          tip.y,
          tip.z,
          this.physics.vx - Math.cos(this.physics.angle) * (nitroActive ? 10.5 : 5.5),
          this.physics.vy - Math.sin(this.physics.angle) * (nitroActive ? 10.5 : 5.5),
          false,
          nitroActive
        );
        if (nitroActive && Math.random() < 0.35) {
          this.particles.spawnFlameOrSpark(
            tip.x,
            tip.y,
            tip.z,
            this.physics.vx - Math.cos(this.physics.angle) * 12.5,
            this.physics.vy - Math.sin(this.physics.angle) * 12.5,
            true,
            true
          );
        }
      }
    }

    this.audio.updateContinuous(
      this.physics.rpm,
      activeInput.throttle,
      maxSkid,
      this.phase === 'playing' && !this.garageOpen,
      nitroActive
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

    let desiredX = this.physics.x - 3.8 + lookAhead;
    let desiredY = this.physics.y + 3.2 + altitude * 0.35;
    let desiredZ = 16.5 + speedZoom;
    let targetX = this.physics.x + lookAhead;
    let targetY = this.physics.y + 0.55;
    let directorFovBias = 0;
    let camPosRate = 6.5;

    if (this.phase === 'title') {
      const sway = Math.sin(this.simTime * 0.45) * 1.8;
      desiredX = this.physics.x - 5.2 + sway;
      desiredY = this.physics.y + 2.9;
      desiredZ = 12.6;
      targetX = this.physics.x + 2.4;
      targetY = this.physics.y + 0.9;
    } else if (this.cameraMode === 'director') {
      const dirPose = this.director.updateCamera(this.physics, dt);
      desiredX = dirPose.desiredPos.x;
      desiredY = dirPose.desiredPos.y;
      desiredZ = dirPose.desiredPos.z;
      targetX = dirPose.desiredTarget.x;
      targetY = dirPose.desiredTarget.y;
      directorFovBias = dirPose.fovBias;
      camPosRate = 3.4; // Silky smooth gliding between curated angles, never hard-cut
    } else if (this.cameraMode === 'chase') {
      desiredX = this.physics.x - 6.4 + lookAhead * 0.35;
      desiredY = this.physics.y + 2.3 + altitude * 0.3;
      desiredZ = 10.6 + speedZoom * 0.65;
      targetX = this.physics.x + 2.2;
      targetY = this.physics.y + 0.45;
    } else if (this.cameraMode === 'side') {
      desiredX = this.physics.x + lookAhead * 0.75;
      desiredY = this.physics.y + 1.7 + altitude * 0.35;
      desiredZ = 19.5 + speedZoom;
      targetX = this.physics.x + lookAhead * 0.75;
      targetY = this.physics.y + 0.55;
    }

    const damp = 1 - Math.exp(-camPosRate * dt);
    this.camPos.x += (desiredX - this.camPos.x) * damp;
    this.camPos.y += (desiredY - this.camPos.y) * damp;
    this.camPos.z += (desiredZ - this.camPos.z) * damp;

    // Terrain floor safety check so camera glide never dips below slope
    const camFloor = terrainHeightAt(this.camPos.x) + 0.85;
    if (this.camPos.y < camFloor) {
      this.camPos.y = camFloor;
    }

    const tdamp = 1 - Math.exp(-9.0 * dt);
    this.camTarget.x += (targetX - this.camTarget.x) * tdamp;
    this.camTarget.y += (targetY - this.camTarget.y) * tdamp;

    // Smooth Nitro FOV kick (+6.2 deg) & bloom surge
    const nitroFovKick = this.physics.nitroActive ? 6.2 : 0;
    const targetFov = this.baseFov + nitroFovKick + directorFovBias;
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-7.5 * dt));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    const targetBloomBoost = this.physics.nitroActive ? 0.24 : 0;
    this.nitroBloomBoost += (targetBloomBoost - this.nitroBloomBoost) * (1 - Math.exp(-8 * dt));
    if (this.bloomPass && !this.photoMode.active) {
      this.bloomPass.strength = this.baseBloomStrength + this.nitroBloomBoost;
    }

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

  private pushHudSnapshot(): void {
    const fuelCap = this.physics.getEffectiveFuelCapacity();
    const snap: TelemetrySnapshot = {
      phase: this.phase,
      gameOverReason: this.physics.gameOverReason,
      distance: this.physics.distance,
      bestDistance: this.garage.getBestDistance(this.biomeId),
      speedKmh: Math.hypot(this.physics.vx, this.physics.vy) * 3.6,
      peakSpeedKmh: this.physics.peakSpeedKmh,
      rpm: this.physics.rpm,
      rpmNorm: Math.max(0, Math.min(1, (this.physics.rpm - 1100) / 7100)),
      fuel: fuelCap > 0 ? (this.physics.fuel / fuelCap) * 100 : 0,
      nitro: this.physics.getNitroNorm(),
      nitroActive: this.physics.nitroActive,
      coins: this.garage.getCoins(),
      runCoins: this.physics.coins,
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
      weatherMode: this.weather.getWeatherMode(),
      timeOfDayMode: this.timeOfDayMode,
      timeOfDayLabel: this.timeOfDayState?.label ?? 'Golden Hour',
      slowMoEnabled: this.slowMoEnabled,
      slowMoActive: this.slowMoActive,
      directorShotName: this.director.getCurrentShotName(),
      garageOpen: this.garageOpen,
      photoMode: this.photoMode.active,
      fps: this.fpsSmooth,
      renderWidth: this.renderer.domElement.width,
      renderHeight: this.renderer.domElement.height,
      muted: this.audio.muted,
      ghostEnabled: this.ghost.enabled,
      ghostActive: this.ghost.currentActive,
      ghostDeltaMeters: this.ghost.currentDeltaMeters,
      ghostRecordDistance: this.ghost.getRecordDistance(),
      proTelemetryOpen: this.proTelemetryOpen,
      replayActive: this.replay.active,
      replayPlaying: this.replay.playing,
      replaySpeed: this.replay.speed,
      replayOffsetSec: this.replay.offsetSec,
      replayMinOffsetSec: this.replay.buffer.getMinOffsetSec(),
      replayCameraMode: this.replay.cameraMode,
      replayFromGameOver: this.replay.openedFromGameOver,
    };
    this.hud.update(snap, this.garage.getSnapshot());
  }

  private applyReplayFrameToScene(f: ReplayFrame, applyCamera: boolean): void {
    this.vehicleRig.syncPose(
      f.chassisX,
      f.chassisY,
      f.chassisRot,
      f.wheelOffsets,
      f.wheelSpins,
      f.brakeGlow,
      true
    );
    this.vehicleRig.setNightBeamStrength(f.headlightIntensity);
    this.ghost.applyReplayPose(
      f.hasGhost,
      f.ghostX,
      f.ghostY,
      f.ghostRot,
      f.ghostWheelOffsets,
      f.ghostWheelSpin,
      f.ghostBoost,
      f.chassisX,
      f.chassisY,
      this.simTime
    );
    this.terrain.update(f.chassisX, f.t);
    this.weather.update(this.physics, 0, f.t, this.camera.position.x, this.camera.position.y, true);
    this.particles.update(0, this.camera.position.x, this.camera.position.y);

    if (applyCamera) {
      const gy = terrainHeightAt(f.chassisX);
      if (this.replay.cameraMode === 'recorded') {
        this.camera.position.set(f.camPosX, f.camPosY, f.camPosZ);
        this.camera.lookAt(f.camTargetX, f.camTargetY, f.camTargetZ);
        if (Math.abs(this.camera.fov - f.camFov) > 0.02) {
          this.camera.fov = f.camFov;
          this.camera.updateProjectionMatrix();
        }
      } else if (this.replay.cameraMode === 'action') {
        this.camera.position.set(f.chassisX - 2.2, Math.max(gy + 1.0, f.chassisY + 3.4), 17.2);
        this.camera.lookAt(f.chassisX + 2.2, f.chassisY + 0.5, 0);
      } else if (this.replay.cameraMode === 'chase') {
        this.camera.position.set(f.chassisX - 5.8, Math.max(gy + 0.9, f.chassisY + 2.0), 10.2);
        this.camera.lookAt(f.chassisX + 1.8, f.chassisY + 0.45, 0);
      } else {
        const ang = (f.t * 0.65) % (Math.PI * 2);
        const dx = Math.cos(ang) * 7.5;
        const dz = 8.5 + Math.sin(ang) * 3.8;
        const cy = Math.max(gy + 1.15, f.chassisY + 2.4 + Math.sin(f.t * 0.9) * 0.8);
        this.camera.position.set(f.chassisX + dx, cy, dz);
        this.camera.lookAt(f.chassisX + 0.6, f.chassisY + 0.45, 0);
      }
    }

    this.skyMesh.position.copy(this.camera.position);
    const sunDir = this.skyUniforms.uSunDir.value;
    this.keyLight.position.set(
      f.chassisX + sunDir.x * 36 + 8,
      f.chassisY + Math.max(16, sunDir.y * 42),
      18
    );
    this.keyLight.target.position.set(f.chassisX + 2, f.chassisY, 0);
    this.keyLight.target.updateMatrixWorld();
    this.rimLight.position.set(f.chassisX - 16, f.chassisY + 10, -20);
  }

  private tick = (): void => {
    const now = performance.now();
    const rawDt = (now - this.lastTimestamp) / 1000;
    this.lastTimestamp = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    if (rawDt > 0.0001) {
      const instFps = Math.min(240, 1 / rawDt);
      this.fpsSmooth += (instFps - this.fpsSmooth) * 0.1;
    }

    if (this.photoMode.active) {
      // Exact freeze: keep physics, wheels, particles, slow-mo, and AI frozen while allowing smooth 360° orbit
      this.shakeTrauma = 0;
      this.slowMoActive = false;
      this.photoMode.update();
      this.proTelemetry.update(null, 0, this.resolutionScale, false);

      if (this.replay.active) {
        this.applyReplayFrameToScene(this.replay.sampleCurrent(), false);
      } else {
        this.skyMesh.position.copy(this.camera.position);
        this.weather.update(
          this.physics,
          0,
          this.simTime,
          this.camera.position.x,
          this.camera.position.y,
          true
        );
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
    } else if (this.replay.active) {
      this.shakeTrauma = 0;
      this.slowMoActive = false;
      this.proTelemetry.update(null, 0, this.resolutionScale, false);
      const f = this.replay.step(dt);
      this.applyReplayFrameToScene(f, true);
    } else {
      const worldPaused = this.phase === 'paused' || this.garageOpen;
      const slowMo =
        !worldPaused && this.phase === 'playing'
          ? this.director.updateSlowMo(this.slowMoEnabled, this.physics, dt)
          : { timeScale: 1.0, active: false };
      this.slowMoActive = slowMo.active;
      const simDt = worldPaused ? 0 : dt * slowMo.timeScale;

      this.simTime += simDt;
      this.lastComboAge += simDt;

      this.updateTimeOfDayLighting(dt, !worldPaused);
      this.stepSimulation(simDt);
      if ((this.phase === 'playing' || this.phase === 'title') && !worldPaused) {
        this.tireTracks.update(this.physics);
      }
      this.terrain.update(this.physics.x, this.simTime);
      this.updateCameraAndLights(dt);
      this.weather.update(
        this.physics,
        simDt,
        this.simTime,
        this.camera.position.x,
        this.camera.position.y,
        worldPaused
      );
      this.particles.update(simDt, this.camera.position.x, this.camera.position.y);

      this.ghost.updatePlayback(
        this.physics.x,
        this.physics.y,
        this.runElapsed,
        this.simTime,
        this.phase === 'playing'
      );

      if (this.phase === 'playing' && !worldPaused && simDt > 0) {
        this.replay.buffer.recordStep(simDt, (slot) => {
          slot.t = this.simTime;
          slot.chassisX = this.physics.x;
          slot.chassisY = this.physics.y;
          slot.chassisRot = this.physics.angle;
          slot.wheelCount = this.physics.wheels.length;
          for (let i = 0; i < 3; i++) {
            const w = this.physics.wheels[i];
            slot.wheelOffsets[i] = w ? w.compression : 0;
            slot.wheelSpins[i] = w ? w.spinAngle : 0;
            slot.wheelGrounded[i] = w ? w.grounded : false;
            slot.ghostWheelOffsets[i] = this.ghost.currentWheelOffsets[i] ?? 0;
          }
          slot.nitroIntensity = this.physics.nitroActive ? 1 : 0;
          slot.brakeGlow = this.lastBrakeInput;
          slot.headlightIntensity = this.timeOfDayState?.nightFactor ?? 0;
          slot.camPosX = this.camera.position.x;
          slot.camPosY = this.camera.position.y;
          slot.camPosZ = this.camera.position.z;
          slot.camTargetX = this.camTarget.x;
          slot.camTargetY = this.camTarget.y;
          slot.camTargetZ = this.camTarget.z;
          slot.camFov = this.camera.fov;
          slot.hasGhost = this.ghost.currentActive;
          slot.ghostX = this.ghost.currentX;
          slot.ghostY = this.ghost.currentY;
          slot.ghostRot = this.ghost.currentRot;
          slot.ghostWheelSpin = this.ghost.currentWheelSpin;
          slot.ghostBoost = this.ghost.currentBoost;
        });
      }

      const showPro = this.proTelemetryOpen && this.phase === 'playing' && !this.garageOpen;
      const proFrame = showPro
        ? buildProTelemetryFrame(
            this.physics,
            this.autoplayAI,
            this.aiStateLabel,
            this.biomeId,
            this.weather.getWeatherMode() === 'dynamic',
            this.terrain.getNearbyCollectibles(this.physics.x),
            this.lookAheadScratch
          )
        : null;
      this.proTelemetry.update(proFrame, dt, this.resolutionScale, showPro);
    }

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
      this.pushHudSnapshot();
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
    this.pmremEnvTex?.dispose();
    this.ghost.dispose();
    this.tireTracks.dispose();
    this.weather.dispose();
    this.photoMode.dispose();
    this.audio.dispose();
    this.renderer.dispose();
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new ApexRidgeApp(appRoot);
}
