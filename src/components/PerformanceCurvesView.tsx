import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { A_ADDR, B_ADDR, C_ADDR, E_ADDR, LEADERS } from '../engine/copyLogic';
import {
  simulateCopyPortfolioCurve,
  type CopySimulationOptions,
  type Leader1yStats,
} from '../engine/performanceCurve';
import type { ConsoleStatus, LeaderPerformance1yResponse } from '../types/console';
import { fmtSignedUsd, fmtUsd } from '../utils/format';

interface PerformanceCurvesViewProps {
  token: string;
  status: ConsoleStatus;
}

const LEADER_META: Record<
  string,
  { short: string; color: string; role: string; defaultPct: number }
> = {
  [A_ADDR]: {
    short: 'A_2312',
    color: '#10b981',
    role: '3.3年均衡底仓',
    defaultPct: 30,
  },
  [B_ADDR]: {
    short: 'B_7f1e',
    color: '#38bdf8',
    role: '宏观加密空头对冲',
    defaultPct: 25,
  },
  [C_ADDR]: {
    short: 'C_15',
    color: '#a78bfa',
    role: '纯加密震荡常青减震器',
    defaultPct: 25,
  },
  [E_ADDR]: {
    short: 'E_7',
    color: '#f59e0b',
    role: '美股指数与科技爆发核',
    defaultPct: 20,
  },
};

function formatCompactPct(val: number): string {
  const sign = val > 0 ? '+' : '';
  if (Math.abs(val) >= 1000) {
    return `${sign}${val.toLocaleString('en-US', { maximumFractionDigits: 0 })}%`;
  }
  return `${sign}${val.toFixed(1)}%`;
}

