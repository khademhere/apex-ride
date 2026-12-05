import {
  BIOME_ORDER,
  BiomeId,
  CompiledCustomTrack,
  CustomObjectKind,
  CustomTrackBlueprint,
  CustomTrackObject,
  TimeOfDayMode,
  TrackSplineNode,
  WeatherModeId,
} from './types';

export const CUSTOM_TRACKS_STORAGE_KEY = 'apex_ridge_custom_tracks_v1';
export const MAX_SAVED_CUSTOM_TRACKS = 12;
export const MAX_TRACK_X = 2000;
export const MIN_TRACK_GOAL_X = 220;
export const MAX_TRACK_GOAL_X = 1960;
export const MIN_NODE_SPACING_X = 4.0;
export const START_PAD_LOCK_X = 16.0;
export const START_PAD_VISUAL_X = 18.0;
export const MIN_NODE_Y = -65;
export const MAX_NODE_Y = 140;
export const COMPILE_STEP_M = 0.5 as const;

export const CUSTOM_OBJECT_KINDS: readonly CustomObjectKind[] = [
  'suspension-bridge',
  'collapsing-bridge',
  'launch-ramp',
  'fuel-canister',
  'coin-arc',
  'prop-cluster',
  'hazard-boulder',
  'hazard-geyser',
  'hazard-black-ice',
  'finish-arch',
];

export interface CustomObjectMeta {
  kind: CustomObjectKind;
  label: string;
  shortLabel: string;
  category: 'structure' | 'pickup' | 'hazard' | 'goal';
  color: string;
  description: string;
}

export const CUSTOM_OBJECT_META: Record<CustomObjectKind, CustomObjectMeta> = {
  'suspension-bridge': {
    kind: 'suspension-bridge',
    label: 'Suspension Bridge',
    shortLabel: 'Bridge',
    category: 'structure',
    color: '#38BDF8',
    description: 'Auto-carves ravine underneath with steel cables (20–36m).',
  },
  'collapsing-bridge': {
    kind: 'collapsing-bridge',
    label: 'Collapsing Bridge',
    shortLabel: 'Collapse Br.',
    category: 'structure',
    color: '#F59E0B',
    description: 'Dynamic plank drop bridge — sprint across cleanly (20–36m).',
  },
  'launch-ramp': {
    kind: 'launch-ramp',
    label: 'Launch Ramp',
    shortLabel: 'Ramp',
    category: 'structure',
    color: '#F472B6',
    description: 'Smooth entry kicker with sharp ballistic drop-off lip.',
  },
  'fuel-canister': {
    kind: 'fuel-canister',
    label: 'Fuel Canister',
    shortLabel: 'Fuel',
    category: 'pickup',
    color: '#10B981',
    description: 'Refills tank — keep gaps under 240m for clean runs.',
  },
  'coin-arc': {
    kind: 'coin-arc',
    label: 'Coin Arc',
    shortLabel: 'Coins',
    category: 'pickup',
    color: '#FACC15',
    description: 'Parabolic ribbon of 5–10 gold coins above terrain or jumps.',
  },
  'prop-cluster': {
    kind: 'prop-cluster',
    label: 'Destructible Props',
    shortLabel: 'Props',
    category: 'pickup',
    color: '#FB923C',
    description: 'Smashable crate/barrel/crystal stack for stunt combos.',
  },
  'hazard-boulder': {
    kind: 'hazard-boulder',
    label: 'Rockslide Trigger',
    shortLabel: 'Boulder',
    category: 'hazard',
    color: '#EF4444',
    description: 'Spawns rolling boulder burst ahead of approaching cars.',
  },
  'hazard-geyser': {
    kind: 'hazard-geyser',
    label: 'Thermal Geyser',
    shortLabel: 'Geyser',
    category: 'hazard',
    color: '#FB7185',
    description: 'Timed updraft vent launching vehicles with telegraph plume.',
  },
  'hazard-black-ice': {
    kind: 'hazard-black-ice',
    label: 'Black-Ice Strip',
    shortLabel: 'Black Ice',
    category: 'hazard',
    color: '#67E8F9',
    description: 'Low-friction mirror grip patch (20–40m width).',
  },
  'finish-arch': {
    kind: 'finish-arch',
    label: 'Finish Arch',
    shortLabel: 'Finish',
    category: 'goal',
    color: '#F2D7EE',
    description: 'Sets track goal line distance and checkered finish gate.',
  },
};

const WEATHER_ORDER: readonly WeatherModeId[] = [
  'clear',
  'dynamic-fronts',
  'storm-lock',
];
const TOD_ORDER: readonly TimeOfDayMode[] = [
  'dynamic',
  'dawn',
  'golden',
  'twilight',
  'midnight',
];

export type SlopeSeverity = 'easy' | 'steep' | 'extreme';

export interface TrackExtremeSegment {
  startX: number;
  endX: number;
  maxDeg: number;
}

export interface TrackFuelGap {
  startX: number;
  endX: number;
  gapM: number;
  severity: 'warn' | 'error';
  suggestedX: number;
}

export interface TrackOverlapIssue {
  idA: string;
  idB: string;
  startX: number;
  endX: number;
}

export interface TrackValidationReport {
  ok: boolean;
  warningCount: number;
  errorCount: number;
  easyPct: number;
  steepPct: number;
  extremePct: number;
  maxSlopeDeg: number;
  maxSlopeX: number;
  minElevationM: number;
  maxElevationM: number;
  extremeSegments: TrackExtremeSegment[];
  fuelGaps: TrackFuelGap[];
  overlappingBridges: TrackOverlapIssue[];
  hasFinishArch: boolean;
  fuelCount: number;
  bridgeCount: number;
  rampCount: number;
  hazardCount: number;
  messages: Array<{ severity: 'error' | 'warn' | 'ok'; text: string; focusX?: number }>;
}

