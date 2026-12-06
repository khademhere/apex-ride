import {
  BenchmarkRecommendation,
  BenchmarkReport,
  BiomeId,
  DamageModelId,
  GameModeId,
  GraphicsPreset,
  HazardConfig,
  PackRaceConfig,
  ResolutionScale,
  TimeOfDayMode,
  WeatherMode,
} from './types';

export const BENCHMARK_DURATION_SEC = 60.0;
export const BENCHMARK_WARMUP_SEC = 2.0;
export const BENCHMARK_SEED = 'BENCH-ULTRA';
const MAX_SAMPLE_CAPACITY = 12000;

export function recommendAutoTuneSettings(
  avgFps: number,
  onePercentLowFps: number,
  isSoftwareGl: boolean,
  currentPreset: GraphicsPreset,
  currentScale: ResolutionScale
): BenchmarkRecommendation {
  if (isSoftwareGl) {
    return {
      recommendedPreset: 'high',
      recommendedScale: 1.0,
      reason: 'Software WebGL detected — High 1.0× maintains optimal frame stability.',
    };
  }
  if (avgFps >= 58 && onePercentLowFps >= 45) {
    if (currentPreset === 'cinema' && currentScale === 2.0) {
      return {
        recommendedPreset: 'cinema',
        recommendedScale: 2.0,
        reason: 'Maxed headroom — Cinema 2.0× supersampling runs silky smooth.',
      };
    }
    if (avgFps >= 92 && onePercentLowFps >= 68) {
      return {
        recommendedPreset: 'cinema',
        recommendedScale: currentScale < 1.5 ? 1.5 : 2.0,
        reason: 'Strong GPU headroom — safe to elevate to Cinema supersampling.',
      };
    }
    return {
      recommendedPreset: currentPreset === 'high' ? 'ultra' : currentPreset,
      recommendedScale: currentScale,
      reason: 'Ideal 60+ FPS balance locked with clean 1% low stability.',
    };
  }
  if (avgFps >= 42 && onePercentLowFps >= 30) {
    const nextScale: ResolutionScale = currentScale > 1.5 ? 1.5 : currentScale > 1.0 ? 1.0 : 1.0;
    return {
      recommendedPreset: currentPreset === 'cinema' ? 'ultra' : currentPreset,
      recommendedScale: nextScale,
      reason: 'Stepping scale/preset down slightly locks smooth 60 FPS lows.',
    };
  }
  return {
    recommendedPreset: 'high',
    recommendedScale: 1.0,
    reason: 'Prioritizing responsive 60 Hz simulation — High 1.0× recommended.',
  };
}

export function analyzeBenchmarkMetrics(
  frameTimesMs: Float32Array | readonly number[],
  sampleCount: number,
  durationSec: number,
  seedCode: string,
  gpuName: string,
  isSoftwareGl: boolean,
  preset: GraphicsPreset,
  scale: ResolutionScale,
  renderWidth: number,
  renderHeight: number,
  drawCalls: number,
  triangles: number
): BenchmarkReport {
  const n = Math.max(1, Math.min(sampleCount, frameTimesMs.length));
  const sorted = new Float32Array(n);
  let sumMs = 0;
  let minMs = Infinity;
  let maxMs = 0;

  for (let i = 0; i < n; i++) {
    const v = Math.max(0.5, Math.min(250, frameTimesMs[i]));
    sorted[i] = v;
    sumMs += v;
    if (v < minMs) minMs = v;
    if (v > maxMs) maxMs = v;
  }
  sorted.sort();

  const avgMs = sumMs / n;
  const avgFps = 1000 / Math.max(0.5, avgMs);

  // 1% low and 0.1% low computed from worst tail frame-times
  const idx99 = Math.min(n - 1, Math.max(0, Math.floor(n * 0.99)));
  const idx999 = Math.min(n - 1, Math.max(0, Math.floor(n * 0.999)));
  const onePercentLowFps = 1000 / Math.max(0.5, sorted[idx99]);
  const pointOnePercentLowFps = 1000 / Math.max(0.5, sorted[idx999]);

  // 120-point FPS sparkline downsampled cleanly across recorded run
  const sparkLen = 120;
  const sparklineFps: number[] = [];
  for (let i = 0; i < sparkLen; i++) {
    const s0 = Math.floor((i / sparkLen) * n);
    const s1 = Math.max(s0 + 1, Math.floor(((i + 1) / sparkLen) * n));
    let bucketSum = 0;
    let bucketCount = 0;
    for (let k = s0; k < s1 && k < n; k++) {
      bucketSum += Math.max(0.5, frameTimesMs[k]);
      bucketCount++;
    }
    const fps = 1000 / Math.max(0.5, bucketSum / Math.max(1, bucketCount));
    sparklineFps.push(Math.round(fps * 10) / 10);
  }

  return {
    timestamp: Date.now(),
    durationSec,
    seedCode,
    gpuName,
    isSoftwareGl,
    preset,
    scale,
    renderWidth,
    renderHeight,
    totalFrames: n,
    avgFps: Math.round(avgFps * 10) / 10,
    onePercentLowFps: Math.round(onePercentLowFps * 10) / 10,
    pointOnePercentLowFps: Math.round(pointOnePercentLowFps * 10) / 10,
    minFrameMs: Math.round(minMs * 100) / 100,
    maxFrameMs: Math.round(maxMs * 100) / 100,
    drawCalls,
    triangles,
    sparklineFps,
    recommendation: recommendAutoTuneSettings(
      avgFps,
      onePercentLowFps,
      isSoftwareGl,
      preset,
      scale
    ),
  };
}

