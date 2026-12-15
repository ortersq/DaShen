import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Filter,
  Layers,
  RefreshCw,
  Search,
  Sparkles,
  Zap,
} from 'lucide-react';
import type {
  DetailedTradeFill,
  DetailedTradesResponse,
  LeaderTradesSummary,
} from '../types/console';
import { fmtSignedUsd, fmtUsd } from '../utils/format';

interface LeaderHistoryViewProps {
  token: string;
}

export function LeaderHistoryView({ token }: LeaderHistoryViewProps) {
  const [data, setData] = useState<DetailedTradesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Filters & State
  const [days, setDays] = useState<number>(30);
  const [selectedLeader, setSelectedLeader] = useState<string>('all');
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [marketFilter, setMarketFilter] = useState<string>('all');
  const [executionFilter, setExecutionFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<string>('time_desc');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);

  async function fetchTrades(force = false) {
    if (!token) return;
    if (force) setRefreshing(true);
    else setLoading(true);
    setError(null);

    try {
      const url = `/api/leader_trades?days=${days}${force ? '&force=true' : ''}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errJson.error ?? `请求失败 (${res.status})`);
      }
      const json = (await res.json()) as DetailedTradesResponse;
      setData(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载大神操作历史失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void fetchTrades(false);
  }, [token, days]);

  // Leaders available (always include all configured leaders from summaries)
  const leadersList = useMemo(() => {
    if (!data) return [];
    const set = new Map<string, string>();
    for (const summary of Object.values(data.summaries ?? {})) {
      if (summary?.leaderAddress) {
        set.set(summary.leaderAddress, summary.leaderName);
      }
    }
    for (const t of data.trades) {
      if (!set.has(t.leaderAddress)) {
        set.set(t.leaderAddress, t.leaderName);
      }
    }
    return Array.from(set.entries()).map(([address, name]) => ({ address, name }));
  }, [data]);

  // Current active summary based on selected leader
  const activeSummary: LeaderTradesSummary | null = useMemo(() => {
    if (!data) return null;
    if (selectedLeader === 'all') return data.summaryAll;
    return data.summaries[selectedLeader] ?? null;
  }, [data, selectedLeader]);

  // Filtered & Sorted Trades
  const filteredTrades = useMemo(() => {
    if (!data?.trades) return [];

    let list = data.trades;

    // Leader filter
    if (selectedLeader !== 'all') {
      list = list.filter((t) => t.leaderAddress === selectedLeader);
    }

    // Market filter
    if (marketFilter === 'main') {
      list = list.filter((t) => !t.isXyz);
    } else if (marketFilter === 'xyz') {
      list = list.filter((t) => t.isXyz);
    }

    // Action filter
    if (actionFilter === 'open_long') {
      list = list.filter((t) => t.action === '开多');
    } else if (actionFilter === 'close_long') {
      list = list.filter((t) => t.action === '平多');
    } else if (actionFilter === 'open_short') {
      list = list.filter((t) => t.action === '开空');
    } else if (actionFilter === 'close_short') {
      list = list.filter((t) => t.action === '平空');
    } else if (actionFilter === 'has_pnl') {
      list = list.filter((t) => t.hasPnl);
    } else if (actionFilter === 'profit') {
      list = list.filter((t) => t.closedPnl > 0.0001);
    } else if (actionFilter === 'loss') {
      list = list.filter((t) => t.closedPnl < -0.0001);
    }

    // Execution filter
    if (executionFilter === 'taker') {
      list = list.filter((t) => t.crossed);
    } else if (executionFilter === 'maker') {
      list = list.filter((t) => !t.crossed);
    }

    // Search query
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (t) =>
          t.coin.toLowerCase().includes(q) ||
          String(t.oid).includes(q) ||
          String(t.tid).includes(q) ||
          t.hash.toLowerCase().includes(q) ||
          t.action.includes(q) ||
          t.leaderName.toLowerCase().includes(q)
      );
    }

    // Sorting
    const sorted = [...list];
    if (sortBy === 'time_desc') {
      sorted.sort((a, b) => b.time - a.time);
    } else if (sortBy === 'time_asc') {
      sorted.sort((a, b) => a.time - b.time);
    } else if (sortBy === 'notional_desc') {
      sorted.sort((a, b) => b.notional - a.notional);
    } else if (sortBy === 'pnl_desc') {
      sorted.sort((a, b) => b.closedPnl - a.closedPnl);
    } else if (sortBy === 'pnl_asc') {
      sorted.sort((a, b) => a.closedPnl - b.closedPnl);
    }

    return sorted;
  }, [data, selectedLeader, marketFilter, actionFilter, executionFilter, searchQuery, sortBy]);

  // Pagination
  const totalItems = filteredTrades.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const currentPageSafe = Math.min(currentPage, totalPages);
  const pagedTrades = useMemo(() => {
    const start = (currentPageSafe - 1) * pageSize;
    return filteredTrades.slice(start, start + pageSize);
  }, [filteredTrades, currentPageSafe, pageSize]);

  // Copy helper
  async function copyText(text: string, id: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(id);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // fallback
    }
  }

  // Export CSV
  function handleExportCsv() {
    if (!filteredTrades.length) return;
    const headers = [
      '时间(UTC+8)',
      '大神名称',
      '大神地址',
      '市场分类',
      '交易币种',
      '操作动作',
      '买卖方向',
      '成交均价(USD)',
      '成交数量',
      '名义成交价值(USD)',
      '初始仓位',
      '成交后仓位',
      '已实现盈亏(USD)',
      '手续费(USD)',
      '手续费币种',
      '费率(bps)',
      '撮合类型(Taker/Maker)',
      '订单ID(oid)',
      '成交ID(tid)',
      '区块交易哈希(hash)',
      '区块浏览器链接',
    ];

    const rows = filteredTrades.map((t) => [
      `"${t.timeStr}"`,
      `"${t.leaderName}"`,
      `"${t.leaderAddress}"`,
      `"${t.isXyz ? 'XYZ美股合约' : '主合约'}"`,
      `"${t.coin}"`,
      `"${t.action}"`,
      `"${t.sideLabel}"`,
      t.px,
      t.sz,
      t.notional,
      t.startPosition,
      t.endPosition,
      t.closedPnl,
      t.fee,
      `"${t.feeToken}"`,
      t.feeRateBps,
      `"${t.crossed ? 'Taker(市价)' : 'Maker(挂单)'}"`,
      `"${t.oid}"`,
      `"${t.tid}"`,
      `"${t.hash}"`,
      `"${t.explorerUrl}"`,
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `hyperliquid_leader_trades_${days}d_${ts}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // Copy quick summary report
  async function handleCopySummary() {
    if (!activeSummary) return;
    const text = [
      `【Hyperliquid 大神最近 ${days} 天操作分析】`,
      `分析对象: ${activeSummary.leaderName}`,
      `总操作笔数: ${activeSummary.totalTrades.toLocaleString()} 笔`,
      `累计名义成交量: ${fmtUsd(activeSummary.totalVolume)}`,
      `累计已实现盈亏: ${fmtSignedUsd(activeSummary.totalClosedPnl)}`,
      `平仓胜率: ${activeSummary.winRate}% (胜 ${activeSummary.winTrades} / 负 ${activeSummary.lossTrades} / 平 ${activeSummary.breakevenTrades})`,
      `累计手续费支出: ${fmtUsd(activeSummary.totalFees)}`,
      `Taker 占比: ${activeSummary.takerRatio}% (市价 ${activeSummary.takerCount} 笔 / 挂单 ${activeSummary.makerCount} 笔)`,
      `活跃交易标的 Top 5:`,
      ...activeSummary.topCoins
        .slice(0, 5)
        .map(
          (c, idx) =>
            `  ${idx + 1}. ${c.coin}: ${c.count} 笔, 交易量 ${fmtUsd(c.volume)}, 盈亏 ${fmtSignedUsd(c.pnl)}`
        ),
      `生成时间: ${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}`,
    ].join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // fallback
    }
  }

  return (
    <div className="space-y-6">
      {/* Top Banner & Title Bar */}
      <section className="bg-[#101622] border border-white/10 rounded-xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold tracking-tight text-white">
                大神最近 30 天详细操作日志
              </h2>
              <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-blue-500/10 text-blue-400 border border-blue-500/20">
                链上真实成交 · 深度穿透
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed">
              直连 Hyperliquid L1 主网提取高胜率阿尔法铁三角三位跟踪大神（B_7f1e 宏观空头对冲、E_7 美股指数爆发核、C_15 震荡常青减震器）的全部真实成交账单。包含每一笔开仓、平仓、成交均价、名义价值、平仓盈亏、手续费、Taker/Maker撮合角色与区块哈希。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {/* Range Selector */}
            <div className="flex items-center gap-1 bg-[#090d14] p-1 rounded-lg border border-white/10 text-xs">
              {[
                { label: '近7天', val: 7 },
                { label: '近14天', val: 14 },
                { label: '近30天', val: 30 },
              ].map((item) => (
                <button
                  key={item.val}
                  type="button"
                  onClick={() => {
                    setDays(item.val);
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                    days === item.val
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Refresh Button */}
            <button
              type="button"
              onClick={() => void fetchTrades(true)}
              disabled={refreshing || loading}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? '正在拉取...' : '刷新最新'}
            </button>

            {/* Export CSV */}
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredTrades.length === 0}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              导出明细 CSV
            </button>

            {/* Copy Summary */}
            <button
              type="button"
              onClick={() => void handleCopySummary()}
              disabled={!activeSummary}
              className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-300 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              {copiedSummary ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedSummary ? '已复制概览' : '复制分析概览'}
            </button>
          </div>
        </div>

        {data?.cachedAtStr && (
          <div className="flex flex-wrap items-center gap-3 mt-3 pt-3 border-t border-white/8 text-xs text-slate-400">
            <span>数据源: Hyperliquid L1 Info API</span>
            <span aria-hidden="true">·</span>
            <span>最新同步时间: <span className="font-mono text-slate-200">{data.cachedAtStr}</span></span>
            <span aria-hidden="true">·</span>
            <span>本次加载总成交: <span className="font-mono text-emerald-400 font-semibold">{data.trades.length.toLocaleString()}</span> 笔</span>
          </div>
        )}
      </section>

      {/* Error state */}
      {error && (
        <div
          role="alert"
          className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-center justify-between"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void fetchTrades(true)}
            className="text-red-200 hover:underline ml-4 whitespace-nowrap font-medium"
          >
            重试
          </button>
        </div>
      )}

      {/* Leader Switcher Bar */}
      <section className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setSelectedLeader('all');
            setCurrentPage(1);
          }}
          className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors ${
            selectedLeader === 'all'
              ? 'bg-blue-600 text-white shadow-sm'
              : 'bg-[#101622] border border-white/10 text-slate-400 hover:text-slate-200 hover:border-white/20'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          全部大神汇总 ({data?.summaryAll.totalTrades.toLocaleString() ?? '--'} 笔)
        </button>

        {leadersList.map((leader) => {
          const lSummary = data?.summaries[leader.address];
          return (
            <button
              key={leader.address}
              type="button"
              onClick={() => {
                setSelectedLeader(leader.address);
                setCurrentPage(1);
              }}
              className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors ${
                selectedLeader === leader.address
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-[#101622] border border-white/10 text-slate-400 hover:text-slate-200 hover:border-white/20'
              }`}
            >
              <Zap className="w-3.5 h-3.5" />
              {leader.name} ({lSummary?.totalTrades.toLocaleString() ?? '--'} 笔)
            </button>
          );
        })}
      </section>

      {/* 5-KPI Strategic Metric Ribbon */}
      {activeSummary && (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-[#101622] border border-white/10 rounded-xl p-4">
            <div className="text-[11px] text-slate-400">操作笔数 & 日均频次</div>
            <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
              {activeSummary.totalTrades.toLocaleString()}{' '}
              <span className="text-xs font-normal text-slate-400">笔</span>
            </div>
            <div className="text-xs text-slate-400 mt-2 font-mono">
              日均 {(activeSummary.totalTrades / days).toFixed(1)} 笔 / 天
            </div>
          </div>

          <div className="bg-[#101622] border border-white/10 rounded-xl p-4">
            <div className="text-[11px] text-slate-400">名义成交总量 (USD)</div>
            <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
              {fmtUsd(activeSummary.totalVolume, 0)}
            </div>
            <div className="text-xs text-slate-400 mt-2 font-mono">
              笔均名义 {fmtUsd(activeSummary.totalVolume / (activeSummary.totalTrades || 1), 0)}
            </div>
          </div>

          <div className="bg-[#101622] border border-white/10 rounded-xl p-4">
            <div className="text-[11px] text-slate-400">累计已实现盈亏 (平仓)</div>
            <div
              className={`text-xl font-bold font-mono tabular-nums mt-1 ${
                activeSummary.totalClosedPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {fmtSignedUsd(activeSummary.totalClosedPnl, 2)}
            </div>
            <div className="text-xs text-slate-400 mt-2 font-mono">
              平仓单胜率 <span className="text-slate-200 font-semibold">{activeSummary.winRate}%</span>{' '}
              ({activeSummary.winTrades}胜 / {activeSummary.lossTrades}负)
            </div>
          </div>

          <div className="bg-[#101622] border border-white/10 rounded-xl p-4">
            <div className="text-[11px] text-slate-400">手续费支出 & Taker 占比</div>
            <div className="text-xl font-bold font-mono tabular-nums text-white mt-1">
              {fmtUsd(activeSummary.totalFees, 2)}
            </div>
            <div className="text-xs text-slate-400 mt-2 font-mono">
              市价 Taker <span className="text-blue-400 font-semibold">{activeSummary.takerRatio}%</span> ({activeSummary.takerCount}笔)
            </div>
          </div>

          <div className="bg-[#101622] border border-white/10 rounded-xl p-4">
            <div className="text-[11px] text-slate-400">交易最密集标的 Top 3</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              {activeSummary.topCoins.slice(0, 3).map((c) => (
                <span
                  key={c.coin}
                  className="px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-[11px] font-mono text-slate-200"
                >
                  {c.coin.replace('xyz:', '')} ({c.count})
                </span>
              ))}
            </div>
            <div className="text-xs text-slate-400 mt-2 font-mono truncate">
              Top1 {activeSummary.topCoins[0]?.coin ?? '--'}: {fmtUsd(activeSummary.topCoins[0]?.volume, 0)}
            </div>
          </div>
        </section>
      )}

      {/* Filter and Search Bar */}
      <section className="bg-[#101622] border border-white/10 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="flex items-center gap-1.5 text-slate-400 font-medium">
              <Filter className="w-3.5 h-3.5" />
              <span>筛选过滤:</span>
            </div>

            {/* Market Filter */}
            <select
              value={marketFilter}
              onChange={(e) => {
                setMarketFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="bg-[#090d14] border border-white/15 text-slate-200 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-blue-500"
            >
              <option value="all">全部市场</option>
              <option value="main">主合约市场</option>
              <option value="xyz">XYZ 美股合约市场</option>
            </select>

            {/* Action Filter */}
            <select
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="bg-[#090d14] border border-white/15 text-slate-200 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-blue-500"
            >
              <option value="all">全部操作动作</option>
              <option value="open_long">仅开多 (Open Long)</option>
              <option value="close_long">仅平多 (Close Long)</option>
              <option value="open_short">仅开空 (Open Short)</option>
              <option value="close_short">仅平空 (Close Short)</option>
              <option value="has_pnl">仅产生盈亏平仓单</option>
              <option value="profit">仅盈利平仓单</option>
              <option value="loss">仅亏损平仓单</option>
            </select>

            {/* Execution Filter */}
            <select
              value={executionFilter}
              onChange={(e) => {
                setExecutionFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="bg-[#090d14] border border-white/15 text-slate-200 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-blue-500"
            >
              <option value="all">全部撮合方式</option>
              <option value="taker">市价吃单 (Taker)</option>
              <option value="maker">限价挂单 (Maker)</option>
            </select>

            {/* Sort by */}
            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value);
                setCurrentPage(1);
              }}
              className="bg-[#090d14] border border-white/15 text-slate-200 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-blue-500"
            >
              <option value="time_desc">时间从新到旧 (最新在前)</option>
              <option value="time_asc">时间从旧到新 (最早在前)</option>
              <option value="notional_desc">名义价值从大到小</option>
              <option value="pnl_desc">平仓盈亏从高到低</option>
              <option value="pnl_asc">平仓盈亏从低到高</option>
            </select>
          </div>

          {/* Search Box */}
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="搜索币种(如 HYPE, LLY)、OID、哈希..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#090d14] border border-white/15 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* Filter Stats Ribbon */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8 text-xs text-slate-400">
          <div>
            筛选结果: 共 <span className="text-white font-semibold font-mono">{filteredTrades.length.toLocaleString()}</span> 笔明细
            {searchQuery && ` (匹配关键词 "${searchQuery}")`}
          </div>
          <div className="flex items-center gap-2">
            <span>每页显示:</span>
            {[25, 50, 100].map((size) => (
              <button
                key={size}
                type="button"
                onClick={() => {
                  setPageSize(size);
                  setCurrentPage(1);
                }}
                className={`px-2 py-0.5 rounded text-xs font-mono ${
                  pageSize === size
                    ? 'bg-blue-600 text-white font-semibold'
                    : 'text-slate-400 hover:text-slate-200 bg-white/5'
                }`}
              >
                {size}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Super Detailed Trades Table */}
      <section className="bg-[#101622] border border-white/10 rounded-xl overflow-hidden">
        {loading && !data ? (
          <div className="p-8 space-y-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-12 bg-white/5 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : filteredTrades.length === 0 ? (
          <div className="p-16 text-center text-slate-400 space-y-2">
            <p className="text-sm">未找到符合当前筛选条件的成交记录</p>
            <p className="text-xs text-slate-500">可尝试重置过滤条件或切换大神查看</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-[#0c111b] text-slate-400 font-medium whitespace-nowrap">
                  <th className="py-3 px-3 w-8" />
                  <th className="py-3 px-3">成交时间 (UTC+8)</th>
                  <th className="py-3 px-3">操作大神</th>
                  <th className="py-3 px-3">交易标的</th>
                  <th className="py-3 px-3">动作方向</th>
                  <th className="py-3 px-3 text-right">成交均价</th>
                  <th className="py-3 px-3 text-right">成交数量</th>
                  <th className="py-3 px-3 text-right">名义价值</th>
                  <th className="py-3 px-3 text-right">平仓已实现盈亏</th>
                  <th className="py-3 px-3 text-right">手续费</th>
                  <th className="py-3 px-3 text-center">撮合类型</th>
                  <th className="py-3 px-3 text-center">链上哈希</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {pagedTrades.map((t) => {
                  const isExpanded = expandedId === `${t.tid}-${t.oid}`;
                  const isBuy = t.side === 'B';
                  const isOpen = t.action.startsWith('开');

                  return (
                    <tr
                      key={`${t.tid}-${t.oid}`}
                      className="group transition-colors hover:bg-white/[0.02]"
                    >
                      <td colSpan={12} className="p-0">
                        <div
                          onClick={() =>
                            setExpandedId(isExpanded ? null : `${t.tid}-${t.oid}`)
                          }
                          className="flex items-center px-3 py-2.5 cursor-pointer select-none text-slate-300"
                        >
                          {/* Expander Icon */}
                          <div className="w-8 shrink-0 flex items-center justify-center text-slate-500 group-hover:text-slate-300">
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 text-blue-400" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </div>

                          {/* Time */}
                          <div className="w-36 shrink-0">
                            <div className="font-mono text-slate-200">{t.timeStr.slice(5)}</div>
                            <div className="text-[10px] text-slate-500">{t.relativeTime}</div>
                          </div>

                          {/* Leader */}
                          <div className="w-32 shrink-0 truncate pr-2">
                            <span className="font-medium text-slate-200" title={t.leaderName}>
                              {t.leaderName}
                            </span>
                          </div>

                          {/* Coin & Market */}
                          <div className="w-28 shrink-0 flex items-center gap-1.5">
                            <span className="font-semibold text-white font-mono">
                              {t.coin}
                            </span>
                            {t.isXyz && (
                              <span className="px-1 py-0.2 rounded text-[10px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/25">
                                美股
                              </span>
                            )}
                          </div>

                          {/* Action */}
                          <div className="w-24 shrink-0">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold inline-flex items-center gap-1 ${
                                isOpen
                                  ? isBuy
                                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                    : 'bg-red-500/15 text-red-400 border border-red-500/30'
                                  : isBuy
                                  ? 'bg-blue-500/15 text-blue-300 border border-blue-500/30'
                                  : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                              }`}
                            >
                              {isBuy ? (
                                <ArrowUpRight className="w-3 h-3" />
                              ) : (
                                <ArrowDownRight className="w-3 h-3" />
                              )}
                              {t.action}
                            </span>
                          </div>

                          {/* Price */}
                          <div className="w-28 shrink-0 text-right font-mono tabular-nums text-slate-200">
                            ${t.px}
                          </div>

                          {/* Size */}
                          <div className="w-24 shrink-0 text-right font-mono tabular-nums text-slate-300">
                            {t.sz}
                          </div>

                          {/* Notional */}
                          <div className="w-28 shrink-0 text-right font-mono tabular-nums font-medium text-white">
                            {fmtUsd(t.notional)}
                          </div>

                          {/* Closed PnL */}
                          <div className="w-32 shrink-0 text-right font-mono tabular-nums">
                            {t.hasPnl ? (
                              <span
                                className={`font-semibold ${
                                  t.closedPnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                                }`}
                              >
                                {fmtSignedUsd(t.closedPnl)}
                              </span>
                            ) : (
                              <span className="text-slate-600">--</span>
                            )}
                          </div>

                          {/* Fee */}
                          <div className="w-24 shrink-0 text-right font-mono tabular-nums text-slate-400">
                            ${t.fee}
                          </div>

                          {/* Execution Type */}
                          <div className="w-24 shrink-0 text-center">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                t.crossed
                                  ? 'bg-purple-500/15 text-purple-300 border border-purple-500/25'
                                  : 'bg-slate-700/50 text-slate-300 border border-slate-600/30'
                              }`}
                            >
                              {t.crossed ? 'Taker 吃单' : 'Maker 挂单'}
                            </span>
                          </div>

                          {/* Hash Link */}
                          <div
                            className="w-24 shrink-0 text-center"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {t.hash ? (
                              <a
                                href={t.explorerUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] font-mono text-blue-400 hover:text-blue-300 hover:underline"
                              >
                                {t.hash.slice(0, 6)}...
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            ) : (
                              <span className="text-slate-600">--</span>
                            )}
                          </div>
                        </div>

                        {/* Expandable Deep Inspection Drawer */}
                        {isExpanded && (
                          <div className="bg-[#0a0e17] border-t border-b border-white/10 p-5 space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-sm text-white">
                                  链上底层撮合明细穿透
                                </span>
                                <span className="text-xs text-slate-400 font-mono">
                                  TID: {String(t.tid)}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                {t.hash && (
                                  <a
                                    href={t.explorerUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="px-3 py-1 rounded bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-xs font-medium text-blue-300 inline-flex items-center gap-1.5 transition-colors"
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    在 Hyperliquid 官方区块浏览器中查看
                                  </a>
                                )}
                              </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                              {/* Order & Trade Info */}
                              <div className="bg-[#101622] p-3 rounded-lg border border-white/8 space-y-1.5">
                                <div className="text-slate-400 text-[11px]">订单与撮合编号</div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">Order ID (oid):</span>
                                  <div className="flex items-center gap-1">
                                    <span className="font-mono text-white">{String(t.oid)}</span>
                                    <button
                                      type="button"
                                      onClick={() => void copyText(String(t.oid), `oid-${t.oid}`)}
                                      className="text-slate-500 hover:text-white"
                                      title="复制 OID"
                                    >
                                      {copiedField === `oid-${t.oid}` ? (
                                        <Check className="w-3 h-3 text-emerald-400" />
                                      ) : (
                                        <Copy className="w-3 h-3" />
                                      )}
                                    </button>
                                  </div>
                                </div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">Trade ID (tid):</span>
                                  <div className="flex items-center gap-1">
                                    <span className="font-mono text-white">{String(t.tid)}</span>
                                    <button
                                      type="button"
                                      onClick={() => void copyText(String(t.tid), `tid-${t.tid}`)}
                                      className="text-slate-500 hover:text-white"
                                      title="复制 TID"
                                    >
                                      {copiedField === `tid-${t.tid}` ? (
                                        <Check className="w-3 h-3 text-emerald-400" />
                                      ) : (
                                        <Copy className="w-3 h-3" />
                                      )}
                                    </button>
                                  </div>
                                </div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">撮合算法:</span>
                                  <span className="text-slate-200">
                                    {t.twapId ? `TWAP算法拆单 (ID ${t.twapId})` : '标准订单簿撮合'}
                                  </span>
                                </div>
                              </div>

                              {/* Position Delta Breakdown */}
                              <div className="bg-[#101622] p-3 rounded-lg border border-white/8 space-y-1.5">
                                <div className="text-slate-400 text-[11px]">持仓仓位前后演变</div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">成交前初始持仓:</span>
                                  <span className="font-mono text-slate-200">{t.startPosition}</span>
                                </div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">本笔成交变动:</span>
                                  <span
                                    className={`font-mono font-semibold ${
                                      isBuy ? 'text-emerald-400' : 'text-red-400'
                                    }`}
                                  >
                                    {isBuy ? `+${t.sz}` : `-${t.sz}`}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">成交后持仓结果:</span>
                                  <span className="font-mono font-semibold text-white">
                                    {t.endPosition}
                                  </span>
                                </div>
                              </div>

                              {/* Fee & Rate */}
                              <div className="bg-[#101622] p-3 rounded-lg border border-white/8 space-y-1.5">
                                <div className="text-slate-400 text-[11px]">手续费率与结算</div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">手续费扣除:</span>
                                  <span className="font-mono text-amber-300">
                                    ${t.fee} {t.feeToken}
                                  </span>
                                </div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">实际费率 (bps):</span>
                                  <span className="font-mono text-slate-200">
                                    {t.feeRateBps} bps
                                  </span>
                                </div>
                                <div className="flex items-center justify-between">
                                  <span className="text-slate-300">成交身份:</span>
                                  <span className="text-slate-200 font-medium">
                                    {t.crossed ? '主动吃单 (Taker)' : '被动挂单 (Maker)'}
                                  </span>
                                </div>
                              </div>

                              {/* Strategy Interpretation */}
                              <div className="bg-[#101622] p-3 rounded-lg border border-white/8 space-y-1.5">
                                <div className="text-slate-400 text-[11px]">跟单策略上下文</div>
                                <div className="text-slate-300 leading-relaxed text-[11px]">
                                  {t.action === '开多' &&
                                    `大神以均价 $${t.px} 建立了 ${t.sz} 个 ${t.coin} 多头仓位，名义价值 ${fmtUsd(t.notional)}。`}
                                  {t.action === '开空' &&
                                    `大神以均价 $${t.px} 建立了 ${t.sz} 个 ${t.coin} 空头仓位，名义价值 ${fmtUsd(t.notional)}。`}
                                  {t.action === '平多' &&
                                    `大神平掉了部分多头仓位，锁定盈亏 ${fmtSignedUsd(t.closedPnl)}。`}
                                  {t.action === '平空' &&
                                    `大神平掉了部分空头仓位，锁定盈亏 ${fmtSignedUsd(t.closedPnl)}。`}
                                  {t.action === '其他' &&
                                    `双向撮合调仓，名义价值 ${fmtUsd(t.notional)}。`}
                                </div>
                                <div className="text-[11px] text-blue-400 font-mono truncate">
                                  归属: {t.leaderName}
                                </div>
                              </div>
                            </div>

                            {/* Full Tx Hash Row */}
                            {t.hash && (
                              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-[#070a10] border border-white/8 text-xs font-mono">
                                <div className="flex items-center gap-2 truncate">
                                  <span className="text-slate-500 shrink-0">L1 交易哈希:</span>
                                  <span className="text-slate-300 truncate">{t.hash}</span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => void copyText(t.hash, `hash-${t.hash}`)}
                                  className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 text-slate-300 text-[11px] inline-flex items-center gap-1 shrink-0 transition-colors"
                                >
                                  {copiedField === `hash-${t.hash}` ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-400" />
                                      已复制哈希
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      复制哈希
                                    </>
                                  )}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Bar */}
        {totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[#0c111b] border-t border-white/10 text-xs text-slate-400">
            <div>
              显示第 {(currentPageSafe - 1) * pageSize + 1} -{' '}
              {Math.min(currentPageSafe * pageSize, totalItems)} 条，共{' '}
              <span className="font-mono text-slate-200">{totalItems.toLocaleString()}</span> 条
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCurrentPage(1)}
                disabled={currentPageSafe === 1}
                className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed font-medium text-slate-300"
              >
                首页
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPageSafe === 1}
                className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed font-medium text-slate-300"
              >
                上一页
              </button>
              <span className="px-2 font-mono text-slate-200">
                {currentPageSafe} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPageSafe === totalPages}
                className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed font-medium text-slate-300"
              >
                下一页
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage(totalPages)}
                disabled={currentPageSafe === totalPages}
                className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed font-medium text-slate-300"
              >
                末页
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