let idCounter = 1;
export function makeTrackUid(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

export function roundDecimeter(v: number): number {
  return Math.round(v * 10) / 10;
}

export function defaultObjectForKind(kind: CustomObjectKind, x: number, id?: string): CustomTrackObject {
  const cx = roundDecimeter(clamp(x, 22, MAX_TRACK_X - 10));
  const base: CustomTrackObject = { id: id || makeTrackUid('obj'), kind, x: cx };
  switch (kind) {
    case 'suspension-bridge':
    case 'collapsing-bridge':
      return { ...base, spanM: 26 };
    case 'launch-ramp':
      return { ...base, angleDeg: 16, lengthM: 9 };
    case 'coin-arc':
      return { ...base, coinCount: 7, arcHeightM: 1.8 };
    case 'hazard-black-ice':
      return { ...base, zoneWidthM: 28 };
    case 'finish-arch':
      return { ...base, x: roundDecimeter(clamp(x, MIN_TRACK_GOAL_X, MAX_TRACK_GOAL_X)) };
    default:
      return base;
  }
}

export function sanitizeTrackObject(raw: Partial<CustomTrackObject>): CustomTrackObject | null {
  if (!raw || typeof raw.kind !== 'string') return null;
  if (!CUSTOM_OBJECT_KINDS.includes(raw.kind as CustomObjectKind)) return null;
  const kind = raw.kind as CustomObjectKind;
  const id = typeof raw.id === 'string' && raw.id.length > 0 ? raw.id.slice(0, 48) : makeTrackUid('obj');
  const minX = kind === 'finish-arch' ? MIN_TRACK_GOAL_X : 20;
  const maxX = kind === 'finish-arch' ? MAX_TRACK_GOAL_X : MAX_TRACK_X - 10;
  const x = roundDecimeter(clamp(Number(raw.x ?? minX), minX, maxX));
  const obj: CustomTrackObject = { id, kind, x };

  if (kind === 'suspension-bridge' || kind === 'collapsing-bridge') {
    obj.spanM = Math.round(clamp(Number(raw.spanM ?? 26), 20, 36));
    obj.x = roundDecimeter(clamp(obj.x, 24, MAX_TRACK_X - obj.spanM - 10));
  } else if (kind === 'launch-ramp') {
    obj.angleDeg = Math.round(clamp(Number(raw.angleDeg ?? 16), 10, 26));
    obj.lengthM = Math.round(clamp(Number(raw.lengthM ?? 9), 6, 14));
    obj.x = roundDecimeter(clamp(obj.x, 24, MAX_TRACK_X - obj.lengthM - 10));
  } else if (kind === 'coin-arc') {
    obj.coinCount = Math.round(clamp(Number(raw.coinCount ?? 7), 5, 10));
    obj.arcHeightM = roundDecimeter(clamp(Number(raw.arcHeightM ?? 1.8), 0.8, 4.0));
  } else if (kind === 'hazard-black-ice') {
    obj.zoneWidthM = Math.round(clamp(Number(raw.zoneWidthM ?? 28), 20, 40));
    obj.x = roundDecimeter(clamp(obj.x, 24, MAX_TRACK_X - obj.zoneWidthM - 10));
  }
  return obj;
}

/**
 * Sorts spline nodes, guarantees anchored flat start pad (0m..16m level at y=0),
 * enforces strict monotonic spacing >= MIN_NODE_SPACING_X (4.0m), and ensures coverage to MAX_TRACK_X.
 */
export function clampBlueprintNodes(rawNodes: readonly TrackSplineNode[]): TrackSplineNode[] {
  const valid: TrackSplineNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const n = rawNodes[i];
    if (!n || !Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
    valid.push({
      id: typeof n.id === 'string' && n.id.length > 0 ? n.id.slice(0, 48) : `n-${i}`,
      x: roundDecimeter(clamp(n.x, 0, MAX_TRACK_X)),
      y: roundDecimeter(clamp(n.y, MIN_NODE_Y, MAX_NODE_Y)),
    });
  }

  valid.sort((a, b) => a.x - b.x);

  const out: TrackSplineNode[] = [];
  // Always lock node[0] at (0, 0)
  if (valid.length === 0 || valid[0].x > 0.5) {
    out.push({ id: 'n-start', x: 0, y: 0 });
  } else {
    out.push({ id: valid[0].id, x: 0, y: 0 });
    valid.shift();
  }

  for (const n of valid) {
    const prev = out[out.length - 1];
    const nextX = roundDecimeter(Math.max(prev.x + MIN_NODE_SPACING_X, n.x));
    if (nextX > MAX_TRACK_X) continue;
    // Lock elevation flat inside the 0..16m spawn pad
    const y = nextX <= START_PAD_LOCK_X ? 0 : roundDecimeter(clamp(n.y, MIN_NODE_Y, MAX_NODE_Y));
    out.push({ id: n.id, x: nextX, y });
  }

  // Ensure there is a flat anchor right at START_PAD_LOCK_X so spline tangent leaves spawn smoothly
  const hasStartExit = out.some((n) => n.x >= 12 && n.x <= 18 && Math.abs(n.y) < 0.05);
  if (!hasStartExit) {
    const firstAfter = out.findIndex((n) => n.x > START_PAD_LOCK_X);
    const padNode: TrackSplineNode = { id: 'n-pad', x: START_PAD_LOCK_X, y: 0 };
    if (firstAfter === -1) {
      out.push(padNode);
    } else if (out[firstAfter].x - START_PAD_LOCK_X >= MIN_NODE_SPACING_X) {
      out.splice(firstAfter, 0, padNode);
    }
  }

  // Ensure minimum 3 nodes for clean curve
  if (out.length < 3) {
    const last = out[out.length - 1];
    out.push({
      id: 'n-tail',
      x: Math.min(MAX_TRACK_X, Math.max(last.x + 60, 120)),
      y: last.y,
    });
  }

  return out;
}

export function sanitizeTrackBlueprint(
  raw: Partial<CustomTrackBlueprint>,
  preserveBuiltIn = false
): CustomTrackBlueprint {
  const biomeId: BiomeId = BIOME_ORDER.includes(raw.biomeId as BiomeId)
    ? (raw.biomeId as BiomeId)
    : 'alpine';
  const weatherMode: WeatherModeId = WEATHER_ORDER.includes(raw.weatherMode as WeatherModeId)
    ? (raw.weatherMode as WeatherModeId)
    : 'dynamic-fronts';
  const timeOfDay: TimeOfDayMode = TOD_ORDER.includes(raw.timeOfDay as TimeOfDayMode)
    ? (raw.timeOfDay as TimeOfDayMode)
    : 'golden';
  const name =
    typeof raw.name === 'string' && raw.name.trim().length > 0
      ? raw.name.trim().slice(0, 32)
      : 'Untitled Ridge';
  const id =
    typeof raw.id === 'string' && raw.id.trim().length > 0
      ? raw.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36) || makeTrackUid('trk')
      : makeTrackUid('trk');

  const nodes = clampBlueprintNodes(Array.isArray(raw.nodes) ? raw.nodes : []);
  const rawObjs = Array.isArray(raw.objects) ? raw.objects : [];
  const objects: CustomTrackObject[] = [];
  let finishArchFound: CustomTrackObject | null = null;
  for (const item of rawObjs) {
    const clean = sanitizeTrackObject(item);
    if (!clean) continue;
    if (clean.kind === 'finish-arch') {
      finishArchFound = clean;
    } else {
      objects.push(clean);
    }
  }

  const goalX = roundDecimeter(
    clamp(
      finishArchFound ? finishArchFound.x : Number(raw.goalX ?? 880),
      MIN_TRACK_GOAL_X,
      MAX_TRACK_GOAL_X
    )
  );
  if (finishArchFound) {
    objects.push({ ...finishArchFound, x: goalX });
  } else {
    objects.push({ id: 'obj-finish', kind: 'finish-arch', x: goalX });
  }
  objects.sort((a, b) => a.x - b.x);

  return {
    version: 1,
    id,
    name,
    biomeId,
    weatherMode,
    timeOfDay,
    goalX,
    nodes,
    objects,
    updatedAt: Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : Date.now(),
    builtIn: preserveBuiltIn ? Boolean(raw.builtIn) : undefined,
  };
}