export interface BenchmarkSnapshotState {
  biomeId: BiomeId;
  gameMode: GameModeId;
  seedCode: string;
  weatherMode: WeatherMode;
  timeOfDayMode: TimeOfDayMode;
  packConfig: PackRaceConfig;
  hazardConfig: HazardConfig;
  cameraMode: 'action' | 'chase' | 'side' | 'director';
  autoplay: boolean;
  damageModel?: DamageModelId;
}

export interface BenchmarkCallbacks {
  onApplyAutoTune: (preset: GraphicsPreset, scale: ResolutionScale) => void;
  onAbort: () => void;
  onReportClose: () => void;
}

export class BenchmarkController {
  public running = false;
  public scorecardOpen = false;
  public elapsedSec = 0;
  public savedState: BenchmarkSnapshotState | null = null;
  public lastReport: BenchmarkReport | null = null;

  // Zero-GC pre-allocated frame-time ring array
  private readonly frameTimes = new Float32Array(MAX_SAMPLE_CAPACITY);
  private sampleCount = 0;

  private readonly cb: BenchmarkCallbacks;
  private readonly barEl: HTMLElement;
  private readonly barProgressEl: HTMLElement;
  private readonly barTimeEl: HTMLElement;
  private readonly barPhaseEl: HTMLElement;
  private readonly abortBtn: HTMLButtonElement;

  private readonly modalEl: HTMLElement;
  private readonly cardBodyEl: HTMLElement;

