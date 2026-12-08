import {
  AIStateLabel,
  AiPersonalityId,
  BiomeId,
  CollectibleItem,
  LookAheadSample,
  ProAxleTelemetry,
  ProTelemetryFrame,
  ResolutionScale,
  TelemetrySurfaceTag,
} from './types';
import { VehiclePhysics } from './physics';
import { PredictiveAutoplay } from './autoplay';
import { CHUNK_WIDTH, terrainHeightAt } from './terrain';
import { getWetPatchSpansForChunk, isPointOnWetPatch } from './weather';

export function classifyWheelSurface(
  grounded: boolean,
  worldX: number,
  biomeId: BiomeId,
  weatherDynamic: boolean,
  onBlackIce = false
): TelemetrySurfaceTag {
  if (!grounded) return 'AIR';
  if (onBlackIce) return 'ICE';
  if (!weatherDynamic) return 'DRY';
  const chunkIdx = Math.floor(worldX / CHUNK_WIDTH);
  const spans = getWetPatchSpansForChunk(chunkIdx);
  const wet = isPointOnWetPatch(worldX, 0, spans);
  if (wet > 0.15) {
    return biomeId === 'aurora' ? 'ICE' : 'WET';
  }
  return 'DRY';
}

export interface ExtendedProTelemetryFrame extends ProTelemetryFrame {
  aiPersonality?: AiPersonalityId;
}

export function buildProTelemetryFrame(
  physics: VehiclePhysics,
  ai: PredictiveAutoplay,
  aiState: AIStateLabel,
  biomeId: BiomeId,
  weatherDynamic: boolean,
  collectibles: readonly CollectibleItem[],
  lookAheadScratch?: LookAheadSample[],
  aiPersonality?: AiPersonalityId,
  onBlackIce = false
): ExtendedProTelemetryFrame {
  const axles: ProAxleTelemetry[] = [];
  let maxSlip = 0;
  let anyIce = false;
  let anyWet = false;
  let anyGrounded = false;
  let totalTractionDemand = 0;

  for (let i = 0; i < physics.wheels.length; i++) {
    const w = physics.wheels[i];
    const normComp = Math.max(0, Math.min(1, w.compression / Math.max(0.05, w.spec.maxCompression)));
    const surf = classifyWheelSurface(w.grounded, w.worldX, biomeId, weatherDynamic, onBlackIce);
    if (w.grounded) {
      anyGrounded = true;
      if (surf === 'ICE') anyIce = true;
      else if (surf === 'WET') anyWet = true;
    }
    if (w.slipRatio > maxSlip) maxSlip = w.slipRatio;
    totalTractionDemand += w.grounded ? Math.min(1, 0.32 + w.slipRatio * 1.45) : 0;

    axles.push({
      id: w.spec.id.toUpperCase(),
      compression: normComp,
      grounded: w.grounded,
      slipRatio: w.slipRatio,
      normalForce: w.normalForce,
      surface: surf,
    });
  }

  const surfaceTag: TelemetrySurfaceTag = !anyGrounded
    ? 'AIR'
    : anyIce
      ? 'ICE'
      : anyWet
        ? 'WET'
        : 'DRY';

  const tractionPct = anyGrounded
    ? Math.max(0, Math.min(100, Math.round((totalTractionDemand / physics.wheels.length) * 100)))
    : 0;

  const lookAhead = ai.sampleLookAheadPoints(physics.x, lookAheadScratch);

  const upcomingFuels: Array<{ dx: number; y: number }> = [];
  for (let i = 0; i < collectibles.length; i++) {
    const c = collectibles[i];
    if (!c.collected && c.type === 'fuel') {
      const dx = c.x - physics.x;
      if (dx >= -6 && dx <= 48) {
        upcomingFuels.push({ dx, y: c.y });
      }
    }
  }

  return {
    axles,
    maxSlip,
    tractionPct,
    surfaceTag,
    torquePct: physics.lastTorquePct,
    nitroActive: physics.nitroActive,
    nitroPct: physics.getNitroNorm(),
    gLong: physics.lastLongG,
    gVert: physics.lastVertG,
    speedKmh: Math.hypot(physics.vx, physics.vy) * 3.6,
    rpmNorm: Math.max(0, Math.min(1, (physics.rpm - 1100) / 7100)),
    vehicleX: physics.x,
    vehicleY: physics.y,
    vehicleAngle: physics.angle,
    aiState,
    aiPersonality,
    lookAhead,
    upcomingFuels,
  };
}

const PANEL_CSS_W = 428;
const PANEL_CSS_H = 170;
const G_TRAIL_LEN = 24;
const SPARK_LEN = 180; // 3 seconds at 60 Hz