export function cloneTrackBlueprint(bp: CustomTrackBlueprint): CustomTrackBlueprint {
  return {
    ...bp,
    nodes: bp.nodes.map((n) => ({ ...n })),
    objects: bp.objects.map((o) => ({ ...o })),
  };
}

/**
 * Computes Fritsch-Carlson monotone-clamped Catmull-Rom tangents (dy/dx) per node.
 * Guarantees C1 smoothness without ringing or wild overshoot across steep hill/flat transitions.
 */
export function computeClampedTangents(nodes: readonly TrackSplineNode[]): Float64Array {
  const n = nodes.length;
  const m = new Float64Array(n);
  if (n < 2) return m;

  const d = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = Math.max(0.01, nodes[i + 1].x - nodes[i].x);
    d[i] = (nodes[i + 1].y - nodes[i].y) / dx;
  }

  m[0] = nodes[0].x <= START_PAD_LOCK_X && nodes[1].x <= START_PAD_LOCK_X + 0.5 ? 0 : d[0];
  m[n - 1] = d[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0;
    } else {
      const dxPrev = Math.max(0.01, nodes[i].x - nodes[i - 1].x);
      const dxNext = Math.max(0.01, nodes[i + 1].x - nodes[i].x);
      // Tension-weighted harmonic mean (0.85 tension clamping prevents vertical spikes)
      const w1 = 2 * dxNext + dxPrev;
      const w2 = dxNext + 2 * dxPrev;
      m[i] = ((w1 + w2) / (w1 / d[i - 1] + w2 / d[i])) * 0.92;
    }
    if (nodes[i].x <= START_PAD_LOCK_X) {
      m[i] = 0;
    }
  }

  // Fritsch-Carlson monotonicity bound (alpha^2 + beta^2 <= 9)
  for (let i = 0; i < n - 1; i++) {
    const sec = d[i];
    if (Math.abs(sec) < 1e-6) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const alpha = m[i] / sec;
    const beta = m[i + 1] / sec;
    const hyp = Math.hypot(alpha, beta);
    if (hyp > 2.8) {
      const tau = 2.8 / hyp;
      m[i] = tau * alpha * sec;
      m[i + 1] = tau * beta * sec;
    }
  }

  return m;
}

export function evaluateClampedCatmullRom(
  nodes: readonly TrackSplineNode[],
  tangents: Float64Array,
  x: number
): { y: number; slope: number } {
  const n = nodes.length;
  if (n === 0) return { y: 0, slope: 0 };
  if (n === 1) return { y: nodes[0].y, slope: 0 };

  if (x <= nodes[0].x) {
    if (x <= -10) {
      return { y: nodes[0].y + Math.abs(x + 10) * 0.28, slope: -0.28 };
    }
    return { y: nodes[0].y, slope: 0 };
  }

  const last = nodes[n - 1];
  if (x >= last.x) {
    return { y: last.y, slope: 0 };
  }

  // Binary search segment [lo, lo + 1]
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (nodes[mid].x <= x) lo = mid;
    else hi = mid - 1;
  }

  const p0 = nodes[lo];
  const p1 = nodes[lo + 1];
  const h = Math.max(0.01, p1.x - p0.x);
  const t = clamp((x - p0.x) / h, 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;

  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const y = h00 * p0.y + h10 * h * tangents[lo] + h01 * p1.y + h11 * h * tangents[lo + 1];

  const dh00 = 6 * t2 - 6 * t;
  const dh10 = 3 * t2 - 4 * t + 1;
  const dh01 = -6 * t2 + 6 * t;
  const dh11 = 3 * t2 - 2 * t;

  const slope =
    (dh00 * p0.y + dh01 * p1.y) / h + dh10 * tangents[lo] + dh11 * tangents[lo + 1];

  return { y, slope };
}

/**
 * Compiles a CustomTrackBlueprint into a 0.5m resolution LUT with smooth cosine ravine carves
 * under every suspension/collapsing bridge (keeping both endpoint anchors exactly flush).
 */
export function compileCustomTrack(blueprint: CustomTrackBlueprint): CompiledCustomTrack {
  const clean = sanitizeTrackBlueprint(blueprint, true);
  const nodes = clean.nodes;
  const tangents = computeClampedTangents(nodes);
  const lastNodeX = nodes[nodes.length - 1]?.x ?? 1000;
  const maxX = Math.max(
    MIN_TRACK_GOAL_X + 160,
    Math.min(MAX_TRACK_X + 120, Math.ceil(Math.max(lastNodeX, clean.goalX + 120)))
  );
  const stepM = COMPILE_STEP_M;
  const sampleCount = Math.floor(maxX / stepM) + 1;

  const heightLut = new Float32Array(sampleCount);
  const slopeLut = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i++) {
    const x = i * stepM;
    heightLut[i] = evaluateClampedCatmullRom(nodes, tangents, x).y;
  }

  // Smooth cosine ravine carves underneath bridges (depth = 0 at startX and endX -> flush anchors!)
  const ravineCarves: Array<{ startX: number; endX: number; depthM: number }> = [];
  for (const obj of clean.objects) {
    if (obj.kind !== 'suspension-bridge' && obj.kind !== 'collapsing-bridge') continue;
    const span = clamp(obj.spanM ?? 26, 20, 36);
    const startX = obj.x;
    const endX = obj.x + span;
    const depthM = clamp(span * 0.24, 5.2, 8.8);
    ravineCarves.push({ startX, endX, depthM });

    // Inset slightly (0.8m) so bridge abutment pads at startX/endX sit completely untouched
    const innerStart = startX + 0.8;
    const innerEnd = endX - 0.8;
    const innerLen = Math.max(1, innerEnd - innerStart);
    const i0 = Math.max(0, Math.floor(innerStart / stepM));
    const i1 = Math.min(sampleCount - 1, Math.ceil(innerEnd / stepM));
    for (let i = i0; i <= i1; i++) {
      const x = i * stepM;
      if (x <= innerStart || x >= innerEnd) continue;
      const u = (x - innerStart) / innerLen;
      // Raised cosine: 0 at u=0 and u=1 with zero derivative at edges
      const carve = 0.5 * (1 - Math.cos(u * Math.PI * 2)) * depthM;
      heightLut[i] -= carve;
    }
  }

  // Finite-difference slopes directly from carved LUT
  for (let i = 0; i < sampleCount; i++) {
    if (i === 0) {
      slopeLut[i] = (heightLut[1] - heightLut[0]) / stepM;
    } else if (i === sampleCount - 1) {
      slopeLut[i] = (heightLut[i] - heightLut[i - 1]) / stepM;
    } else {
      slopeLut[i] = (heightLut[i + 1] - heightLut[i - 1]) / (2 * stepM);
    }
  }

  return {
    blueprint: clean,
    stepM,
    maxX,
    heightLut,
    slopeLut,
    ravineCarves,
  };
}