  constructor(container: HTMLElement, callbacks: BenchmarkCallbacks) {
    this.cb = callbacks;

    // Top-center subtle benchmark progress strip
    this.barEl = document.createElement('div');
    this.barEl.dataset.el = 'benchmark-bar';
    this.barEl.className =
      'fixed top-4 left-1/2 -translate-x-1/2 z-40 hidden items-center gap-3 hud-glass-strong rounded-xl px-4 py-2 pointer-events-auto';
    this.barEl.innerHTML = `
      <span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0"></span>
      <div class="flex flex-col min-w-[190px]">
        <div class="flex items-center justify-between text-[10px] font-black tracking-wider uppercase">
          <span class="text-amber-300">60s Stress Benchmark</span>
          <span data-bench="time" class="tabular-nums text-white">0.0 / 60.0s</span>
        </div>
        <div class="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden mt-1">
          <div data-bench="progress" class="h-full bg-amber-400 transition-[width] duration-100" style="width:0%"></div>
        </div>
        <div data-bench="phase" class="text-[9px] text-slate-300 uppercase tracking-wider mt-0.5">Warmup 2.0s · Seed BENCH-ULTRA</div>
      </div>
      <button data-bench="abort" type="button" class="cursor-pointer px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/40 text-rose-200 text-[10px] font-bold uppercase tracking-wider">
        Abort [Esc]
      </button>
    `;
    container.appendChild(this.barEl);

    this.barProgressEl = this.barEl.querySelector('[data-bench="progress"]')!;
    this.barTimeEl = this.barEl.querySelector('[data-bench="time"]')!;
    this.barPhaseEl = this.barEl.querySelector('[data-bench="phase"]')!;
    this.abortBtn = this.barEl.querySelector('[data-bench="abort"]')!;
    this.abortBtn.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.cb.onAbort();
    });

    // Liquid-Glass Scorecard Modal
    this.modalEl = document.createElement('div');
    this.modalEl.dataset.el = 'benchmark-scorecard';
    this.modalEl.className =
      'fixed inset-0 z-50 hidden items-center justify-center bg-slate-950/75 p-4 pointer-events-auto';
    this.modalEl.innerHTML = `<div data-bench="card" class="w-full max-w-2xl hud-glass-strong rounded-3xl p-6 text-slate-100 shadow-2xl"></div>`;
    container.appendChild(this.modalEl);
    this.cardBodyEl = this.modalEl.querySelector('[data-bench="card"]')!;
  }

  public start(snapshot: BenchmarkSnapshotState): void {
    this.running = true;
    this.scorecardOpen = false;
    this.elapsedSec = 0;
    this.sampleCount = 0;
    this.savedState = snapshot;
    this.closeScorecard(false);

    this.barEl.classList.remove('hidden');
    this.barEl.classList.add('flex');
    this.syncProgressUi();
  }

  public stop(): BenchmarkSnapshotState | null {
    this.running = false;
    this.barEl.classList.add('hidden');
    this.barEl.classList.remove('flex');
    const snap = this.savedState;
    this.savedState = null;
    return snap;
  }

  public recordFrame(rawDtSec: number): boolean {
    if (!this.running) return false;
    this.elapsedSec += rawDtSec;

    if (this.elapsedSec >= BENCHMARK_WARMUP_SEC && this.sampleCount < MAX_SAMPLE_CAPACITY) {
      this.frameTimes[this.sampleCount++] = rawDtSec * 1000;
    }

    this.syncProgressUi();
    return this.elapsedSec >= BENCHMARK_DURATION_SEC;
  }

  public getSweepTimeSec(): number {
    // Full 60s ToD sweep across Golden Hour -> Twilight -> Midnight -> Dawn -> Golden
    const norm = Math.max(0, Math.min(1, this.elapsedSec / BENCHMARK_DURATION_SEC));
    return norm * 150;
  }

  private syncProgressUi(): void {
    const pct = Math.max(0, Math.min(100, (this.elapsedSec / BENCHMARK_DURATION_SEC) * 100));
    this.barProgressEl.style.width = `${pct.toFixed(1)}%`;
    this.barTimeEl.textContent = `${Math.min(60, this.elapsedSec).toFixed(1)} / 60.0s`;
    if (this.elapsedSec < BENCHMARK_WARMUP_SEC) {
      this.barPhaseEl.textContent = 'Warmup 2.0s (Excluded from percentiles)';
    } else {
      const todLabels = ['Golden Hour', 'Twilight', 'Midnight', 'Dawn'];
      const phaseIdx = Math.min(3, Math.floor((this.elapsedSec / BENCHMARK_DURATION_SEC) * 4));
      this.barPhaseEl.textContent = `Sampling (${this.sampleCount} frames) · ${todLabels[phaseIdx]}`;
    }
  }

  public finalizeReport(
    gpuName: string,
    isSoftwareGl: boolean,
    preset: GraphicsPreset,
    scale: ResolutionScale,
    renderWidth: number,
    renderHeight: number,
    drawCalls: number,
    triangles: number
  ): BenchmarkReport {
    const report = analyzeBenchmarkMetrics(
      this.frameTimes,
      this.sampleCount,
      Math.max(1, this.elapsedSec - BENCHMARK_WARMUP_SEC),
      BENCHMARK_SEED,
      gpuName,
      isSoftwareGl,
      preset,
      scale,
      renderWidth,
      renderHeight,
      drawCalls,
      triangles
    );
    this.lastReport = report;
    return report;
  }

  public openScorecard(report: BenchmarkReport): void {
    this.lastReport = report;
    this.scorecardOpen = true;
    const rec = report.recommendation;

    // Build 120-pt SVG sparkline polyline
    const W = 540;
    const H = 88;
    const maxFps = Math.max(60, ...report.sparklineFps, report.avgFps * 1.15);
    const pts = report.sparklineFps
      .map((fps, idx) => {
        const px = (idx / Math.max(1, report.sparklineFps.length - 1)) * W;
        const py = H - 6 - (Math.min(maxFps, Math.max(0, fps)) / maxFps) * (H - 12);
        return `${px.toFixed(1)},${py.toFixed(1)}`;
      })
      .join(' ');

    this.cardBodyEl.innerHTML = `
      <div class="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <div class="text-[11px] font-black uppercase tracking-[0.2em] text-amber-400">Benchmark Scorecard · Seed ${report.seedCode}</div>
          <h2 class="text-2xl font-black tracking-tight text-white mt-0.5">${report.preset.toUpperCase()} @ ${report.scale.toFixed(1)}× (${report.renderWidth}×${report.renderHeight})</h2>
          <div class="text-xs text-slate-300 mt-0.5 truncate max-w-md">${report.gpuName}</div>
        </div>
        <button data-score="close" type="button" class="cursor-pointer px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold uppercase tracking-wider text-slate-100">
          Close [Esc]
        </button>
      </div>

      <div class="grid grid-cols-3 gap-3 mt-4">
        <div class="rounded-2xl bg-slate-900/80 border border-white/10 p-3.5 text-center">
          <div class="text-[10px] font-bold uppercase tracking-widest text-slate-400">Average FPS</div>
          <div class="text-3xl font-black tabular-nums text-cyan-300 mt-1">${report.avgFps.toFixed(1)}</div>
        </div>
        <div class="rounded-2xl bg-slate-900/80 border border-white/10 p-3.5 text-center">
          <div class="text-[10px] font-bold uppercase tracking-widest text-slate-400">1% Low FPS</div>
          <div class="text-3xl font-black tabular-nums text-amber-300 mt-1">${report.onePercentLowFps.toFixed(1)}</div>
        </div>
        <div class="rounded-2xl bg-slate-900/80 border border-white/10 p-3.5 text-center">
          <div class="text-[10px] font-bold uppercase tracking-widest text-slate-400">0.1% Low FPS</div>
          <div class="text-3xl font-black tabular-nums text-rose-300 mt-1">${report.pointOnePercentLowFps.toFixed(1)}</div>
        </div>
      </div>

      <div class="grid grid-cols-4 gap-2 mt-3 text-[11px]">
        <div class="rounded-xl bg-slate-900/60 border border-white/8 px-3 py-2 flex justify-between"><span class="text-slate-400">Frames</span><span class="font-bold tabular-nums">${report.totalFrames}</span></div>
        <div class="rounded-xl bg-slate-900/60 border border-white/8 px-3 py-2 flex justify-between"><span class="text-slate-400">Min ms</span><span class="font-bold tabular-nums">${report.minFrameMs}</span></div>
        <div class="rounded-xl bg-slate-900/60 border border-white/8 px-3 py-2 flex justify-between"><span class="text-slate-400">Calls</span><span class="font-bold tabular-nums">${report.drawCalls}</span></div>
        <div class="rounded-xl bg-slate-900/60 border border-white/8 px-3 py-2 flex justify-between"><span class="text-slate-400">Tris</span><span class="font-bold tabular-nums">${(report.triangles / 1000).toFixed(1)}k</span></div>
      </div>

      <div class="mt-4 rounded-2xl bg-slate-900/80 border border-white/10 p-3">
        <div class="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
          <span>60s Frame-Rate Timeline (120 samples)</span>
          <span>Peak Scale: ${Math.round(maxFps)} FPS</span>
        </div>
        <svg viewBox="0 0 ${W} ${H}" class="w-full h-20 overflow-visible">
          <line x1="0" y1="${H - 6 - (60 / maxFps) * (H - 12)}" x2="${W}" y2="${H - 6 - (60 / maxFps) * (H - 12)}" stroke="rgba(255,255,255,0.16)" stroke-dasharray="4 4" />
          <polyline fill="none" stroke="#38bdf8" stroke-width="2.2" points="${pts}" />
        </svg>
      </div>

      <div class="mt-4 rounded-2xl bg-emerald-500/10 border border-emerald-400/35 p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="text-[10px] font-black uppercase tracking-widest text-emerald-300">GPU Auto-Tuner Recommendation</div>
          <div class="text-xs text-slate-200 mt-0.5">${rec.recommendedPreset.toUpperCase()} @ ${rec.recommendedScale.toFixed(1)}× — ${rec.reason}</div>
        </div>
        <div class="flex items-center gap-2">
          <button data-score="apply" type="button" class="cursor-pointer px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black uppercase tracking-wider transition">
            Apply Auto-Tune
          </button>
          <button data-score="export" type="button" class="cursor-pointer px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black uppercase tracking-wider transition">
            Export 1440×860 PNG
          </button>
        </div>
      </div>
    `;

    this.cardBodyEl.querySelector('[data-score="close"]')?.addEventListener('click', () => {
      this.closeScorecard(true);
    });
    this.cardBodyEl.querySelector('[data-score="apply"]')?.addEventListener('click', () => {
      this.cb.onApplyAutoTune(rec.recommendedPreset, rec.recommendedScale);
      this.closeScorecard(true);
    });
    this.cardBodyEl.querySelector('[data-score="export"]')?.addEventListener('click', () => {
      this.exportReportPng(report);
    });

    this.modalEl.classList.remove('hidden');
    this.modalEl.classList.add('flex');
  }

  public closeScorecard(notify = true): void {
    this.scorecardOpen = false;
    this.modalEl.classList.add('hidden');
    this.modalEl.classList.remove('flex');
    if (notify) {
      this.cb.onReportClose();
    }
  }

  public exportReportPng(report: BenchmarkReport): string {
    const W = 1440;
    const H = 860;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    // Deep slate gradient backdrop
    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#070b14');
    grad.addColorStop(1, '#0f172a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Header
    ctx.fillStyle = '#f59e0b';
    ctx.font = '800 22px system-ui, sans-serif';
    ctx.fillText(`APEX RIDGE // HARDWARE BENCHMARK REPORT (${report.seedCode})`, 64, 72);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 44px system-ui, sans-serif';
    ctx.fillText(
      `${report.preset.toUpperCase()} @ ${report.scale.toFixed(1)}×  (${report.renderWidth}×${report.renderHeight})`,
      64,
      128
    );

    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 22px system-ui, sans-serif';
    ctx.fillText(report.gpuName, 64, 166);

    // 3 Metric cards
    const cards = [
      { label: 'AVERAGE FPS', val: report.avgFps.toFixed(1), col: '#38bdf8' },
      { label: '1% LOW FPS', val: report.onePercentLowFps.toFixed(1), col: '#fbbf24' },
      { label: '0.1% LOW FPS', val: report.pointOnePercentLowFps.toFixed(1), col: '#fb7185' },
    ];
    cards.forEach((c, idx) => {
      const cx = 64 + idx * 448;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(cx, 204, 416, 172, 20);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      ctx.font = '700 18px system-ui, sans-serif';
      ctx.fillText(c.label, cx + 32, 248);

      ctx.fillStyle = c.col;
      ctx.font = '900 72px system-ui, sans-serif';
      ctx.fillText(c.val, cx + 32, 336);
    });

    // Sparkline chart box
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.roundRect(64, 410, 1312, 250, 20);
    ctx.fill();
    ctx.stroke();

    const maxFps = Math.max(60, ...report.sparklineFps, report.avgFps * 1.15);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.beginPath();
    report.sparklineFps.forEach((fps, i) => {
      const px = 96 + (i / Math.max(1, report.sparklineFps.length - 1)) * 1248;
      const py = 628 - (Math.min(maxFps, Math.max(0, fps)) / maxFps) * 184;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Footer auto-tuner summary
    ctx.fillStyle = '#34d399';
    ctx.font = '800 22px system-ui, sans-serif';
    ctx.fillText(
      `AUTO-TUNER: ${report.recommendation.recommendedPreset.toUpperCase()} @ ${report.recommendation.recommendedScale.toFixed(1)}× — ${report.recommendation.reason}`,
      64,
      724
    );

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 20px system-ui, sans-serif';
    ctx.fillText(
      `Frames: ${report.totalFrames} · Min Frame: ${report.minFrameMs}ms · Max Frame: ${report.maxFrameMs}ms · Draw Calls: ${report.drawCalls} · Triangles: ${(report.triangles / 1000).toFixed(1)}k`,
      64,
      776
    );

    const dataUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `apex-ridge-benchmark-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return dataUrl;
  }

  public dispose(): void {
    this.barEl.remove();
    this.modalEl.remove();
  }
}
