import { LEADERS } from './copyLogic';

const DAY_MS = 24 * 3600 * 1000;

export interface LeaderRawPoint {
  t: number;
  av: number;
  pnl: number;
}

export interface Leader1yPoint {
  t: number;
  date: string;
  av: number;
  pnl: number;
  returnPct: number;
  drawdownPct: number;
}

export interface Leader1yStats {
  address: string;
  name: string;
  return1yPct: number;
  finalNav: number;
  maxDrawdownPct: number;
  winRatePct: number;
  positivePeriods: number;
  totalPeriods: number;
  netPnl1yUsd: number;
  startEquityUsd: number;
  endEquityUsd: number;
  startDate: string;
  endDate: string;
  allTimeVolumeUsd: number;
  points: Leader1yPoint[];
}

export interface AlignedTimelineRow {
  t: number;
  date: string;
  navByLeader: Record<string, number>;
  returnPctByLeader: Record<string, number>;
}

export interface SimulatedPortfolioPoint {
  t: number;
  date: string;
  portfolioNav: number;
  portfolioReturnPct: number;
  portfolioEquityUsd: number;
  drawdownPct: number;
  tier: 1 | 2 | 3;
  weights: Record<string, number>;
  leaderReturnsPct: Record<string, number>;
}

export interface CopySimulationResult {
  points: SimulatedPortfolioPoint[];
  initialCapitalUsd: number;
  finalEquityUsd: number;
  netProfitUsd: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  calmarRatio: number;
  winPeriodRatePct: number;
  positivePeriods: number;
  totalPeriods: number;
  bestPeriodPct: number;
  worstPeriodPct: number;
  reached2200Date: string | null;
  reached3000Date: string | null;
  reached4000Date: string | null;
}

export interface CopySimulationOptions {
  initialCapitalUsd: number;
  mode: 'fleet_4core' | 'trio' | 'dual' | 'custom' | 'auto_hysteresis';
  customWeights?: Record<string, number>;
  rebalanceMode: 'dynamic_rebalance' | 'independent_buckets';
  applyFeeDrag: boolean;
  monthlyFeeDragPct?: number;
}