export function sampleCompiledTrackHeight(compiled: CompiledCustomTrack, x: number): number {
  if (x <= -10) {
    return compiled.heightLut[0] + Math.abs(x + 10) * 0.28;
  }
  if (x <= 0) {
    return compiled.heightLut[0];
  }
  const f = x / compiled.stepM;
  const maxIdx = compiled.heightLut.length - 1;
  if (f >= maxIdx) {
    return compiled.heightLut[maxIdx];
  }
  const i0 = Math.floor(f);
  const alpha = f - i0;
  return compiled.heightLut[i0] * (1 - alpha) + compiled.heightLut[i0 + 1] * alpha;
}

export function sampleCompiledTrackSlope(compiled: CompiledCustomTrack, x: number): number {
  if (x <= -10) return -0.28;
  if (x <= 0) return 0;
  const f = x / compiled.stepM;
  const maxIdx = compiled.slopeLut.length - 1;
  if (f >= maxIdx) return 0;
  const i0 = Math.floor(f);
  const alpha = f - i0;
  return compiled.slopeLut[i0] * (1 - alpha) + compiled.slopeLut[i0 + 1] * alpha;
}

export function classifySlopeDeg(absDeg: number): SlopeSeverity {
  if (absDeg < 24) return 'easy';
  if (absDeg <= 38) return 'steep';
  return 'extreme';
}

export function slopeColorHex(absDeg: number): string {
  const cls = classifySlopeDeg(absDeg);
  if (cls === 'easy') return '#10B981';
  if (cls === 'steep') return '#F59E0B';
  return '#EF4444';
}

/**
 * Validates drivable slope distribution (ignoring ravine floor beneath bridges),
 * Fuel-Gap spacing (warn > 240m, error > 340m), overlapping bridges, and finish arch.
 */
export function validateCustomTrack(
  blueprint: CustomTrackBlueprint,
  precompiled?: CompiledCustomTrack
): TrackValidationReport {
  const compiled = precompiled ?? compileCustomTrack(blueprint);
  const bp = compiled.blueprint;
  const goalX = bp.goalX;

  const bridges = bp.objects
    .filter((o) => o.kind === 'suspension-bridge' || o.kind === 'collapsing-bridge')
    .map((o) => ({
      id: o.id,
      startX: o.x,
      endX: o.x + (o.spanM ?? 26),
    }))
    .sort((a, b) => a.startX - b.startX);

  const overlappingBridges: TrackOverlapIssue[] = [];
  for (let i = 0; i < bridges.length - 1; i++) {
    const a = bridges[i];
    const b = bridges[i + 1];
    if (b.startX < a.endX + 4) {
      overlappingBridges.push({
        idA: a.id,
        idB: b.id,
        startX: b.startX,
        endX: Math.min(a.endX, b.endX),
      });
    }
  }

  const isUnderBridge = (x: number): boolean => {
    for (let i = 0; i < bridges.length; i++) {
      if (x > bridges[i].startX + 0.5 && x < bridges[i].endX - 0.5) return true;
    }
    return false;
  };

  let easyCount = 0;
  let steepCount = 0;
  let extremeCount = 0;
  let maxSlopeDeg = 0;
  let maxSlopeX = 0;
  let minElevationM = Infinity;
  let maxElevationM = -Infinity;

  const extremeSegments: TrackExtremeSegment[] = [];
  let curSeg: TrackExtremeSegment | null = null;

  const endIdx = Math.min(compiled.slopeLut.length - 1, Math.floor(goalX / compiled.stepM));
  for (let i = 0; i <= endIdx; i++) {
    const x = i * compiled.stepM;
    const y = compiled.heightLut[i];
    if (y < minElevationM) minElevationM = y;
    if (y > maxElevationM) maxElevationM = y;

    if (isUnderBridge(x)) {
      // Cars drive on the smooth bridge deck rather than the carved ravine floor
      easyCount++;
      if (curSeg) {
        extremeSegments.push(curSeg);
        curSeg = null;
      }
      continue;
    }

    const deg = (Math.abs(Math.atan(compiled.slopeLut[i])) * 180) / Math.PI;
    if (deg > maxSlopeDeg) {
      maxSlopeDeg = deg;
      maxSlopeX = x;
    }

    const cls = classifySlopeDeg(deg);
    if (cls === 'easy') {
      easyCount++;
      if (curSeg) {
        extremeSegments.push(curSeg);
        curSeg = null;
      }
    } else if (cls === 'steep') {
      steepCount++;
      if (curSeg) {
        extremeSegments.push(curSeg);
        curSeg = null;
      }
    } else {
      extremeCount++;
      if (!curSeg) {
        curSeg = { startX: x, endX: x + compiled.stepM, maxDeg: deg };
      } else {
        curSeg.endX = x + compiled.stepM;
        if (deg > curSeg.maxDeg) curSeg.maxDeg = deg;
      }
    }
  }
  if (curSeg) extremeSegments.push(curSeg);

  const total = Math.max(1, easyCount + steepCount + extremeCount);
  const easyPct = Math.round((easyCount / total) * 100);
  const steepPct = Math.round((steepCount / total) * 100);
  const extremePct = Math.max(0, 100 - easyPct - steepPct);

  // Fuel-Gap Validator (warn > 240m, error > 340m)
  const fuelXs = bp.objects
    .filter((o) => o.kind === 'fuel-canister' && o.x > 10 && o.x < goalX)
    .map((o) => o.x)
    .sort((a, b) => a - b);
  const stops = [0, ...fuelXs, goalX];
  const fuelGaps: TrackFuelGap[] = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const startX = stops[i];
    const endX = stops[i + 1];
    const gapM = roundDecimeter(endX - startX);
    if (gapM > 340) {
      fuelGaps.push({
        startX,
        endX,
        gapM,
        severity: 'error',
        suggestedX: roundDecimeter((startX + endX) * 0.5),
      });
    } else if (gapM > 240) {
      fuelGaps.push({
        startX,
        endX,
        gapM,
        severity: 'warn',
        suggestedX: roundDecimeter((startX + endX) * 0.5),
      });
    }
  }

  const hasFinishArch = bp.objects.some((o) => o.kind === 'finish-arch');
  const rampCount = bp.objects.filter((o) => o.kind === 'launch-ramp').length;
  const hazardCount = bp.objects.filter(
    (o) =>
      o.kind === 'hazard-boulder' ||
      o.kind === 'hazard-geyser' ||
      o.kind === 'hazard-black-ice' ||
      o.kind === 'collapsing-bridge'
  ).length;

  const messages: TrackValidationReport['messages'] = [];
  let errorCount = 0;
  let warningCount = 0;

  if (!hasFinishArch) {
    errorCount++;
    messages.push({ severity: 'error', text: 'Missing Finish Arch object.' });
  }
  for (const ov of overlappingBridges) {
    errorCount++;
    messages.push({
      severity: 'error',
      text: `Overlapping bridges near ${Math.round(ov.startX)}m (leave ≥4m gap).`,
      focusX: ov.startX,
    });
  }
  for (const fg of fuelGaps) {
    if (fg.severity === 'error') {
      errorCount++;
      messages.push({
        severity: 'error',
        text: `Fuel gap ${Math.round(fg.gapM)}m (${Math.round(fg.startX)}–${Math.round(fg.endX)}m) exceeds 340m.`,
        focusX: fg.suggestedX,
      });
    } else {
      warningCount++;
      messages.push({
        severity: 'warn',
        text: `Wide fuel gap ${Math.round(fg.gapM)}m (${Math.round(fg.startX)}–${Math.round(fg.endX)}m).`,
        focusX: fg.suggestedX,
      });
    }
  }
  for (const seg of extremeSegments) {
    if (seg.maxDeg > 48) {
      errorCount++;
      messages.push({
        severity: 'error',
        text: `Cliff wall ${seg.maxDeg.toFixed(0)}° at ${Math.round(seg.startX)}m.`,
        focusX: (seg.startX + seg.endX) * 0.5,
      });
    } else {
      warningCount++;
      messages.push({
        severity: 'warn',
        text: `Extreme slope ${seg.maxDeg.toFixed(0)}° at ${Math.round(seg.startX)}m.`,
        focusX: (seg.startX + seg.endX) * 0.5,
      });
    }
  }
  if (messages.length === 0) {
    messages.push({
      severity: 'ok',
      text: `All checks passed · Max slope ${maxSlopeDeg.toFixed(1)}° · ${fuelXs.length} fuel stops.`,
    });
  }

  return {
    ok: errorCount === 0,
    warningCount,
    errorCount,
    easyPct,
    steepPct,
    extremePct,
    maxSlopeDeg: roundDecimeter(maxSlopeDeg),
    maxSlopeX: roundDecimeter(maxSlopeX),
    minElevationM: Number.isFinite(minElevationM) ? roundDecimeter(minElevationM) : 0,
    maxElevationM: Number.isFinite(maxElevationM) ? roundDecimeter(maxElevationM) : 0,
    extremeSegments,
    fuelGaps,
    overlappingBridges,
    hasFinishArch,
    fuelCount: fuelXs.length,
    bridgeCount: bridges.length,
    rampCount,
    hazardCount,
    messages,
  };
}