export class ProTelemetryHud {
  public visible = false;

  private readonly panelEl: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  // Pre-allocated ring buffers (zero GC per frame)
  private readonly peakHold = new Float32Array(3);
  private readonly gTrailX = new Float32Array(G_TRAIL_LEN);
  private readonly gTrailY = new Float32Array(G_TRAIL_LEN);
  private gTrailCursor = 0;
  private gTrailCount = 0;

  private readonly sparkSpeed = new Float32Array(SPARK_LEN);
  private readonly sparkRpm = new Float32Array(SPARK_LEN);
  private readonly sparkNitro = new Uint8Array(SPARK_LEN);
  private sparkCursor = 0;
  private sparkCount = 0;
  private sparkAccum = 0;

  private readonly terrainSamplesY = new Float32Array(28); // -6m..+48m every 2m
  private lastScaleKey = '';

  constructor(container: HTMLElement) {
    this.panelEl = document.createElement('aside');
    this.panelEl.dataset.el = 'pro-telemetry';
    this.panelEl.setAttribute('aria-label', 'Pro Vehicle Telemetry');
    this.panelEl.className =
      'fixed left-3 sm:left-5 bottom-28 sm:bottom-32 z-10 hidden hud-glass-strong rounded-2xl p-2 pointer-events-none select-none max-w-[calc(100vw-1.5rem)] overflow-hidden';
    this.panelEl.style.width = `${PANEL_CSS_W + 16}px`;

    this.canvas = document.createElement('canvas');
    this.canvas.style.width = `${PANEL_CSS_W}px`;
    this.canvas.style.height = `${PANEL_CSS_H}px`;
    this.canvas.style.display = 'block';
    this.panelEl.appendChild(this.canvas);
    container.appendChild(this.panelEl);

    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Failed to create 2D context for ProTelemetryHud');
    this.ctx = ctx;

    this.syncCanvasDpr(1.0);
  }

  public setVisible(show: boolean): void {
    this.visible = show;
    this.panelEl.classList.toggle('hidden', !show);
    this.panelEl.classList.toggle('block', show);
    document.body.dataset.telemetry = show ? 'on' : 'off';
  }

  public resetHistory(): void {
    this.peakHold.fill(0);
    this.gTrailCursor = 0;
    this.gTrailCount = 0;
    this.sparkCursor = 0;
    this.sparkCount = 0;
    this.sparkAccum = 0;
  }

  public syncCanvasDpr(resolutionScale: ResolutionScale): void {
    const baseDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const dpr = Math.min(3.0, baseDpr * resolutionScale);
    const key = `${dpr.toFixed(2)}`;
    if (key === this.lastScaleKey) return;
    this.lastScaleKey = key;

    this.canvas.width = Math.round(PANEL_CSS_W * dpr);
    this.canvas.height = Math.round(PANEL_CSS_H * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  public update(
    frame: ExtendedProTelemetryFrame | null,
    dt: number,
    resolutionScale: ResolutionScale,
    shouldRender: boolean,
    shiftAboveDamageCard = false
  ): void {
    this.syncCanvasDpr(resolutionScale);
    const active = Boolean(frame) && shouldRender && this.visible;
    this.panelEl.classList.toggle('hidden', !active);
    this.panelEl.classList.toggle('block', active);
    this.panelEl.classList.toggle('bottom-28', !shiftAboveDamageCard);
    this.panelEl.classList.toggle('sm:bottom-32', !shiftAboveDamageCard);
    this.panelEl.classList.toggle('bottom-[218px]', shiftAboveDamageCard);
    this.panelEl.classList.toggle('sm:bottom-[252px]', shiftAboveDamageCard);
    if (!active || !frame) return;

    // Update decaying suspension peak-hold ticks
    for (let i = 0; i < frame.axles.length && i < 3; i++) {
      const c = frame.axles[i].compression;
      if (c >= this.peakHold[i]) {
        this.peakHold[i] = c;
      } else {
        this.peakHold[i] = Math.max(c, this.peakHold[i] - dt * 0.42);
      }
    }

    // Push G-force sample
    this.gTrailX[this.gTrailCursor] = frame.gLong;
    this.gTrailY[this.gTrailCursor] = frame.gVert;
    this.gTrailCursor = (this.gTrailCursor + 1) % G_TRAIL_LEN;
    if (this.gTrailCount < G_TRAIL_LEN) this.gTrailCount++;

    // Sample Speed/RPM sparkline cleanly at ~60Hz
    this.sparkAccum += dt;
    if (this.sparkAccum >= 1 / 60 || this.sparkCount === 0) {
      this.sparkAccum = Math.min(this.sparkAccum, 1 / 30);
      if (this.sparkAccum >= 1 / 60) this.sparkAccum -= 1 / 60;
      this.sparkSpeed[this.sparkCursor] = Math.min(1, frame.speedKmh / 145);
      this.sparkRpm[this.sparkCursor] = frame.rpmNorm;
      this.sparkNitro[this.sparkCursor] = frame.nitroActive ? 1 : 0;
      this.sparkCursor = (this.sparkCursor + 1) % SPARK_LEN;
      if (this.sparkCount < SPARK_LEN) this.sparkCount++;
    }

    this.draw(frame);
  }

  private draw(frame: ExtendedProTelemetryFrame): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, PANEL_CSS_W, PANEL_CSS_H);

    // Subtle divider lines between 3 columns
    ctx.strokeStyle = 'rgba(255,255,255,0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(108, 4);
    ctx.lineTo(108, PANEL_CSS_H - 4);
    ctx.moveTo(260, 4);
    ctx.lineTo(260, PANEL_CSS_H - 4);
    ctx.stroke();

    this.drawAxleSuspension(ctx, frame, 4, 4, 98, PANEL_CSS_H - 8);
    this.drawGripAndSurface(ctx, frame, 114, 4, 140, 44);
    this.drawGForceAndSpark(ctx, frame, 114, 54, 140, PANEL_CSS_H - 58);
    this.drawLookAheadRadar(ctx, frame, 266, 4, 158, PANEL_CSS_H - 8);
  }

