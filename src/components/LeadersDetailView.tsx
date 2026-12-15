import { useState } from 'react';
import type { LeaderSnapshot } from '../types/console';
import { fmtSignedUsd, fmtTimeTz8, fmtUsd } from '../utils/format';

interface LeadersDetailViewProps {
  leaders: LeaderSnapshot[];
}

export function LeadersDetailView({ leaders }: LeadersDetailViewProps) {
  const [selectedAddr, setSelectedAddr] = useState<string>(leaders[0]?.address ?? '');
  const activeLeader = leaders.find((l) => l.address === selectedAddr) ?? leaders[0];

  if (!activeLeader) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-white">大神链上实时持仓与最近成交明细</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            直接通过 Hyperliquid 公开 Info API 实时读取最近 24 小时真实链上数据（无需个人私钥）
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-[#101622] border border-white/10 rounded-lg">
          {leaders.map((leader) => (
            <button
              key={leader.address}
              type="button"
              onClick={() => setSelectedAddr(leader.address)}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                activeLeader.address === leader.address
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {leader.name}
            </button>
          ))}
        </div>
      </div>

      {/* On-Chain Positions */}
      <section className="bg-[#101622] border border-white/10 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h3 className="text-sm font-semibold text-white">
            {activeLeader.name} 当前真实持仓
          </h3>
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            净值 {fmtUsd(activeLeader.liveEquity)} · 24h净充入 {fmtSignedUsd(activeLeader.inflow24h, 0)}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/10 text-slate-400">
                <th className="py-2.5 px-2 font-medium">市场</th>
                <th className="py-2.5 px-2 font-medium">币种</th>
                <th className="py-2.5 px-2 font-medium">方向</th>
                <th className="py-2.5 px-2 font-medium text-right">数量</th>
                <th className="py-2.5 px-2 font-medium text-right">开仓均价</th>
                <th className="py-2.5 px-2 font-medium text-right">名义价值</th>
                <th className="py-2.5 px-2 font-medium text-right">未实现盈亏</th>
                <th className="py-2.5 px-2 font-medium text-right">杠杆</th>
              </tr>
            </thead>
            <tbody>
              {activeLeader.onchainPositions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400">
                    {activeLeader.fetchError
                      ? `查询失败: ${activeLeader.fetchError}`
                      : '该地址当前链上空仓'}
                  </td>
                </tr>
              ) : (
                activeLeader.onchainPositions.map((pos) => (
                  <tr
                    key={`${pos.dex}-${pos.coin}`}
                    className="border-b border-white/5 hover:bg-white/[0.02] h-10"
                  >
                    <td className="py-2 px-2 text-slate-300">{pos.dex}</td>
                    <td className="py-2 px-2 font-semibold text-white">{pos.coin}</td>
                    <td
                      className={`py-2 px-2 font-semibold ${
                        pos.side === '多' ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {pos.side}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                      {pos.szi}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                      ${pos.entryPx}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                      {fmtUsd(pos.notional)}
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-mono tabular-nums ${
                        pos.upnl >= 0 ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {fmtSignedUsd(pos.upnl)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-300">
                      {pos.lev}x
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recent Real Fills */}
      <section className="bg-[#101622] border border-white/10 rounded-xl p-5">
        <h3 className="text-sm font-semibold text-white mb-4">
          近 24 小时真实成交记录（最新 12 笔）
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/10 text-slate-400">
                <th className="py-2.5 px-2 font-medium">时间 (UTC+8)</th>
                <th className="py-2.5 px-2 font-medium">币种</th>
                <th className="py-2.5 px-2 font-medium">方向 / 动作</th>
                <th className="py-2.5 px-2 font-medium text-right">数量</th>
                <th className="py-2.5 px-2 font-medium text-right">成交价</th>
                <th className="py-2.5 px-2 font-medium text-right">成交额</th>
                <th className="py-2.5 px-2 font-medium text-right">已实现盈亏</th>
              </tr>
            </thead>
            <tbody>
              {activeLeader.recentFills.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    近 24 小时暂无成交记录
                  </td>
                </tr>
              ) : (
                activeLeader.recentFills.map((fill) => (
                  <tr
                    key={`${fill.tid}-${fill.time}`}
                    className="border-b border-white/5 hover:bg-white/[0.02] h-10"
                  >
                    <td className="py-2 px-2 font-mono tabular-nums text-slate-400">
                      {fmtTimeTz8(fill.time)}
                    </td>
                    <td className="py-2 px-2 font-semibold text-white">{fill.coin}</td>
                    <td className="py-2 px-2 text-slate-200">
                      <span className={fill.side === '买入' ? 'text-emerald-400' : 'text-red-400'}>
                        {fill.side}
                      </span>{' '}
                      · {fill.dir}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                      {fill.sz}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                      ${fill.px}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                      {fmtUsd(fill.notional)}
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-mono tabular-nums ${
                        fill.closedPnl > 0
                          ? 'text-emerald-400'
                          : fill.closedPnl < 0
                            ? 'text-red-400'
                            : 'text-slate-400'
                      }`}
                    >
                      {fmtSignedUsd(fill.closedPnl)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