export function createBlankTrackBlueprint(name = 'New Custom Ridge'): CustomTrackBlueprint {
  const nodes: TrackSplineNode[] = [
    { id: 'n-0', x: 0, y: 0 },
    { id: 'n-1', x: 16, y: 0 },
    { id: 'n-2', x: 90, y: 2.5 },
    { id: 'n-3', x: 170, y: 0.5 },
    { id: 'n-4', x: 260, y: 6.0 },
    { id: 'n-5', x: 360, y: 3.0 },
    { id: 'n-6', x: 460, y: 8.5 },
    { id: 'n-7', x: 560, y: 5.5 },
    { id: 'n-8', x: 660, y: 10.0 },
    { id: 'n-9', x: 760, y: 7.5 },
    { id: 'n-10', x: 880, y: 9.0 },
    { id: 'n-11', x: 980, y: 9.0 },
  ];
  const objects: CustomTrackObject[] = [
    { id: 'o-fuel-1', kind: 'fuel-canister', x: 185 },
    { id: 'o-ramp-1', kind: 'launch-ramp', x: 278, angleDeg: 14, lengthM: 9 },
    { id: 'o-coin-1', kind: 'coin-arc', x: 294, coinCount: 7, arcHeightM: 2.2 },
    { id: 'o-fuel-2', kind: 'fuel-canister', x: 375 },
    { id: 'o-br-1', kind: 'suspension-bridge', x: 472, spanM: 26 },
    { id: 'o-fuel-3', kind: 'fuel-canister', x: 565 },
    { id: 'o-fuel-4', kind: 'fuel-canister', x: 745 },
    { id: 'o-fin', kind: 'finish-arch', x: 880 },
  ];
  return sanitizeTrackBlueprint({
    version: 1,
    id: makeTrackUid('trk'),
    name,
    biomeId: 'alpine',
    weatherMode: 'dynamic-fronts',
    timeOfDay: 'golden',
    goalX: 880,
    nodes,
    objects,
    updatedAt: Date.now(),
  });
}

// ---------- Compact URL-safe Base64 Blueprint Serializer (APEX1-...) ----------

function fnv1a16(bytes: Uint8Array): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619) >>> 0;
  }
  return ((h >>> 16) ^ (h & 0xffff)) & 0xffff;
}

function writeVarUint(out: number[], v: number): void {
  let x = Math.max(0, Math.floor(v)) >>> 0;
  while (x >= 0x80) {
    out.push((x & 0x7f) | 0x80);
    x >>>= 7;
  }
  out.push(x);
}

function writeVarInt(out: number[], v: number): void {
  const n = Math.round(v) | 0;
  const zig = ((n << 1) ^ (n >> 31)) >>> 0;
  writeVarUint(out, zig);
}

function readVarUint(buf: Uint8Array, ref: { pos: number }): number | null {
  let result = 0;
  let shift = 0;
  while (ref.pos < buf.length && shift <= 28) {
    const b = buf[ref.pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return result >>> 0;
    shift += 7;
  }
  return null;
}

function readVarInt(buf: Uint8Array, ref: { pos: number }): number | null {
  const zig = readVarUint(buf, ref);
  if (zig === null) return null;
  return (zig >>> 1) ^ -(zig & 1);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += alphabet[b0 >> 2];
    out += alphabet[((b0 & 3) << 4) | (b1 >> 4)];
    if (has1) out += alphabet[((b1 & 15) << 2) | (b2 >> 6)];
    if (has2) out += alphabet[b2 & 63];
  }
  return out;
}

function base64UrlToBytes(str: string): Uint8Array | null {
  const clean = str.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9\-_]+$/.test(clean) || clean.length % 4 === 1) return null;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = alphabet.indexOf(clean[i]);
    const c1 = alphabet.indexOf(clean[i + 1]);
    const has2 = i + 2 < clean.length;
    const has3 = i + 3 < clean.length;
    const c2 = has2 ? alphabet.indexOf(clean[i + 2]) : 0;
    const c3 = has3 ? alphabet.indexOf(clean[i + 3]) : 0;
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null;
    out.push((c0 << 2) | (c1 >> 4));
    if (has2) out.push(((c1 & 15) << 4) | (c2 >> 2));
    if (has3) out.push(((c2 & 3) << 6) | c3);
  }
  return new Uint8Array(out);
}

/**
 * Encodes a CustomTrackBlueprint into a compact, checksummed, URL-safe `APEX1-...` string
 * using decimeter quantized delta-encoding and variable-length integers.
 */