export function formatUtc8Date(tsMs: number): string {
  const d = new Date(tsMs + 8 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function buildRawNavSeries(
  avHistory: [number, string | number][],
  pnlHistory: [number, string | number][]
): { t: number; nav: number; av: number; pnl: number }[] {
  const len = Math.min(avHistory.length, pnlHistory.length);
  if (len === 0) return [];

  const pts: LeaderRawPoint[] = [];
  for (let i = 0; i < len; i++) {
    const t = Number(avHistory[i]?.[0] ?? 0);
    const av = Number(avHistory[i]?.[1] ?? 0);
    const pnl = Number(pnlHistory[i]?.[1] ?? 0);
    if (Number.isFinite(t) && t > 0 && Number.isFinite(av) && Number.isFinite(pnl)) {
      pts.push({ t, av, pnl });
    }
  }
  pts.sort((a, b) => a.t - b.t);
  if (pts.length === 0) return [];

  let nav = 1.0;
  const out: { t: number; nav: number; av: number; pnl: number }[] = [
    { t: pts[0].t, nav: 1.0, av: pts[0].av, pnl: pts[0].pnl },
  ];

  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const dpnl = curr.pnl - prev.pnl;
    const flow = curr.av - prev.av - dpnl;
    const dietzBase = prev.av + 0.5 * flow;
    let r = 0;
    if (prev.av >= 100 && dietzBase >= 200) {
      r = dpnl / dietzBase;
      if (r <= -0.99) r = -0.99;
      if (!Number.isFinite(r)) r = 0;
    }
    nav = nav * (1 + r);
    out.push({ t: curr.t, nav, av: curr.av, pnl: curr.pnl });
  }

  return out;
}

export function interpolateValueAt(
  series: { t: number; val: number }[],
  ts: number
): number {
  if (series.length === 0) return 0;
  if (ts <= series[0].t) return series[0].val;
  if (ts >= series[series.length - 1].t) return series[series.length - 1].val;
  for (let i = 1; i < series.length; i++) {
    if (ts <= series[i].t) {
      const span = series[i].t - series[i - 1].t;
      if (span <= 0) return series[i].val;
      const alpha = (ts - series[i - 1].t) / span;
      return series[i - 1].val + alpha * (series[i].val - series[i - 1].val);
    }
  }
  return series[series.length - 1].val;
}

export function computeLeader1yStats(params: {
  address: string;
  name: string;
  avHistory: [number, string | number][];
  pnlHistory: [number, string | number][];
  startMs: number;
  endMs: number;
  allTimeVolumeUsd?: number;
}): Leader1yStats {
  const rawSeries = buildRawNavSeries(params.avHistory, params.pnlHistory);
  const winPts = rawSeries.filter((p) => p.t >= params.startMs && p.t <= params.endMs);

  if (winPts.length === 0) {
    const fallbackAv = params.avHistory[params.avHistory.length - 1]?.[1] ?? '10000';
    const fallbackPnl = params.pnlHistory[params.pnlHistory.length - 1]?.[1] ?? '0';
    return {
      address: params.address,
      name: params.name,
      return1yPct: 0,
      finalNav: 1.0,
      maxDrawdownPct: 0,
      winRatePct: 0,
      positivePeriods: 0,
      totalPeriods: 0,
      netPnl1yUsd: 0,
      startEquityUsd: Number(fallbackAv),
      endEquityUsd: Number(fallbackAv),
      startDate: formatUtc8Date(params.startMs),
      endDate: formatUtc8Date(params.endMs),
      allTimeVolumeUsd: params.allTimeVolumeUsd ?? 0,
      points: [
        {
          t: params.startMs,
          date: formatUtc8Date(params.startMs),
          av: Number(fallbackAv),
          pnl: Number(fallbackPnl),
          returnPct: 0,
          drawdownPct: 0,
        },
      ],
    };
  }

  const baseNav = winPts[0].nav > 0 ? winPts[0].nav : 1.0;
  const startAv = winPts[0].av;
  const startPnl = winPts[0].pnl;
  const lastAv = winPts[winPts.length - 1].av;
  const lastPnl = winPts[winPts.length - 1].pnl;

  let peakNav = 1.0;
  let maxDd = 0;
  let posCount = 0;
  let totalCount = winPts.length;

  const points: Leader1yPoint[] = winPts.map((p, idx, arr) => {
    const rebasedNav = p.nav / baseNav;
    const returnPct = Number(((rebasedNav - 1) * 100).toFixed(2));
    if (rebasedNav > peakNav) peakNav = rebasedNav;
    const dd = peakNav > 0 ? ((peakNav - rebasedNav) / peakNav) * 100 : 0;
    if (dd > maxDd) maxDd = dd;

    if (idx > 0) {
      const prevRet = (arr[idx - 1].nav / baseNav - 1);
      const curRet = (rebasedNav - 1);
      if (curRet >= prevRet) posCount++;
    }

    return {
      t: p.t,
      date: formatUtc8Date(p.t),
      av: p.av,
      pnl: p.pnl - startPnl,
      returnPct,
      drawdownPct: Number(dd.toFixed(2)),
    };
  });

  const finalPt = points[points.length - 1];
  const finalNav = winPts[winPts.length - 1].nav / baseNav;
  return {
    address: params.address,
    name: params.name,
    return1yPct: Number(((finalNav - 1) * 100).toFixed(2)),
    finalNav,
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    winRatePct: totalCount > 0 ? Number(((posCount / totalCount) * 100).toFixed(1)) : 0,
    positivePeriods: posCount,
    totalPeriods: totalCount,
    netPnl1yUsd: Number((lastPnl - startPnl).toFixed(2)),
    startEquityUsd: Number(startAv.toFixed(2)),
    endEquityUsd: Number(lastAv.toFixed(2)),
    startDate: points[0].date,
    endDate: finalPt.date,
    allTimeVolumeUsd: Number((params.allTimeVolumeUsd ?? 0).toFixed(2)),
    points,
  };
}

export function alignLeaderCurves(
  leaderStats: Leader1yStats[],
  startMs: number,
  endMs: number
): AlignedTimelineRow[] {
  const rawTimestamps = new Set<number>([startMs, endMs]);
  for (const l of leaderStats) {
    for (const p of l.points) {
      if (p.t >= startMs && p.t <= endMs) {
        rawTimestamps.add(p.t);
      }
    }
  }

  const sorted = Array.from(rawTimestamps).sort((a, b) => a - b);
  const compact: number[] = [];
  for (const t of sorted) {
    if (compact.length === 0 || t - compact[compact.length - 1] > 12 * 3600 * 1000) {
      compact.push(t);
    } else if (t === endMs || compact[compact.length - 1] !== startMs) {
      compact[compact.length - 1] = t;
    }
  }
  if (compact[0] !== startMs) compact.unshift(startMs);
  if (compact[compact.length - 1] !== endMs) compact.push(endMs);

  const navSeriesMap: Record<string, { t: number; val: number }[]> = {};
  for (const l of leaderStats) {
    navSeriesMap[l.address] = l.points.map((p) => ({ t: p.t, val: p.av }));
  }

  return compact.map((t) => {
    const navByLeader: Record<string, number> = {};
    const returnPctByLeader: Record<string, number> = {};
    for (const l of leaderStats) {
      const ser = navSeriesMap[l.address];
      const av = ser && ser.length > 0 ? interpolateValueAt(ser, t) : l.startEquityUsd;
      const startAv = l.startEquityUsd > 0 ? l.startEquityUsd : av;
      const nav = av / startAv;
      navByLeader[l.address] = nav;
      returnPctByLeader[l.address] = Number(((nav - 1) * 100).toFixed(2));
    }
    return {
      t,
      date: formatUtc8Date(t),
      navByLeader,
      returnPctByLeader,
    };
  });
}

function normalizeWeightsMap(rawWeights: Record<string, number>): Record<string, number> {
  const keys = Object.keys(LEADERS);
  let sum = 0;
  for (const k of keys) {
    const val = Math.max(0, Number(rawWeights[k] ?? 0));
    sum += val;
  }
  if (sum <= 0) {
    return Object.fromEntries(keys.map((k) => [k, LEADERS[k].triWeight]));
  }
  return Object.fromEntries(keys.map((k) => [k, Math.max(0, Number(rawWeights[k] ?? 0)) / sum]));
}

export function simulateCopyPortfolioCurve(
  timeline: AlignedTimelineRow[],
  options: CopySimulationOptions
): CopySimulationResult {
  const initialCapital = Math.max(10, Number(options.initialCapitalUsd) || 2000);
  const monthlyFeePct = options.applyFeeDrag ? Math.max(0, options.monthlyFeeDragPct ?? 1.45) : 0;

  if (timeline.length === 0) {
    return {
      points: [],
      initialCapitalUsd: initialCapital,
      finalEquityUsd: initialCapital,
      netProfitUsd: 0,
      totalReturnPct: 0,
      maxDrawdownPct: 0,
      calmarRatio: 0,
      winPeriodRatePct: 0,
      positivePeriods: 0,
      totalPeriods: 0,
      bestPeriodPct: 0,
      worstPeriodPct: 0,
      reached2200Date: null,
      reached3000Date: null,
      reached4000Date: null,
    };
  }

  const resolveStaticWeights = (): { weights: Record<string, number>; tier: 1 | 2 | 3 } => {
    if (options.mode === 'dual') {
      const keys = Object.keys(LEADERS);
      const w = { [keys[0]]: 0.33, [keys[1]]: 0.34, [keys[2]]: 0.33 };
      return { weights: w, tier: 2 };
    }
    if (options.mode === 'custom' && options.customWeights) {
      return {
        weights: normalizeWeightsMap(options.customWeights),
        tier: 3,
      };
    }
    return {
      weights: Object.fromEntries(Object.entries(LEADERS).map(([addr, cfg]) => [addr, cfg.triWeight])),
      tier: 3,
    };
  };

  let simEquity = initialCapital;
  let prevTier: 1 | 2 | 3 = 1;
  const staticResolved = resolveStaticWeights();

  const resolveStepWeights = (
    eq: number
  ): { weights: Record<string, number>; tier: 1 | 2 | 3 } => {
    if (options.mode === 'auto_hysteresis') {
      return staticResolved;
    }
    return staticResolved;
  };

  const bucketEquity: Record<string, number> = {};
  const initStep = resolveStepWeights(simEquity);
  for (const addr of Object.keys(LEADERS)) {
    bucketEquity[addr] = initialCapital * (initStep.weights[addr] ?? 0);
  }

  let peakEquity = simEquity;
  let maxDd = 0;
  let posCount = 0;
  let totalCount = 0;
  let bestPeriod = -Infinity;
  let worstPeriod = Infinity;
  let reached3000Date: string | null = simEquity >= 3000 ? timeline[0].date : null;
  let reached4000Date: string | null = simEquity >= 4000 ? timeline[0].date : null;

  const points: SimulatedPortfolioPoint[] = [
    {
      t: timeline[0].t,
      date: timeline[0].date,
      portfolioNav: 1.0,
      portfolioReturnPct: 0,
      portfolioEquityUsd: Number(simEquity.toFixed(2)),
      drawdownPct: 0,
      tier: initStep.tier,
      weights: { ...initStep.weights },
      leaderReturnsPct: { ...timeline[0].returnPctByLeader },
    },
  ];

  for (let i = 1; i < timeline.length; i++) {
    const prevRow = timeline[i - 1];
    const currRow = timeline[i];
    const dtDays = Math.max(0, (currRow.t - prevRow.t) / DAY_MS);
    const feeFactor =
      monthlyFeePct > 0 ? Math.max(0, 1 - (monthlyFeePct / 100) * (dtDays / 30)) : 1;

    const prevEquity = simEquity;
    const stepCfg = resolveStepWeights(prevEquity);
    const activeWeights = stepCfg.weights;

    let periodReturn = 0;
    if (options.rebalanceMode === 'independent_buckets') {
      let nextTotalEq = 0;
      for (const addr of Object.keys(LEADERS)) {
        const prevNav = prevRow.navByLeader[addr] ?? 1.0;
        const currNav = currRow.navByLeader[addr] ?? prevNav;
        const ratio = prevNav > 0 ? currNav / prevNav : 1.0;
        const oldB = bucketEquity[addr] ?? (prevEquity * (activeWeights[addr] ?? 0));
        const newB = oldB * ratio * feeFactor;
        bucketEquity[addr] = newB;
        nextTotalEq += newB;
      }
      periodReturn = prevEquity > 0 ? (nextTotalEq - prevEquity) / prevEquity : 0;
      simEquity = nextTotalEq;
    } else {
      for (const addr of Object.keys(LEADERS)) {
        const prevNav = prevRow.navByLeader[addr] ?? 1.0;
        const currNav = currRow.navByLeader[addr] ?? prevNav;
        const ratio = prevNav > 0 ? currNav / prevNav : 1.0;
        const w = activeWeights[addr] ?? 0;
        periodReturn += w * (ratio - 1);
      }
      simEquity = prevEquity * (1 + periodReturn) * feeFactor;
    }

    const stepRetPct = periodReturn * 100;
    totalCount++;
    if (stepRetPct >= 0) posCount++;
    if (stepRetPct > bestPeriod) bestPeriod = stepRetPct;
    if (stepRetPct < worstPeriod) worstPeriod = stepRetPct;

    if (simEquity > peakEquity) peakEquity = simEquity;
    const dd = peakEquity > 0 ? ((peakEquity - simEquity) / peakEquity) * 100 : 0;
    if (dd > maxDd) maxDd = dd;

    if (!reached3000Date && simEquity >= 3000) reached3000Date = currRow.date;
    if (!reached4000Date && simEquity >= 4000) reached4000Date = currRow.date;

    points.push({
      t: currRow.t,
      date: currRow.date,
      portfolioNav: simEquity / initialCapital,
      portfolioReturnPct: Number((((simEquity / initialCapital) - 1) * 100).toFixed(2)),
      portfolioEquityUsd: Number(simEquity.toFixed(2)),
      drawdownPct: Number(dd.toFixed(2)),
      tier: stepCfg.tier,
      weights: { ...activeWeights },
      leaderReturnsPct: { ...currRow.returnPctByLeader },
    });
  }

  const finalEq = simEquity;
  const netProfit = finalEq - initialCapital;
  const totalReturn = ((finalEq / initialCapital) - 1) * 100;
  const calmar = maxDd > 0 ? Math.abs(totalReturn / maxDd) : totalReturn > 0 ? 99.9 : 0;

  return {
    points,
    initialCapitalUsd: initialCapital,
    finalEquityUsd: Number(finalEq.toFixed(2)),
    netProfitUsd: Number(netProfit.toFixed(2)),
    totalReturnPct: Number(totalReturn.toFixed(2)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    calmarRatio: Number(calmar.toFixed(2)),
    winPeriodRatePct: totalCount > 0 ? Number(((posCount / totalCount) * 100).toFixed(1)) : 0,
    positivePeriods: posCount,
    totalPeriods: totalCount,
    bestPeriodPct: Number(bestPeriod.toFixed(2)),
    worstPeriodPct: Number(worstPeriod.toFixed(2)),
    reached2200Date: reached3000Date,
    reached3000Date,
    reached4000Date,
  };
}
