import { PackTelemetrySummary } from './types';

function ordinal(rank: number): string {
  if (rank === 1) return '1ST';
  if (rank === 2) return '2ND';
  if (rank === 3) return '3RD';
  return `${rank}TH`;
}

export class RaceTelemetryTower {
  private readonly panelEl: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private readonly metricsEl: HTMLElement;
  private lastRenderHtml = '';

  constructor(container: HTMLElement) {
    this.panelEl = document.createElement('aside');
    this.panelEl.dataset.el = 'race-timing-tower';
    this.panelEl.setAttribute('aria-label', 'Broadcast Race Timing Tower');
    this.panelEl.className =
      'fixed right-3 sm:right-5 bottom-28 sm:bottom-32 z-10 hidden w-[262px] hud-glass-strong rounded-2xl p-2.5 pointer-events-none select-none';
    this.panelEl.innerHTML = `
      <div class="flex items-center justify-between border-b border-white/10 pb-1.5 mb-1.5">
        <span class="text-[10px] font-black tracking-[0.18em] uppercase text-cyan-300">Pack Timing</span>
        <span class="text-[9px] font-bold uppercase tracking-wider text-slate-400">Live Splits</span>
      </div>
      <div data-tower="rows" class="flex flex-col gap-1"></div>
      <div data-tower="metrics" class="mt-2 pt-1.5 border-t border-white/10 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-slate-300 tabular-nums"></div>
    `;
    container.appendChild(this.panelEl);
    this.rowsEl = this.panelEl.querySelector('[data-tower="rows"]')!;
    this.metricsEl = this.panelEl.querySelector('[data-tower="metrics"]')!;
  }

  public update(summary: PackTelemetrySummary, visible: boolean): void {
    const show = visible && summary.totalCars > 1;
    this.panelEl.classList.toggle('hidden', !show);
    this.panelEl.classList.toggle('block', show);
    if (!show) return;

    const rowsHtml = summary.standings
      .map((s) => {
        const gapTxt =
          s.rank === 1
            ? '<span class="text-amber-300 font-extrabold">LEAD</span>'
            : `-${Math.round(s.gapMeters)}m`;
        const nitroDot = s.nitroActive
          ? '<span class="w-1.5 h-1.5 rounded-full bg-cyan-400 shrink-0"></span>'
          : '<span class="w-1.5 h-1.5 rounded-full bg-slate-700 shrink-0"></span>';
        return `
          <div class="flex items-center justify-between gap-1.5 px-1.5 py-1 rounded-lg text-[10px] ${s.isPlayer ? 'bg-cyan-500/15 border border-cyan-400/35 text-white font-bold' : 'bg-slate-900/55 text-slate-200'}">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="w-6 font-black text-amber-300">${ordinal(s.rank)}</span>
              <span class="w-1.5 h-3 rounded-sm shrink-0" style="background:${s.colorHex}"></span>
              <span class="truncate">${s.name}</span>
              ${nitroDot}
            </div>
            <div class="flex items-center gap-1.5 tabular-nums shrink-0">
              <span class="text-[9px] px-1 rounded bg-white/8 text-cyan-200 font-bold">${s.statusTag}</span>
              <span class="w-9 text-right">${Math.round(s.speedKmh)}</span>
              <span class="w-10 text-right">${gapTxt}</span>
            </div>
          </div>
        `;
      })
      .join('');

    const metricsHtml = `
      <div>Peak: <strong class="text-white">${Math.round(summary.peakSpeedKmh)} km/h</strong></div>
      <div class="text-right">Air: <strong class="text-white">${summary.airTimeTotal.toFixed(1)}s</strong></div>
      <div>Bridges: <strong class="text-white">${summary.bridgesCrossed}</strong></div>
      <div class="text-right">Overtakes: <strong class="text-emerald-300">${summary.overtakes}</strong></div>
    `;

    const combined = `${rowsHtml}|${metricsHtml}`;
    if (combined !== this.lastRenderHtml) {
      this.lastRenderHtml = combined;
      this.rowsEl.innerHTML = rowsHtml;
      this.metricsEl.innerHTML = metricsHtml;
    }
  }

  public renderSprintBreakdownHtml(summary: PackTelemetrySummary): string {
    if (summary.totalCars <= 1) return '';
    return `
      <div class="mt-3 rounded-xl bg-slate-900/75 border border-white/10 p-3 text-left">
        <div class="text-[10px] font-extrabold uppercase tracking-[0.18em] text-amber-300 mb-2">4-Car Telemetry Breakdown</div>
        <div class="grid grid-cols-5 text-[10px] font-bold uppercase text-slate-400 border-b border-white/10 pb-1 mb-1">
          <span>Driver</span>
          <span class="text-right">Peak</span>
          <span class="text-right">Air</span>
          <span class="text-right">Bridges</span>
          <span class="text-right">Passes</span>
        </div>
        ${summary.standings
          .map(
            (s) => `
          <div class="grid grid-cols-5 text-[11px] py-0.5 tabular-nums ${s.isPlayer ? 'text-cyan-200 font-bold' : 'text-slate-300'}">
            <span class="truncate">${s.name}</span>
            <span class="text-right">${Math.round(s.peakSpeedKmh)}</span>
            <span class="text-right">${s.airTimeTotal.toFixed(1)}s</span>
            <span class="text-right">${s.bridgesCrossed}</span>
            <span class="text-right">${s.overtakes}</span>
          </div>
        `
          )
          .join('')}
      </div>
    `;
  }

  public dispose(): void {
    this.panelEl.remove();
  }
}