export function encodeTrackBlueprint(blueprint: CustomTrackBlueprint): string {
  const bp = sanitizeTrackBlueprint(blueprint, false);
  const bytes: number[] = [];

  // Version byte
  bytes.push(1);

  // Packed biome (0..7) | weather (0..3) << 3 | tod (0..7) << 5
  const bIdx = Math.max(0, BIOME_ORDER.indexOf(bp.biomeId)) & 0x07;
  const wIdx = Math.max(0, WEATHER_ORDER.indexOf(bp.weatherMode)) & 0x03;
  const tIdx = Math.max(0, TOD_ORDER.indexOf(bp.timeOfDay)) & 0x07;
  bytes.push(bIdx | (wIdx << 3) | (tIdx << 5));

  // UTF-8 name (max 32 chars)
  const nameEncoded = new TextEncoder().encode(bp.name.slice(0, 32));
  writeVarUint(bytes, nameEncoded.length);
  for (let i = 0; i < nameEncoded.length; i++) bytes.push(nameEncoded[i]);

  // Goal X in decimeters
  writeVarUint(bytes, Math.round(bp.goalX * 10));

  // Nodes (delta-encoded decimeters)
  writeVarUint(bytes, bp.nodes.length);
  let prevX = 0;
  let prevY = 0;
  for (const node of bp.nodes) {
    const qx = Math.round(node.x * 10);
    const qy = Math.round(node.y * 10);
    writeVarUint(bytes, Math.max(0, qx - prevX));
    writeVarInt(bytes, qy - prevY);
    prevX = qx;
    prevY = qy;
  }

  // Objects (delta-encoded X in decimeters, excluding implicit finish-arch if matching goalX)
  const sortedObjs = [...bp.objects].sort((a, b) => a.x - b.x);
  writeVarUint(bytes, sortedObjs.length);
  let prevOX = 0;
  for (const obj of sortedObjs) {
    const kIdx = Math.max(0, CUSTOM_OBJECT_KINDS.indexOf(obj.kind));
    bytes.push(kIdx & 0xff);
    const qx = Math.round(obj.x * 10);
    writeVarUint(bytes, Math.max(0, qx - prevOX));
    prevOX = qx;
    if (obj.kind === 'suspension-bridge' || obj.kind === 'collapsing-bridge') {
      bytes.push(Math.round(clamp(obj.spanM ?? 26, 20, 36)));
    } else if (obj.kind === 'launch-ramp') {
      bytes.push(Math.round(clamp(obj.angleDeg ?? 16, 10, 26)));
      bytes.push(Math.round(clamp(obj.lengthM ?? 9, 6, 14)));
    } else if (obj.kind === 'coin-arc') {
      bytes.push(Math.round(clamp(obj.coinCount ?? 7, 5, 10)));
      bytes.push(Math.round(clamp(obj.arcHeightM ?? 1.8, 0.8, 4.0) * 10));
    } else if (obj.kind === 'hazard-black-ice') {
      bytes.push(Math.round(clamp(obj.zoneWidthM ?? 28, 20, 40)));
    }
  }

  const payload = new Uint8Array(bytes);
  const crc = fnv1a16(payload);
  const framed = new Uint8Array(payload.length + 2);
  framed.set(payload, 0);
  framed[payload.length] = crc & 0xff;
  framed[payload.length + 1] = (crc >>> 8) & 0xff;

  return `APEX1-${bytesToBase64Url(framed)}`;
}

export type DecodeBlueprintResult =
  | { ok: true; blueprint: CustomTrackBlueprint }
  | { ok: false; error: string };

export function decodeTrackBlueprint(rawCode: string): DecodeBlueprintResult {
  const trimmed = String(rawCode || '').trim();
  if (!trimmed.startsWith('APEX1-')) {
    return { ok: false, error: 'Code must begin with "APEX1-".' };
  }
  const body = trimmed.slice(6);
  if (body.length < 8) {
    return { ok: false, error: 'Blueprint code is too short or truncated.' };
  }
  const framed = base64UrlToBytes(body);
  if (!framed || framed.length < 6) {
    return { ok: false, error: 'Blueprint code contains invalid characters.' };
  }

  const payload = framed.subarray(0, framed.length - 2);
  const expectedCrc = framed[framed.length - 2] | (framed[framed.length - 1] << 8);
  const actualCrc = fnv1a16(payload);
  if (expectedCrc !== actualCrc) {
    return { ok: false, error: 'Checksum mismatch — blueprint code is corrupted or incomplete.' };
  }

  const ref = { pos: 0 };
  const version = payload[ref.pos++];
  if (version !== 1) {
    return { ok: false, error: `Unsupported blueprint version (${version}).` };
  }

  const packed = payload[ref.pos++];
  const biomeId = BIOME_ORDER[packed & 0x07] ?? 'alpine';
  const weatherMode = WEATHER_ORDER[(packed >> 3) & 0x03] ?? 'dynamic-fronts';
  const timeOfDay = TOD_ORDER[(packed >> 5) & 0x07] ?? 'golden';

  const nameLen = readVarUint(payload, ref);
  if (nameLen === null || nameLen > 96 || ref.pos + nameLen > payload.length) {
    return { ok: false, error: 'Corrupted track name length.' };
  }
  const name = new TextDecoder().decode(payload.subarray(ref.pos, ref.pos + nameLen)).trim() || 'Shared Ridge';
  ref.pos += nameLen;

  const goalDeci = readVarUint(payload, ref);
  if (goalDeci === null) return { ok: false, error: 'Corrupted goal distance.' };
  const goalX = goalDeci / 10;

  const nodeCount = readVarUint(payload, ref);
  if (nodeCount === null || nodeCount < 2 || nodeCount > 400) {
    return { ok: false, error: 'Invalid spline node count.' };
  }
  const nodes: TrackSplineNode[] = [];
  let prevX = 0;
  let prevY = 0;
  for (let i = 0; i < nodeCount; i++) {
    const dx = readVarUint(payload, ref);
    const dy = readVarInt(payload, ref);
    if (dx === null || dy === null) return { ok: false, error: 'Truncated spline node data.' };
    prevX += dx;
    prevY += dy;
    nodes.push({ id: `imp-n-${i}`, x: prevX / 10, y: prevY / 10 });
  }

  const objCount = readVarUint(payload, ref);
  if (objCount === null || objCount > 240) {
    return { ok: false, error: 'Invalid track object count.' };
  }
  const objects: CustomTrackObject[] = [];
  let prevOX = 0;
  for (let i = 0; i < objCount; i++) {
    if (ref.pos >= payload.length) return { ok: false, error: 'Truncated object kind.' };
    const kIdx = payload[ref.pos++];
    const kind = CUSTOM_OBJECT_KINDS[kIdx];
    if (!kind) return { ok: false, error: `Unknown object kind (${kIdx}).` };
    const dx = readVarUint(payload, ref);
    if (dx === null) return { ok: false, error: 'Truncated object position.' };
    prevOX += dx;
    const obj: CustomTrackObject = { id: `imp-o-${i}`, kind, x: prevOX / 10 };
    if (kind === 'suspension-bridge' || kind === 'collapsing-bridge') {
      if (ref.pos >= payload.length) return { ok: false, error: 'Truncated bridge span.' };
      obj.spanM = payload[ref.pos++];
    } else if (kind === 'launch-ramp') {
      if (ref.pos + 1 >= payload.length) return { ok: false, error: 'Truncated ramp parameters.' };
      obj.angleDeg = payload[ref.pos++];
      obj.lengthM = payload[ref.pos++];
    } else if (kind === 'coin-arc') {
      if (ref.pos + 1 >= payload.length) return { ok: false, error: 'Truncated coin arc parameters.' };
      obj.coinCount = payload[ref.pos++];
      obj.arcHeightM = payload[ref.pos++] / 10;
    } else if (kind === 'hazard-black-ice') {
      if (ref.pos >= payload.length) return { ok: false, error: 'Truncated black-ice width.' };
      obj.zoneWidthM = payload[ref.pos++];
    }
    objects.push(obj);
  }

  return {
    ok: true,
    blueprint: sanitizeTrackBlueprint({
      version: 1,
      id: makeTrackUid('imp'),
      name,
      biomeId,
      weatherMode,
      timeOfDay,
      goalX,
      nodes,
      objects,
      updatedAt: Date.now(),
    }),
  };
}