  private drawAxleSuspension(
    ctx: CanvasRenderingContext2D,
    frame: ProTelemetryFrame,
    x: number,
    y: number,
    w: number,
    h: number
  ): void {
    ctx.font = '800 9px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    ctx.fillText(`SUSPENSION (${frame.axles.length}X)`, x, y + 9);

    const n = frame.axles.length;
    const barTop = y + 18;
    const barH = h - 42;
    const gap = n === 3 ? 8 : 14;
    const barW = Math.floor((w - gap * (n + 1)) / n);

    for (let i = 0; i < n; i++) {
      const a = frame.axles[i];
      const bx = x + gap + i * (barW + gap);

      // Well background
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, barTop, barW, barH, 4);
      ctx.fill();
      ctx.stroke();

      // Compression fill
      const fillH = Math.max(0, Math.min(barH - 2, a.compression * (barH - 2)));
      const col =
        a.compression > 0.88
          ? '#f43f5e'
          : a.compression > 0.65
            ? '#f59e0b'
            : '#10b981';

      if (fillH > 0.5) {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.roundRect(bx + 1, barTop + barH - 1 - fillH, barW - 2, fillH, 3);
        ctx.fill();
      }

      // White decaying peak-hold tick
      const peakY = barTop + barH - 1 - Math.min(barH - 3, this.peakHold[i] * (barH - 2));
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(bx + 1, peakY, barW - 2, 2);

      // Axle short tag + % + grounded pip
      ctx.font = '700 8px Inter, system-ui, sans-serif';
      ctx.fillStyle = a.grounded ? '#e2e8f0' : '#64748b';
      ctx.textAlign = 'center';
      const label = a.id.slice(0, 3);
      ctx.fillText(label, bx + barW * 0.5, barTop + barH + 11);

      ctx.fillStyle = a.grounded ? col : '#475569';
      ctx.fillText(`${Math.round(a.compression * 100)}%`, bx + barW * 0.5, barTop + barH + 21);
    }
  }

  private drawGripAndSurface(
    ctx: CanvasRenderingContext2D,
    frame: ProTelemetryFrame,
    x: number,
    y: number,
    w: number,
    _h: number
  ): void {
    ctx.font = '800 9px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    ctx.fillText('GRIP & TORQUE', x, y + 9);

    // Surface badge
    const surfColors: Record<TelemetrySurfaceTag, { bg: string; fg: string }> = {
      DRY: { bg: 'rgba(16,185,129,0.2)', fg: '#34d399' },
      WET: { bg: 'rgba(56,189,248,0.22)', fg: '#38bdf8' },
      ICE: { bg: 'rgba(165,243,252,0.25)', fg: '#a5f3fc' },
      AIR: { bg: 'rgba(245,158,11,0.2)', fg: '#fbbf24' },
    };
    const sc = surfColors[frame.surfaceTag];
    ctx.fillStyle = sc.bg;
    ctx.beginPath();
    ctx.roundRect(x + w - 34, y, 34, 14, 4);
    ctx.fill();
    ctx.font = '800 8px Inter, system-ui, sans-serif';
    ctx.fillStyle = sc.fg;
    ctx.textAlign = 'center';
    ctx.fillText(frame.surfaceTag, x + w - 17, y + 10);

    // Traction utilization bar
    const barY = y + 18;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.beginPath();
    ctx.roundRect(x, barY, w, 7, 3.5);
    ctx.fill();

    const slipPct = Math.min(999, Math.round(frame.maxSlip * 100));
    const gripCol = slipPct > 45 ? '#f59e0b' : '#22d3ee';
    ctx.fillStyle = gripCol;
    ctx.beginPath();
    ctx.roundRect(x, barY, Math.max(0, (frame.tractionPct / 100) * w), 7, 3.5);
    ctx.fill();

    // Numeric Slip & Torque/Nitro strip
    ctx.font = '700 9px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(`SLIP ${slipPct}%`, x, barY + 18);

    ctx.textAlign = 'right';
    ctx.fillStyle = frame.nitroActive ? '#38f9ff' : '#fbbf24';
    ctx.fillText(
      frame.nitroActive ? 'NITRO 100%' : `TRQ ${Math.round(frame.torquePct)}%`,
      x + w,
      barY + 18
    );
  }

  private drawGForceAndSpark(
    ctx: CanvasRenderingContext2D,
    frame: ProTelemetryFrame,
    x: number,
    y: number,
    w: number,
    h: number
  ): void {
    // Left half: Circular 2D G-force plot (±2.5G)
    const cx = x + 36;
    const cy = y + 54;
    const r = 34;

    ctx.font = '800 9px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    ctx.fillText('G-FORCE ±2.5G', x, y + 9);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.5, 0, Math.PI * 2);
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.stroke();

    // Trail (24 samples)
    for (let i = 0; i < this.gTrailCount; i++) {
      const idx = (this.gTrailCursor - this.gTrailCount + i + G_TRAIL_LEN) % G_TRAIL_LEN;
      const gx = this.gTrailX[idx];
      const gy = this.gTrailY[idx] - 1.0; // Center 1.0G hover at origin
      const px = cx + Math.max(-1, Math.min(1, gx / 2.5)) * (r - 3);
      const py = cy - Math.max(-1, Math.min(1, gy / 2.5)) * (r - 3);
      const alpha = ((i + 1) / this.gTrailCount) * 0.45;
      ctx.fillStyle = `rgba(34, 211, 238, ${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(px, py, 2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Live G dot
    const livePx = cx + Math.max(-1, Math.min(1, frame.gLong / 2.5)) * (r - 3);
    const livePy = cy - Math.max(-1, Math.min(1, (frame.gVert - 1.0) / 2.5)) * (r - 3);
    ctx.fillStyle = '#38f9ff';
    ctx.beginPath();
    ctx.arc(livePx, livePy, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = '700 8px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#cbd5e1';
    ctx.textAlign = 'center';
    ctx.fillText(`${frame.gLong.toFixed(1)}G / ${frame.gVert.toFixed(1)}G`, cx, y + h - 2);

    // Right half: 3s Speed / RPM dual sparkline
    const sx = x + 76;
    const sw = w - 76;
    const sy = y + 20;
    const sh = h - 32;

    ctx.font = '800 8px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#22d3ee';
    ctx.textAlign = 'left';
    ctx.fillText('SPD', sx, y + 9);
    ctx.fillStyle = frame.nitroActive ? '#f472b6' : '#fbbf24';
    ctx.textAlign = 'right';
    ctx.fillText('RPM', sx + sw, y + 9);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.beginPath();
    ctx.roundRect(sx, sy, sw, sh, 4);
    ctx.fill();
    ctx.stroke();

    if (this.sparkCount > 1) {
      // Speed line (cyan)
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let i = 0; i < this.sparkCount; i++) {
        const idx = (this.sparkCursor - this.sparkCount + i + SPARK_LEN) % SPARK_LEN;
        const px = sx + (i / (SPARK_LEN - 1)) * sw;
        const py = sy + sh - 3 - this.sparkSpeed[idx] * (sh - 6);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      // RPM line (amber or magenta on Nitro)
      ctx.strokeStyle = frame.nitroActive ? '#ff4fd8' : '#f59e0b';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      for (let i = 0; i < this.sparkCount; i++) {
        const idx = (this.sparkCursor - this.sparkCount + i + SPARK_LEN) % SPARK_LEN;
        const px = sx + (i / (SPARK_LEN - 1)) * sw;
        const py = sy + sh - 3 - this.sparkRpm[idx] * (sh - 6);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  }

  private drawLookAheadRadar(
    ctx: CanvasRenderingContext2D,
    frame: ExtendedProTelemetryFrame,
    x: number,
    y: number,
    w: number,
    h: number
  ): void {
    ctx.font = '800 8.5px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'left';
    ctx.fillText('AI RADAR', x, y + 9);

    // AI state badge top-right
    const stateCol =
      frame.aiState === 'MANUAL'
        ? '#94a3b8'
        : frame.aiState === 'TIP RECOVERY' || frame.aiState === 'BOULDER EVADE'
          ? '#fb7185'
          : frame.aiState.startsWith('RUN-UP') || frame.aiState === 'BRIDGE SPRINT'
            ? '#fbbf24'
            : frame.aiState === 'ICE FEATHER'
              ? '#38bdf8'
              : '#34d399';
    ctx.font = '800 8px Inter, system-ui, sans-serif';
    ctx.fillStyle = stateCol;
    ctx.textAlign = 'right';
    ctx.fillText(frame.aiState, x + w, y + 9, w - 50);

    const rx = x;
    const ry = y + 18;
    const rw = w;
    const rh = h - 32;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, 6);
    ctx.fill();
    ctx.stroke();

    // Sample terrain -6m to +48m every 2m (28 points)
    let minH = frame.vehicleY;
    let maxH = frame.vehicleY;
    for (let i = 0; i < 28; i++) {
      const dx = -6 + i * 2;
      const ty = terrainHeightAt(frame.vehicleX + dx);
      this.terrainSamplesY[i] = ty;
      if (ty < minH) minH = ty;
      if (ty > maxH) maxH = ty;
    }
    const spanY = Math.max(8, maxH - minH + 4.5);
    const baseMinY = minH - 1.5;

    const toPxX = (dx: number) => rx + ((dx + 6) / 54) * rw;
    const toPxY = (wy: number) => ry + rh - 6 - ((wy - baseMinY) / spanY) * (rh - 14);

    // Fill subtle terrain silhouette
    ctx.beginPath();
    ctx.moveTo(toPxX(-6), ry + rh - 1);
    for (let i = 0; i < 28; i++) {
      ctx.lineTo(toPxX(-6 + i * 2), toPxY(this.terrainSamplesY[i]));
    }
    ctx.lineTo(toPxX(48), ry + rh - 1);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.fill();

    // Terrain spline stroke
    ctx.beginPath();
    for (let i = 0; i < 28; i++) {
      const px = toPxX(-6 + i * 2);
      const py = toPxY(this.terrainSamplesY[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Upcoming fuel canister markers
    for (let i = 0; i < frame.upcomingFuels.length; i++) {
      const f = frame.upcomingFuels[i];
      const fx = toPxX(f.dx);
      const fy = toPxY(f.y);
      ctx.fillStyle = '#fb7185';
      ctx.fillRect(fx - 3, fy - 4, 6, 7);
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 7px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('F', fx, fy + 2);
    }

    // 8 Look-Ahead AI sample dots color-coded by slope severity
    for (let i = 0; i < frame.lookAhead.length; i++) {
      const s = frame.lookAhead[i];
      const px = toPxX(s.dx);
      const py = toPxY(s.y);
      const absSlope = Math.abs(s.slope);
      const dotCol =
        absSlope > 0.42
          ? '#f43f5e'
          : absSlope > 0.22
            ? '#f59e0b'
            : '#10b981';
      ctx.fillStyle = dotCol;
      ctx.beginPath();
      ctx.arc(px, py, 2.7, 0, Math.PI * 2);
      ctx.fill();
    }

    // Player vehicle marker at dx=0
    const vx = toPxX(0);
    const vy = toPxY(frame.vehicleY);
    ctx.save();
    ctx.translate(vx, vy);
    ctx.rotate(-frame.vehicleAngle);
    ctx.fillStyle = '#38f9ff';
    ctx.fillRect(-5, -2.5, 10, 5);
    ctx.restore();

    ctx.font = '700 8px Inter, system-ui, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'left';
    const persTag =
      frame.aiPersonality === 'stunt-showman'
        ? 'AI: STUNT'
        : frame.aiPersonality === 'speedrunner'
          ? 'AI: SPEED'
          : frame.aiPersonality === 'safe-explorer'
            ? 'AI: SAFE'
            : '-6m';
    ctx.fillText(persTag, rx, y + h);
    ctx.textAlign = 'right';
    ctx.fillText('+48m LOOKAHEAD', rx + rw, y + h);
  }
}