function formatAxisValue(val: number, unit: 'pct' | 'usd'): string {
  if (unit === 'usd') {
    if (Math.abs(val) >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
    if (Math.abs(val) >= 10_000) return `$${(val / 1_000).toFixed(1)}k`;
    return `$${Math.round(val).toLocaleString('en-US')}`;
  }
  return formatCompactPct(val);
}

interface IndividualLeaderChartProps {
  leader: Leader1yStats;
  color: string;
  role: string;
  weightPct: number;
}

function IndividualLeaderCurveCard({
  leader,
  color,
  role,
  weightPct,
}: IndividualLeaderChartProps) {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const pts = leader.points;

  const width = 420;
  const height = 164;
  const padL = 50;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const { minY, maxY, coords, zeroY } = useMemo(() => {
    if (pts.length === 0) {
      return { minY: -20, maxY: 100, coords: [], zeroY: padT + innerH * 0.8 };
    }
    const vals = pts.map((p) => p.returnPct);
    const rawMin = Math.min(0, ...vals);
    const rawMax = Math.max(10, ...vals);
    const span = rawMax - rawMin || 10;
    const min = rawMin - span * 0.08;
    const max = rawMax + span * 0.08;

    const toX = (i: number) =>
      pts.length > 1 ? padL + (i / (pts.length - 1)) * innerW : padL + innerW / 2;
    const toY = (v: number) => padT + ((max - v) / (max - min)) * innerH;

    return {
      minY: min,
      maxY: max,
      coords: pts.map((p, i) => ({ x: toX(i), y: toY(p.returnPct), pt: p })),
      zeroY: toY(0),
    };
  }, [pts, innerH, innerW]);

  const activePoint =
    hoverIdx !== null && coords[hoverIdx]
      ? coords[hoverIdx]
      : coords.length > 0
        ? coords[coords.length - 1]
        : null;

  const linePath =
    coords.length > 0
      ? coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
      : '';

  const areaPath =
    coords.length > 1
      ? `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + innerH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + innerH).toFixed(1)} Z`
      : '';

  const yTicks = [maxY, (maxY + minY) / 2, minY];

  return (
    <div className="bg-[#101622] border border-white/10 rounded-xl p-5 flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="w-2.5 h-2.5 rounded-sm shrink-0"
              style={{ backgroundColor: color }}
              aria-hidden="true"
            />
            <h3 className="text-sm font-semibold text-white truncate">{leader.name}</h3>
          </div>
          <div className="text-xs text-slate-400 mt-1">
            {role} · 当前跟仓配比 {weightPct.toFixed(0)}%
          </div>
        </div>
        <div className="text-right font-mono tabular-nums shrink-0">
          <div className={`text-sm font-bold ${leader.return1yPct >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
            {formatCompactPct(leader.return1yPct)}
          </div>
          <div className="text-[11px] text-slate-400">
            回撤 -{leader.maxDrawdownPct.toFixed(1)}%
          </div>
        </div>
      </div>

      {/* SVG Chart */}
      <div className="relative select-none">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto overflow-visible"
          role="img"
          aria-label={`${leader.name} 一年收益曲线`}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.25" />
              <stop offset="100%" stopColor={color} stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {yTicks.map((val, i) => {
            const y = padT + ((maxY - val) / (maxY - minY)) * innerH;
            return (
              <g key={i}>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={y}
                  y2={y}
                  stroke="rgba(255,255,255,0.06)"
                  strokeWidth="1"
                />
                <text
                  x={padL - 6}
                  y={y + 3}
                  textAnchor="end"
                  fill="#94a3b8"
                  fontSize="10"
                  className="font-mono"
                >
                  {formatCompactPct(val)}
                </text>
              </g>
            );
          })}

          <path d={areaPath} fill={`url(#${gradId})`} />
          <path
            d={linePath}
            fill="none"
            stroke={color}
            strokeWidth="2"
            strokeLinejoin="round"
          />

          {activePoint && (
            <circle
              cx={activePoint.x}
              cy={activePoint.y}
              r="4.5"
              fill={color}
              stroke="#101622"
              strokeWidth="1.5"
            />
          )}

          {/* Hover hit targets */}
          {coords.map((c, idx) => {
            const colW = innerW / Math.max(1, coords.length - 1);
            return (
              <rect
                key={idx}
                x={Math.max(padL, c.x - colW / 2)}
                y={padT}
                width={Math.max(4, colW)}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(idx)}
              />
            );
          })}
        </svg>
      </div>

      {/* Hover Footer Info */}
      <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 pt-2 border-t border-white/6">
        <span>日期: <strong className="text-white">{activePoint?.pt.date ?? '--'}</strong></span>
        <span>收益: <strong className={activePoint && activePoint.pt.returnPct >= 0 ? 'text-emerald-400' : 'text-red-400'}>{activePoint ? formatCompactPct(activePoint.pt.returnPct) : '--'}</strong></span>
        <span>净利: <strong className="text-white">{activePoint ? fmtSignedUsd(activePoint.pt.pnl) : '--'}</strong></span>
      </div>
    </div>
  );
}

export function PerformanceCurvesView({ token, status }: PerformanceCurvesViewProps) {
  const [data, setData] = useState<LeaderPerformance1yResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const configuredEquity =
    status.account.configured && (status.account.equity ?? 0) >= 50
      ? Math.round(status.account.equity ?? 2000)
      : null;

  const [initialCapital, setInitialCapital] = useState<number>(configuredEquity ?? 2000);
  const [simMode, setSimMode] = useState<CopySimulationOptions['mode']>('fleet_4core');
  const [rebalanceMode, setRebalanceMode] =
    useState<CopySimulationOptions['rebalanceMode']>('dynamic_rebalance');
  const [applyFeeDrag, setApplyFeeDrag] = useState<boolean>(false);
  const [customPcts, setCustomPcts] = useState<Record<string, number>>({
    [A_ADDR]: 30,
    [B_ADDR]: 25,
    [C_ADDR]: 25,
    [E_ADDR]: 20,
  });

  const [yUnit, setYUnit] = useState<'pct' | 'usd'>('pct');
  const [showOverlayLeaders, setShowOverlayLeaders] = useState<boolean>(false);
  const [useLogScale, setUseLogScale] = useState<boolean>(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const mainGradId = useId();
  const ddGradId = useId();

  const fetchPerformance = useCallback(
    async (force = false) => {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`/api/leader_performance_1y${force ? '?force=true' : ''}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = (await res.json()) as LeaderPerformance1yResponse;
        if (!res.ok || !json.ok) {
          setError(json.error || '拉取 1 年曲线数据失败');
        } else {
          setData(json);
        }
      } catch {
        setError('网络请求异常，请检查服务器连接');
      } finally {
        setLoading(false);
      }
    },
    [token]
  );

  useEffect(() => {
    void fetchPerformance(false);
  }, [fetchPerformance]);

  const simResult = useMemo(() => {
    if (!data || data.timeline.length === 0) return null;
    return simulateCopyPortfolioCurve(data.timeline, {
      initialCapitalUsd: initialCapital,
      mode: simMode,
      customWeights: customPcts,
      rebalanceMode,
      applyFeeDrag,
      monthlyFeeDragPct: 1.45,
    });
  }, [data, initialCapital, simMode, customPcts, rebalanceMode, applyFeeDrag]);

  const activeWeightMap = useMemo<Record<string, number>>(() => {
    if (simMode === 'dual') {
      return { [A_ADDR]: 33, [B_ADDR]: 34, [C_ADDR]: 33, [E_ADDR]: 0 };
    }
    if (simMode === 'custom') {
      const sum =
        Math.max(0, customPcts[A_ADDR] ?? 0) +
        Math.max(0, customPcts[B_ADDR] ?? 0) +
        Math.max(0, customPcts[C_ADDR] ?? 0) +
        Math.max(0, customPcts[E_ADDR] ?? 0);
      if (sum <= 0) return { [A_ADDR]: 30, [B_ADDR]: 25, [C_ADDR]: 25, [E_ADDR]: 20 };
      return {
        [A_ADDR]: (Math.max(0, customPcts[A_ADDR] ?? 0) / sum) * 100,
        [B_ADDR]: (Math.max(0, customPcts[B_ADDR] ?? 0) / sum) * 100,
        [C_ADDR]: (Math.max(0, customPcts[C_ADDR] ?? 0) / sum) * 100,
        [E_ADDR]: (Math.max(0, customPcts[E_ADDR] ?? 0) / sum) * 100,
      };
    }
    if (simMode === 'auto_hysteresis' && simResult && simResult.points.length > 0) {
      const lastW = simResult.points[simResult.points.length - 1].weights;
      return {
        [A_ADDR]: (lastW[A_ADDR] ?? 0) * 100,
        [B_ADDR]: (lastW[B_ADDR] ?? 0) * 100,
        [C_ADDR]: (lastW[C_ADDR] ?? 0) * 100,
        [E_ADDR]: (lastW[E_ADDR] ?? 0) * 100,
      };
    }
    return { [A_ADDR]: 30, [B_ADDR]: 25, [C_ADDR]: 25, [E_ADDR]: 20 };
  }, [simMode, customPcts, simResult]);

  // Main synthesized chart geometry
  const chartGeom = useMemo(() => {
    const pts = simResult?.points ?? [];
    const width = 980;
    const mainH = 300;
    const ddH = 88;
    const padL = 74;
    const padR = 20;
    const padT = 18;
    const padB = 26;
    const innerW = width - padL - padR;
    const innerH = mainH - padT - padB;

    if (pts.length < 2) {
      return {
        width,
        mainH,
        ddH,
        padL,
        padR,
        padT,
        padB,
        innerW,
        innerH,
        pts: [],
        yTicks: [] as number[],
        toX: () => padL,
        toY: () => padT,
        portPath: '',
        portArea: '',
        overlayPaths: {} as Record<string, string>,
        ddPath: '',
        ddArea: '',
        ddMin: -30,
      };
    }

    const transformVal = (rawVal: number): number => {
      if (!useLogScale) return rawVal;
      if (yUnit === 'usd') {
        return Math.log10(Math.max(10, rawVal));
      }
      return Math.log10(Math.max(0.05, 1 + rawVal / 100));
    };

    const getPortRaw = (p: (typeof pts)[number]) =>
      yUnit === 'usd' ? p.portfolioEquityUsd : p.portfolioReturnPct;

    const getLeaderRaw = (p: (typeof pts)[number], addr: string) => {
      const pct = p.leaderReturnsPct[addr] ?? 0;
      return yUnit === 'usd' ? initialCapital * (1 + pct / 100) : pct;
    };

    const allRawVals: number[] = pts.map(getPortRaw);
    if (showOverlayLeaders) {
      for (const addr of Object.keys(LEADERS)) {
        for (const p of pts) allRawVals.push(getLeaderRaw(p, addr));
      }
    }

    const rawMin = Math.min(yUnit === 'usd' ? initialCapital * 0.9 : 0, ...allRawVals);
    const rawMax = Math.max(yUnit === 'usd' ? initialCapital * 1.1 : 20, ...allRawVals);

    const tMin = transformVal(rawMin);
    const tMax = transformVal(rawMax);
    const tSpan = tMax - tMin || 1;
    const yLo = tMin - tSpan * 0.06;
    const yHi = tMax + tSpan * 0.08;

    const toX = (i: number) => padL + (i / (pts.length - 1)) * innerW;
    const toY = (rawVal: number) => {
      const tv = transformVal(rawVal);
      return padT + ((yHi - tv) / (yHi - yLo)) * innerH;
    };

    const portPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(getPortRaw(p)).toFixed(1)}`)
      .join(' ');
    const portArea = `${portPath} L${toX(pts.length - 1).toFixed(1)},${(padT + innerH).toFixed(1)} L${toX(0).toFixed(1)},${(padT + innerH).toFixed(1)} Z`;

    const overlayPaths: Record<string, string> = {};
    if (showOverlayLeaders) {
      for (const addr of Object.keys(LEADERS)) {
        overlayPaths[addr] = pts
          .map(
            (p, i) =>
              `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(getLeaderRaw(p, addr)).toFixed(1)}`
          )
          .join(' ');
      }
    }

    const tickCount = 5;
    const yTicks: number[] = [];
    for (let k = 0; k < tickCount; k++) {
      const frac = k / (tickCount - 1);
      const tv = yHi - frac * (yHi - yLo);
      if (useLogScale) {
        if (yUnit === 'usd') yTicks.push(Math.pow(10, tv));
        else yTicks.push((Math.pow(10, tv) - 1) * 100);
      } else {
        yTicks.push(tv);
      }
    }

    const ddMin = Math.min(-5, ...pts.map((p) => p.drawdownPct));
    const ddTop = 8;
    const ddInnerH = ddH - 22;
    const toDdY = (ddPct: number) => ddTop + (ddPct / ddMin) * ddInnerH;
    const ddCoords = pts.map((p, i) => ({ x: toX(i), y: toDdY(p.drawdownPct) }));
    const ddPath = ddCoords
      .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(' ');
    const ddArea = `M${ddCoords[0].x.toFixed(1)},${ddTop} ${ddCoords.map((c) => `L${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')} L${ddCoords[ddCoords.length - 1].x.toFixed(1)},${ddTop} Z`;

    return {
      width,
      mainH,
      ddH,
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      pts,
      yTicks,
      toX,
      toY,
      portPath,
      portArea,
      overlayPaths,
      ddPath,
      ddArea,
      ddMin,
    };
  }, [simResult, yUnit, showOverlayLeaders, useLogScale, initialCapital]);

  const activeSimIdx =
    hoverIdx !== null && chartGeom.pts[hoverIdx]
      ? hoverIdx
      : chartGeom.pts.length > 0
        ? chartGeom.pts.length - 1
        : null;
  const activeSimPoint = activeSimIdx !== null ? chartGeom.pts[activeSimIdx] : null;

  const customSum =
    Object.values(customPcts).reduce((a, b) => a + Math.max(0, b), 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-white">
            四位大神 1 年真实收益曲线 & 按比例跟仓合成回测
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            直连 Hyperliquid allTime 净值与累计盈亏序列 · Modified Dietz TWR 剔除大神自身充提干扰
            {data?.cachedAtStr ? ` · 数据快照 ${data.cachedAtStr}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchPerformance(true)}
          disabled={loading}
          className="px-3.5 py-2 rounded-lg bg-[#101622] hover:bg-white/5 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? '正在拉取 1 年数据...' : '强制刷新 1 年曲线'}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300"
        >
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-72 bg-[#101622] border border-white/10 rounded-xl animate-pulse"
              />
            ))}
          </div>
          <div className="h-[460px] bg-[#101622] border border-white/10 rounded-xl animate-pulse" />
        </div>
      ) : data ? (
        <>
          {/* Section 1: Four Individual 1-Year Leader Curves */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">
                01. 四位大神各自 1 年真实收益曲线（独立视角）
              </h3>
              <span className="text-xs text-slate-400 font-mono tabular-nums">
                区间 {data.leaders[0]?.startDate} ~ {data.leaders[0]?.endDate}（365 天）
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {data.leaders.map((leader) => {
                const meta = LEADER_META[leader.address] ?? {
                  short: leader.name,
                  color: '#60a5fa',
                  role: '跟单核心',
                  defaultPct: 0,
                };
                return (
                  <IndividualLeaderCurveCard
                    key={leader.address}
                    leader={leader}
                    color={meta.color}
                    role={meta.role}
                    weightPct={activeWeightMap[leader.address] ?? meta.defaultPct}
                  />
                );
              })}
            </div>
          </section>

          {/* Section 2: Synthesized Proportional Copy-Trading 1-Year Curve */}
          {simResult && (
            <section className="bg-[#101622] border border-white/10 rounded-xl p-5 space-y-5">
              {/* Top Title + View Toggles */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-4">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    02. 合成按比例跟仓 1 年收益曲线（A + B + C + D 舰队组合）
                  </h3>
                  <p className="text-xs text-slate-400 mt-1">
                    模拟在过去 365 天按选定配比同步跟随四位大神的组合净值与最大回撤表现
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 p-1 bg-[#090d14] border border-white/10 rounded-lg text-xs">
                    <button
                      type="button"
                      onClick={() => setYUnit('pct')}
                      className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors ${
                        yUnit === 'pct' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      收益率 (%)
                    </button>
                    <button
                      type="button"
                      onClick={() => setYUnit('usd')}
                      className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors ${
                        yUnit === 'usd' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      模拟净值 ($)
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowOverlayLeaders((v) => !v)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                      showOverlayLeaders
                        ? 'bg-blue-600/20 border-blue-500/40 text-blue-300'
                        : 'bg-[#090d14] border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {showOverlayLeaders ? '隐藏单核对比线' : '叠加四位大神对比'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setUseLogScale((v) => !v)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
                      useLogScale
                        ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                        : 'bg-[#090d14] border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {useLogScale ? '对数坐标 (Log)' : '线性坐标'}
                  </button>
                </div>
              </div>

              {/* Controls Bar */}
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pb-4 border-b border-white/10 text-xs">
                {/* Initial Capital */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-400 whitespace-nowrap">起始本金:</span>
                  {[1000, 1500, 2000, 3000, 5000].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setInitialCapital(amt)}
                      className={`px-2.5 py-1 rounded-md font-mono tabular-nums border whitespace-nowrap transition-colors ${
                        initialCapital === amt
                          ? 'bg-blue-600 border-blue-500 text-white'
                          : 'bg-[#090d14] border-white/10 text-slate-300 hover:text-white'
                      }`}
                    >
                      ${amt.toLocaleString('en-US')}
                    </button>
                  ))}
                  {configuredEquity !== null && (
                    <button
                      type="button"
                      onClick={() => setInitialCapital(configuredEquity)}
                      className={`px-2.5 py-1 rounded-md font-mono tabular-nums border whitespace-nowrap transition-colors ${
                        initialCapital === configuredEquity
                          ? 'bg-blue-600 border-blue-500 text-white'
                          : 'bg-[#090d14] border-white/10 text-blue-300 hover:text-white'
                      }`}
                    >
                      我的净值 ${configuredEquity}
                    </button>
                  )}
                  <input
                    type="number"
                    min={50}
                    step={100}
                    aria-label="起始跟单本金"
                    value={initialCapital}
                    onChange={(e) => setInitialCapital(Math.max(50, Number(e.target.value) || 50))}
                    className="w-24 px-2.5 py-1 rounded-md bg-[#090d14] border border-white/15 font-mono tabular-nums text-white focus:outline-none focus:border-blue-500"
                  />
                </div>

                {/* Weight Allocation Preset */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-400 whitespace-nowrap">跟仓比例:</span>
                  <div className="flex flex-wrap items-center gap-1 p-1 bg-[#090d14] border border-white/10 rounded-lg">
                    {(
                      [
                        { id: 'fleet_4core', label: '4核舰队 30/25/25/20' },
                        { id: 'dual', label: '均衡3核 33/34/33' },
                        { id: 'auto_hysteresis', label: '自动滞回档位' },
                        { id: 'custom', label: '自定义比例' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSimMode(m.id)}
                        className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors ${
                          simMode === m.id
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Rebalance + Fee */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setRebalanceMode((m) =>
                        m === 'dynamic_rebalance' ? 'independent_buckets' : 'dynamic_rebalance'
                      )
                    }
                    className="px-2.5 py-1.5 rounded-md bg-[#090d14] border border-white/10 text-slate-300 hover:text-white whitespace-nowrap"
                  >
                    模式: {rebalanceMode === 'dynamic_rebalance' ? '随净值动态配比' : '分仓独立复利'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setApplyFeeDrag((v) => !v)}
                    className={`px-2.5 py-1.5 rounded-md border whitespace-nowrap transition-colors ${
                      applyFeeDrag
                        ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                        : 'bg-[#090d14] border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {applyFeeDrag ? '已扣保守费率 (-1.45%/月)' : '原始链上毛收益'}
                  </button>
                </div>
              </div>

              {/* Custom weights input row when custom mode selected */}
              {simMode === 'custom' && (
                <div className="flex flex-wrap items-center gap-4 pb-4 border-b border-white/10 text-xs">
                  {[A_ADDR, B_ADDR, C_ADDR, E_ADDR].map((addr) => {
                    const meta = LEADER_META[addr];
                    return (
                      <label key={addr} className="flex items-center gap-2 text-slate-300">
                        <span
                          className="w-2 h-2 rounded-sm"
                          style={{ backgroundColor: meta.color }}
                          aria-hidden="true"
                        />
                        <span>{meta.short} (%)</span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={customPcts[addr] ?? 0}
                          onChange={(e) =>
                            setCustomPcts((prev) => ({
                              ...prev,
                              [addr]: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                          className="w-16 px-2 py-1 rounded bg-[#090d14] border border-white/15 font-mono tabular-nums text-white"
                        />
                      </label>
                    );
                  })}
                  <span className="text-slate-400 font-mono tabular-nums">
                    输入合计 {customSum.toFixed(0)}%（计算时自动归一化为 100%）
                  </span>
                </div>
              )}

              {/* 4-Column Quantitative Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-slate-400">1 年模拟期末净值</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
                    {fmtUsd(simResult.finalEquityUsd)}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-emerald-400 mt-0.5">
                    净盈利 {fmtSignedUsd(simResult.netProfitUsd)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">合成 1 年累计收益率</div>
                  <div
                    className={`text-xl font-bold font-mono tabular-nums mt-1 ${
                      simResult.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {formatCompactPct(simResult.totalReturnPct)}
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                    起投 {fmtUsd(simResult.initialCapitalUsd, 0)} ·{' '}
                    {activeWeightMap[A_ADDR].toFixed(0)}/{activeWeightMap[B_ADDR].toFixed(0)}/
                    {activeWeightMap[C_ADDR].toFixed(0)}/{activeWeightMap[E_ADDR].toFixed(0)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">合成历史最大回撤</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-red-400 mt-1">
                    -{simResult.maxDrawdownPct.toFixed(1)}%
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                    收益回撤比 (Calmar) {simResult.calmarRatio.toFixed(1)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-400">周期胜率 & 极端波动</div>
                  <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
                    {simResult.winPeriodRatePct}%
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-400 mt-0.5">
                    {simResult.positivePeriods}/{simResult.totalPeriods} 期盈利 · 最差{' '}
                    <span className="text-red-400">{simResult.worstPeriodPct.toFixed(1)}%</span>
                  </div>
                </div>
              </div>

              {/* Hover Inspector Line */}
              <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-white/8 text-xs font-mono tabular-nums">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-slate-400">
                    日期 <strong className="text-white">{activeSimPoint?.date ?? '--'}</strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>
                    合成净值{' '}
                    <strong className="text-emerald-400">
                      {activeSimPoint ? fmtUsd(activeSimPoint.portfolioEquityUsd) : '--'}
                    </strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>
                    合成收益{' '}
                    <strong
                      className={
                        activeSimPoint && activeSimPoint.portfolioReturnPct >= 0
                          ? 'text-emerald-400'
                          : 'text-red-400'
                      }
                    >
                      {activeSimPoint ? formatCompactPct(activeSimPoint.portfolioReturnPct) : '--'}
                    </strong>
                  </span>
                  <span aria-hidden="true" className="text-slate-600">·</span>
                  <span>
                    当时回撤{' '}
                    <strong className="text-red-400">
                      {activeSimPoint ? `${activeSimPoint.drawdownPct.toFixed(1)}%` : '--'}
                    </strong>
                  </span>
                </div>
                {activeSimPoint && (
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                    {[A_ADDR, B_ADDR, C_ADDR, E_ADDR].map((addr) => (
                      <span key={addr}>
                        <span style={{ color: LEADER_META[addr].color }}>
                          {LEADER_META[addr].short}
                        </span>{' '}
                        {formatCompactPct(activeSimPoint.leaderReturnsPct[addr] ?? 0)} (
                        {((activeSimPoint.weights[addr] ?? 0) * 100).toFixed(0)}%)
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Main Synthesized Equity/Return Curve + Underwater Drawdown Strip */}
              <div className="space-y-2 select-none">
                <svg
                  viewBox={`0 0 ${chartGeom.width} ${chartGeom.mainH}`}
                  className="w-full h-auto overflow-visible"
                  role="img"
                  aria-label="合成按比例跟仓一年收益曲线"
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  <defs>
                    <linearGradient id={mainGradId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.26" />
                      <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  {chartGeom.yTicks.map((val, i) => {
                    const y = chartGeom.toY(val);
                    return (
                      <g key={i}>
                        <line
                          x1={chartGeom.padL}
                          x2={chartGeom.width - chartGeom.padR}
                          y1={y}
                          y2={y}
                          stroke="rgba(255,255,255,0.06)"
                          strokeWidth="1"
                        />
                        <text
                          x={chartGeom.padL - 8}
                          y={y + 3.5}
                          textAnchor="end"
                          fill="#94a3b8"
                          fontSize="11"
                          className="font-mono"
                        >
                          {formatAxisValue(val, yUnit)}
                        </text>
                      </g>
                    );
                  })}

                  {showOverlayLeaders &&
                    [A_ADDR, B_ADDR, C_ADDR, E_ADDR].map((addr) => (
                      <path
                        key={addr}
                        d={chartGeom.overlayPaths[addr]}
                        fill="none"
                        stroke={LEADER_META[addr].color}
                        strokeWidth="1.5"
                        strokeOpacity="0.75"
                        strokeDasharray="4 2"
                      />
                    ))}

                  <path d={chartGeom.portArea} fill={`url(#${mainGradId})`} />
                  <path
                    d={chartGeom.portPath}
                    fill="none"
                    stroke="#10b981"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                  />

                  {activeSimIdx !== null && activeSimPoint && (
                    <>
                      <line
                        x1={chartGeom.toX(activeSimIdx)}
                        x2={chartGeom.toX(activeSimIdx)}
                        y1={chartGeom.padT}
                        y2={chartGeom.padT + chartGeom.innerH}
                        stroke="rgba(255,255,255,0.28)"
                        strokeDasharray="3 3"
                        strokeWidth="1"
                      />
                      <circle
                        cx={chartGeom.toX(activeSimIdx)}
                        cy={chartGeom.toY(
                          yUnit === 'usd'
                            ? activeSimPoint.portfolioEquityUsd
                            : activeSimPoint.portfolioReturnPct
                        )}
                        r="5"
                        fill="#10b981"
                        stroke="#090d14"
                        strokeWidth="2"
                      />
                    </>
                  )}

                  {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                    const idx = Math.min(
                      chartGeom.pts.length - 1,
                      Math.round(frac * (chartGeom.pts.length - 1))
                    );
                    const p = chartGeom.pts[idx];
                    if (!p) return null;
                    return (
                      <text
                        key={frac}
                        x={chartGeom.toX(idx)}
                        y={chartGeom.mainH - 6}
                        textAnchor={frac === 0 ? 'start' : frac === 1 ? 'end' : 'middle'}
                        fill="#64748b"
                        fontSize="11"
                        className="font-mono"
                      >
                        {p.date}
                      </text>
                    );
                  })}

                  {chartGeom.pts.map((p, idx) => {
                    const colW = chartGeom.innerW / Math.max(1, chartGeom.pts.length - 1);
                    return (
                      <rect
                        key={p.t}
                        x={Math.max(chartGeom.padL, chartGeom.toX(idx) - colW / 2)}
                        y={chartGeom.padT}
                        width={Math.max(4, colW)}
                        height={chartGeom.innerH}
                        fill="transparent"
                        onMouseEnter={() => setHoverIdx(idx)}
                      />
                    );
                  })}
                </svg>

                {/* Underwater Drawdown Chart */}
                <div className="pt-2 border-t border-white/8">
                  <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                    <span>合成组合水下回撤走势 (Drawdown)</span>
                    <span className="font-mono tabular-nums text-red-400">
                      最大回撤 -{simResult.maxDrawdownPct.toFixed(1)}%
                    </span>
                  </div>
                  <svg
                    viewBox={`0 0 ${chartGeom.width} ${chartGeom.ddH}`}
                    className="w-full h-auto overflow-visible"
                    role="img"
                    aria-label="合成组合回撤曲线"
                  >
                    <defs>
                      <linearGradient id={ddGradId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#ef4444" stopOpacity="0.06" />
                        <stop offset="100%" stopColor="#ef4444" stopOpacity="0.34" />
                      </linearGradient>
                    </defs>
                    <line
                      x1={chartGeom.padL}
                      x2={chartGeom.width - chartGeom.padR}
                      y1={8}
                      y2={8}
                      stroke="rgba(255,255,255,0.1)"
                      strokeWidth="1"
                    />
                    <text
                      x={chartGeom.padL - 8}
                      y={12}
                      textAnchor="end"
                      fill="#64748b"
                      fontSize="10"
                      className="font-mono"
                    >
                      0%
                    </text>
                    <text
                      x={chartGeom.padL - 8}
                      y={chartGeom.ddH - 12}
                      textAnchor="end"
                      fill="#f87171"
                      fontSize="10"
                      className="font-mono"
                    >
                      {chartGeom.ddMin.toFixed(0)}%
                    </text>
                    <path d={chartGeom.ddArea} fill={`url(#${ddGradId})`} />
                    <path d={chartGeom.ddPath} fill="none" stroke="#ef4444" strokeWidth="1.5" />
                    {activeSimIdx !== null && (
                      <line
                        x1={chartGeom.toX(activeSimIdx)}
                        x2={chartGeom.toX(activeSimIdx)}
                        y1={8}
                        y2={chartGeom.ddH - 14}
                        stroke="rgba(255,255,255,0.22)"
                        strokeDasharray="2 2"
                      />
                    )}
                  </svg>
                </div>
              </div>

              {/* Legend & Methodology Footnote */}
              <div className="pt-3 border-t border-white/8 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="inline-flex items-center gap-1.5 text-slate-200">
                    <span className="w-3 h-0.5 bg-emerald-400 inline-block" aria-hidden="true" />
                    合成跟仓曲线
                  </span>
                  {showOverlayLeaders &&
                    [A_ADDR, B_ADDR, C_ADDR, E_ADDR].map((addr) => (
                      <span key={addr} className="inline-flex items-center gap-1.5">
                        <span
                          className="w-3 h-0.5 inline-block"
                          style={{ backgroundColor: LEADER_META[addr].color }}
                          aria-hidden="true"
                        />
                        {LEADER_META[addr].short}
                      </span>
                    ))}
                </div>
                <div className="text-[11px] font-mono tabular-nums">
                  {simResult.reached3000Date
                    ? `达成 $3,000 里程碑日期: ${simResult.reached3000Date}`
                    : '未达 $3,000 线'}
                  {' · '}
                  {simResult.reached4000Date
                    ? `达成 $4,000 全回本线: ${simResult.reached4000Date}`
                    : '未达 $4,000 线'}
                </div>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                说明：四位大神单核曲线依据 Hyperliquid 主网公开 <code className="font-mono">portfolio.allTime</code> 过去 365 天净值与累计盈亏，使用 Modified Dietz 时间加权公式剥离外部充提影响后计算；实盘中本引擎另设有 <code className="font-mono">initEquity / 1.5</code> 分母保护、$10.5 最小下单门槛及动态杠杆封顶，历史模拟收益不代表未来实盘保障。
              </p>
            </section>
          )}
        </>
      ) : null}
    </div>
  );
}