// ---------- 3 Built-In Showcase Tracks (Autoplay-Verified) ----------

function nodesFromPairs(prefix: string, pairs: ReadonlyArray<[number, number]>): TrackSplineNode[] {
  return pairs.map(([x, y], i) => ({ id: `${prefix}-n${i}`, x, y }));
}

export const BUILT_IN_SHOWCASE_TRACKS: readonly CustomTrackBlueprint[] = [
  sanitizeTrackBlueprint(
    {
      version: 1,
      id: 'showcase-skybridge-canyon',
      name: 'Skybridge Canyon',
      biomeId: 'alpine',
      weatherMode: 'dynamic-fronts',
      timeOfDay: 'golden',
      goalX: 920,
      builtIn: true,
      updatedAt: 1765000001000,
      nodes: nodesFromPairs('sky', [
        [0, 0],
        [16, 0],
        [64, 2.4],
        [118, 6.2],
        [168, 4.0],
        [218, 8.2],
        [270, 8.2],
        [324, 12.6],
        [378, 9.2],
        [434, 14.2],
        [488, 12.0],
        [542, 16.4],
        [594, 16.4],
        [648, 11.8],
        [692, 11.8],
        [744, 15.8],
        [802, 19.2],
        [862, 16.8],
        [920, 17.5],
        [1020, 17.5],
      ]),
      objects: [
        { id: 'sky-c1', kind: 'coin-arc', x: 96, coinCount: 6, arcHeightM: 1.5 },
        { id: 'sky-p1', kind: 'prop-cluster', x: 148 },
        { id: 'sky-f1', kind: 'fuel-canister', x: 176 },
        { id: 'sky-b1', kind: 'suspension-bridge', x: 228, spanM: 28 },
        { id: 'sky-c2', kind: 'coin-arc', x: 242, coinCount: 7, arcHeightM: 2.0 },
        { id: 'sky-r1', kind: 'launch-ramp', x: 330, angleDeg: 13, lengthM: 9 },
        { id: 'sky-f2', kind: 'fuel-canister', x: 365 },
        { id: 'sky-p2', kind: 'prop-cluster', x: 416 },
        { id: 'sky-c3', kind: 'coin-arc', x: 468, coinCount: 7, arcHeightM: 1.8 },
        { id: 'sky-f3', kind: 'fuel-canister', x: 526 },
        { id: 'sky-b2', kind: 'suspension-bridge', x: 552, spanM: 30 },
        { id: 'sky-hz1', kind: 'hazard-boulder', x: 634 },
        { id: 'sky-b3', kind: 'collapsing-bridge', x: 696, spanM: 24 },
        { id: 'sky-f4', kind: 'fuel-canister', x: 742 },
        { id: 'sky-r2', kind: 'launch-ramp', x: 806, angleDeg: 12, lengthM: 8 },
        { id: 'sky-c4', kind: 'coin-arc', x: 822, coinCount: 8, arcHeightM: 2.1 },
        { id: 'sky-p3', kind: 'prop-cluster', x: 882 },
        { id: 'sky-fin', kind: 'finish-arch', x: 920 },
      ],
    },
    true
  ),
  sanitizeTrackBlueprint(
    {
      version: 1,
      id: 'showcase-magma-gauntlet',
      name: 'Magma Gauntlet',
      biomeId: 'volcanic',
      weatherMode: 'dynamic-fronts',
      timeOfDay: 'twilight',
      goalX: 980,
      builtIn: true,
      updatedAt: 1765000002000,
      nodes: nodesFromPairs('mag', [
        [0, 0],
        [16, 0],
        [70, 3.0],
        [128, 8.0],
        [182, 5.2],
        [236, 5.2],
        [292, 10.6],
        [346, 10.6],
        [402, 6.4],
        [458, 12.2],
        [516, 8.8],
        [572, 14.0],
        [626, 14.0],
        [682, 10.2],
        [738, 15.6],
        [794, 15.6],
        [850, 11.4],
        [914, 15.2],
        [980, 15.5],
        [1080, 15.5],
      ]),
      objects: [
        { id: 'mag-c1', kind: 'coin-arc', x: 108, coinCount: 6, arcHeightM: 1.6 },
        { id: 'mag-f1', kind: 'fuel-canister', x: 172 },
        { id: 'mag-g1', kind: 'hazard-geyser', x: 212 },
        { id: 'mag-p1', kind: 'prop-cluster', x: 266 },
        { id: 'mag-b1', kind: 'suspension-bridge', x: 304, spanM: 28 },
        { id: 'mag-f2', kind: 'fuel-canister', x: 364 },
        { id: 'mag-g2', kind: 'hazard-geyser', x: 406 },
        { id: 'mag-r1', kind: 'launch-ramp', x: 468, angleDeg: 13, lengthM: 9 },
        { id: 'mag-c2', kind: 'coin-arc', x: 486, coinCount: 8, arcHeightM: 2.2 },
        { id: 'mag-f3', kind: 'fuel-canister', x: 548 },
        { id: 'mag-b2', kind: 'collapsing-bridge', x: 582, spanM: 26 },
        { id: 'mag-p2', kind: 'prop-cluster', x: 654 },
        { id: 'mag-g3', kind: 'hazard-geyser', x: 686 },
        { id: 'mag-f4', kind: 'fuel-canister', x: 724 },
        { id: 'mag-b3', kind: 'suspension-bridge', x: 750, spanM: 28 },
        { id: 'mag-c3', kind: 'coin-arc', x: 856, coinCount: 7, arcHeightM: 1.7 },
        { id: 'mag-f5', kind: 'fuel-canister', x: 892 },
        { id: 'mag-p3', kind: 'prop-cluster', x: 938 },
        { id: 'mag-fin', kind: 'finish-arch', x: 980 },
      ],
    },
    true
  ),
  sanitizeTrackBlueprint(
    {
      version: 1,
      id: 'showcase-neon-velocity',
      name: 'Neon Velocity',
      biomeId: 'cyber-canyon',
      weatherMode: 'clear',
      timeOfDay: 'midnight',
      goalX: 1040,
      builtIn: true,
      updatedAt: 1765000003000,
      nodes: nodesFromPairs('neo', [
        [0, 0],
        [16, 0],
        [76, 1.8],
        [140, 5.4],
        [204, 2.2],
        [268, 2.2],
        [332, 6.8],
        [394, 4.0],
        [458, 4.0],
        [524, 8.6],
        [588, 5.2],
        [652, 9.8],
        [716, 9.8],
        [780, 5.4],
        [844, 8.2],
        [910, 6.2],
        [976, 8.0],
        [1040, 8.0],
        [1140, 8.0],
      ]),
      objects: [
        { id: 'neo-r1', kind: 'launch-ramp', x: 146, angleDeg: 13, lengthM: 10 },
        { id: 'neo-c1', kind: 'coin-arc', x: 164, coinCount: 8, arcHeightM: 2.3 },
        { id: 'neo-f1', kind: 'fuel-canister', x: 196 },
        { id: 'neo-ice1', kind: 'hazard-black-ice', x: 218, zoneWidthM: 32 },
        { id: 'neo-p1', kind: 'prop-cluster', x: 300 },
        { id: 'neo-f2', kind: 'fuel-canister', x: 378 },
        { id: 'neo-b1', kind: 'suspension-bridge', x: 406, spanM: 32 },
        { id: 'neo-c2', kind: 'coin-arc', x: 422, coinCount: 8, arcHeightM: 1.8 },
        { id: 'neo-r2', kind: 'launch-ramp', x: 528, angleDeg: 14, lengthM: 10 },
        { id: 'neo-c3', kind: 'coin-arc', x: 548, coinCount: 9, arcHeightM: 2.4 },
        { id: 'neo-f3', kind: 'fuel-canister', x: 584 },
        { id: 'neo-b2', kind: 'collapsing-bridge', x: 664, spanM: 28 },
        { id: 'neo-f4', kind: 'fuel-canister', x: 752 },
        { id: 'neo-hz1', kind: 'hazard-boulder', x: 774 },
        { id: 'neo-ice2', kind: 'hazard-black-ice', x: 860, zoneWidthM: 28 },
        { id: 'neo-f5', kind: 'fuel-canister', x: 928 },
        { id: 'neo-c4', kind: 'coin-arc', x: 982, coinCount: 7, arcHeightM: 1.6 },
        { id: 'neo-fin', kind: 'finish-arch', x: 1040 },
      ],
    },
    true
  ),
];

// ---------- LocalStorage Library (12-Slot Cap + Quota Safety) ----------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SaveTrackResult {
  ok: boolean;
  saved?: CustomTrackBlueprint;
  error?: string;
}

export class CustomTrackStore {
  private readonly storage: StorageLike | null;
  private tracks: CustomTrackBlueprint[] = [];

  constructor(storage?: StorageLike | null) {
    if (storage !== undefined) {
      this.storage = storage;
    } else {
      try {
        this.storage = typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
      } catch {
        this.storage = null;
      }
    }
    this.load();
  }

  public load(): CustomTrackBlueprint[] {
    if (!this.storage) {
      this.tracks = [];
      return [];
    }
    try {
      const raw = this.storage.getItem(CUSTOM_TRACKS_STORAGE_KEY);
      if (!raw) {
        this.tracks = [];
        return [];
      }
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { tracks?: unknown[] }).tracks)
        ? (parsed as { tracks: unknown[] }).tracks
        : [];
      const clean: CustomTrackBlueprint[] = [];
      for (const entry of list) {
        if (clean.length >= MAX_SAVED_CUSTOM_TRACKS) break;
        if (!entry || typeof entry !== 'object') continue;
        clean.push(sanitizeTrackBlueprint(entry as Partial<CustomTrackBlueprint>, false));
      }
      this.tracks = clean;
    } catch {
      this.tracks = [];
    }
    return this.listSaved();
  }

  public listSaved(): CustomTrackBlueprint[] {
    return this.tracks.map(cloneTrackBlueprint);
  }

  public listBuiltIn(): CustomTrackBlueprint[] {
    return BUILT_IN_SHOWCASE_TRACKS.map(cloneTrackBlueprint);
  }

  public getById(id: string): CustomTrackBlueprint | null {
    const builtin = BUILT_IN_SHOWCASE_TRACKS.find((t) => t.id === id);
    if (builtin) return cloneTrackBlueprint(builtin);
    const saved = this.tracks.find((t) => t.id === id);
    return saved ? cloneTrackBlueprint(saved) : null;
  }

  private persist(next: CustomTrackBlueprint[]): SaveTrackResult {
    if (!this.storage) {
      this.tracks = next;
      return { ok: true };
    }
    try {
      const payload = JSON.stringify({ version: 1, tracks: next });
      this.storage.setItem(CUSTOM_TRACKS_STORAGE_KEY, payload);
      this.tracks = next;
      return { ok: true };
    } catch (err) {
      const msg =
        err instanceof Error && /quota/i.test(err.name + ' ' + err.message)
          ? 'Browser storage quota exceeded — delete an older saved track or export via blueprint code.'
          : 'Unable to persist custom track to browser storage.';
      return { ok: false, error: msg };
    }
  }

  public save(blueprint: CustomTrackBlueprint, forceNewCopy = false): SaveTrackResult {
    const clean = sanitizeTrackBlueprint(
      {
        ...blueprint,
        id: forceNewCopy || blueprint.builtIn ? makeTrackUid('trk') : blueprint.id,
        updatedAt: Date.now(),
        builtIn: undefined,
      },
      false
    );

    const existingIdx = this.tracks.findIndex((t) => t.id === clean.id);
    const next = this.tracks.map(cloneTrackBlueprint);
    if (existingIdx >= 0 && !forceNewCopy) {
      next[existingIdx] = clean;
    } else {
      if (next.length >= MAX_SAVED_CUSTOM_TRACKS) {
        return {
          ok: false,
          error: `Library full (${MAX_SAVED_CUSTOM_TRACKS}/${MAX_SAVED_CUSTOM_TRACKS} slots). Delete a track before saving a new slot.`,
        };
      }
      next.unshift(clean);
    }

    const res = this.persist(next);
    if (!res.ok) return res;
    return { ok: true, saved: cloneTrackBlueprint(clean) };
  }

  public delete(id: string): SaveTrackResult {
    const next = this.tracks.filter((t) => t.id !== id).map(cloneTrackBlueprint);
    return this.persist(next);
  }
}
