import { useState } from 'react';
import { Bell, KeyRound, Pause, Play, ShieldAlert } from 'lucide-react';
import { STRATEGY_PROFILE, getWithdrawalMilestoneState } from '../engine/copyLogic';
import type { ConsoleStatus } from '../types/console';
import { fmtSignedUsd, fmtUsd } from '../utils/format';

interface OverviewViewProps {
  status: ConsoleStatus;
  token: string;
  onOpenWalletModal: () => void;
  onToggleLeader: (addr: string) => void;
  onToggleGlobalPause: () => void;
  onEmergencyCloseAll: () => void;
  onStatusUpdated: (next: ConsoleStatus) => void;
  onOpenCurvesTab?: () => void;
}

export function OverviewView({
  status,
  token,
  onOpenWalletModal,
  onToggleLeader,
  onToggleGlobalPause,
  onEmergencyCloseAll,
  onStatusUpdated,
  onOpenCurvesTab,
}: OverviewViewProps) {
  const { account } = status;
  const isUnconfigured = status.keyMode === 'unconfigured';
  const [testingNotify, setTestingNotify] = useState(false);
  const [notifyMsg, setNotifyMsg] = useState<{ text: string; ok: boolean } | null>(null);

  async function handleTestNotify() {
    if (testingNotify) return;
    setTestingNotify(true);
    setNotifyMsg(null);
    try {
      const res = await fetch('/api/notify/test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string; status?: ConsoleStatus };
      if (!res.ok) {
        setNotifyMsg({ text: data.error ?? '测试通知发送失败', ok: false });
      } else {
        setNotifyMsg({ text: `推送成功！已向 ${data.message || '配置的通道'} 发送测试消息，请查看手机`, ok: true });
        if (data.status) onStatusUpdated(data.status);
      }
    } catch {
      setNotifyMsg({ text: '请求失败，请检查网络连接', ok: false });
    } finally {
      setTestingNotify(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Toast Feedback for Notification Test */}
      {notifyMsg && (
        <div
          role="alert"
          className={`px-4 py-3 rounded-lg border text-xs flex items-center justify-between ${
            notifyMsg.ok
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-red-500/10 border-red-500/30 text-red-300'
          }`}
        >
          <span>{notifyMsg.text}</span>
          <button
            type="button"
            onClick={() => setNotifyMsg(null)}
            className="text-slate-400 hover:text-white ml-4"
          >
            关闭
          </button>
        </div>
      )}

      {/* Configuration Notice or Active Command Bar */}
      {isUnconfigured ? (
        <section className="bg-[#101622] border border-amber-500/30 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-amber-300">
              未配置主钱包地址与 API 私钥 · 个人账户保持空状态
            </h2>
            <p className="text-xs text-slate-300 max-w-3xl leading-relaxed">
              当前不展示任何虚假持仓、模拟净值或伪造交易日志。下方【2,000 U 4核全天候旗舰舰队】四位大神（A_2312 3.3年均衡底仓 30%、B_7f1e 宏观空头对冲 25%、C_15 常青震荡减震 25%、E_7 美股跨界特种 20%）已直连 Hyperliquid 主网实时拉取真实链上净值与持仓；若需查询您的真实账户或启动演习/实盘跟单，请点击右侧按钮连接主地址。
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenWalletModal}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <KeyRound className="w-3.5 h-3.5" />
              连接钱包地址
            </button>
          </div>
        </section>
      ) : (
        <section className="bg-[#101622] border border-white/10 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
            <span className={status.dryRun ? 'text-amber-400 font-semibold' : 'text-emerald-400 font-semibold'}>
              {status.dryRun ? '模拟演习 DRY_RUN' : '实盘交易 LIVE'}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>{status.keyMode === 'full' ? '完整签名就绪' : '只读主地址监控'}</span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="text-slate-200">{status.autoModeDesc}</span>
            {status.globalPause && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span className="text-red-400 font-medium">
                  已全局暂停（{status.globalPauseReason || '手动暂停'}）
                </span>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenWalletModal}
              className="px-3.5 py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
            >
              钱包与参数设置
            </button>
            <button
              type="button"
              onClick={onToggleGlobalPause}
              className="px-3.5 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs font-medium text-amber-300 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {status.globalPause ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              {status.globalPause ? '恢复全部新开仓' : '暂停全部新开仓'}
            </button>
            <button
              type="button"
              onClick={onEmergencyCloseAll}
              className="px-3.5 py-2 rounded-lg bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-xs font-medium text-red-300 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              一键全平仓位
            </button>
          </div>
        </section>
      )}

      {/* Real-time Health and Engine Monitoring Strip */}
      <section className="bg-[#101622] border border-white/10 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <span className="text-slate-200 font-medium">心跳状态: {status.engineHeartbeat}</span>
          </div>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <div className="text-slate-300">
            <span>12s REST 补漏巡检: </span>
            <span className="font-mono text-emerald-300">{status.lastRestPollTime}</span>
          </div>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <div className="text-slate-300">
            <span>WebSocket: </span>
            <span className={status.wsConnected ? 'text-emerald-300 font-medium' : 'text-amber-300 font-medium'}>
              {status.wsConnected ? '实时订阅活跃' : '备用 (REST 12s 轮询兜底中)'}
            </span>
          </div>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <div className="text-slate-300">
            <span>Telegram 推送: </span>
            <span className={status.notifyChannels?.telegram ? 'text-emerald-300' : 'text-slate-400'}>
              {status.notifyChannels?.telegram ? '已配置' : '未配置'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleTestNotify()}
            disabled={testingNotify}
            className="px-3 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-xs font-medium text-blue-300 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Bell className="w-3.5 h-3.5" />
            {testingNotify ? '正在发送测试...' : '测试 Telegram / 手机推送'}
          </button>
        </div>
      </section>

      {/* 4-Column KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#101622] border border-white/10 rounded-xl p-5">
          <div className="text-xs text-slate-400 mb-2">实时账户总净值</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-white">
            {account.configured ? fmtUsd(account.equity) : '未配置'}
          </div>
          <div className="text-xs text-slate-400 mt-2 font-mono tabular-nums">
            {account.configured ? (
              <>
                浮盈{' '}
                <span className={(account.upnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                  {fmtSignedUsd(account.upnl)}
                </span>{' '}
                / Spot {fmtUsd(account.spotStables)} / Perp {fmtUsd(account.perpAv)}
              </>
            ) : (
              '需填入 42 位主钱包公开地址后实时读取'
            )}
          </div>
        </div>

        <div className="bg-[#101622] border border-white/10 rounded-xl p-5">
          <div className="text-xs text-slate-400 mb-2">当前总名义持仓 & 杠杆</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-white">
            {account.configured ? fmtUsd(account.notional) : '--'}
          </div>
          <div className="text-xs text-slate-400 mt-2 font-mono tabular-nums">
            {account.configured
              ? `有效杠杆 ${account.leverage}x · 封顶 ${status.maxLeverage}x`
              : `封顶杠杆限制 ${status.maxLeverage}x`}
          </div>
        </div>

        <div className="bg-[#101622] border border-white/10 rounded-xl p-5">
          <div className="text-xs text-slate-400 mb-2">熔断计数器与监听范围</div>
          <div className="text-base font-semibold text-white mt-1">
            {status.followXyz ? '加密 + XYZ 美股合约' : '纯加密永续合约'}
          </div>
          <div className="text-xs text-slate-400 mt-3 font-mono tabular-nums">
            1h开仓 {status.opens1h}/{status.maxOpens1h} · 模式 {status.abstractionMode}
          </div>
        </div>

        <div className="bg-[#101622] border border-white/10 rounded-xl p-5">
          <div className="text-xs text-slate-400 mb-2">运行时长与推送通道</div>
          <div className="text-lg font-semibold font-mono tabular-nums text-white mt-0.5">
            {status.uptime}
          </div>
          <div className="text-xs text-slate-400 mt-2.5 truncate font-mono">
            {status.hasMasterAddress ? `主地址 ${status.masterAddressMasked}` : '主地址未绑定'} ·{' '}
            {status.notifyEnabled ? '手机推送已开启' : '未配置推送'}
          </div>
        </div>
      </section>

      {/* Pure Crypto Trio Leaders Real-Time Cards */}
      <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {status.leaders.map((leader) => {
          const vEntries = Object.entries(leader.virtualPos);
          const pEntries = Object.entries(leader.pendingDelta);
          const thresholdStr =
            leader.ratio > 0 ? `≥ ${fmtUsd(10.5 / leader.ratio, 0)}` : isUnconfigured ? '待连接账户' : '休眠';
          const quotaUsd =
            account.configured && account.equity !== null ? account.equity * leader.weight : null;

          let statusText = '正常监听中';
          let statusClass = 'text-emerald-400';
          if (leader.fetchError) {
            statusText = `链上查询异常`;
            statusClass = 'text-red-400';
          } else if (isUnconfigured) {
            statusText = '公开行情实时同步中';
            statusClass = 'text-blue-400';
          } else if (leader.weight <= 0) {
            statusText = '余额不足休眠';
            statusClass = 'text-slate-400';
          } else if (leader.onlyReduce) {
            statusText = '仅平不开收尾中';
            statusClass = 'text-amber-400';
          } else if (leader.paused) {
            statusText = `已暂停 (${leader.pauseReason || '风控触发'})`;
            statusClass = 'text-red-400';
          }

          return (
            <div key={leader.address} className="bg-[#101622] border border-white/10 rounded-xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold text-white truncate">{leader.name}</h3>
                    <span className={`text-xs font-medium ${statusClass}`}>{statusText}</span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 mt-1.5 break-all select-all bg-[#090d14] p-1.5 rounded border border-white/5" title="点击或长按可完整复制大神链上地址">
                    <span className="text-slate-500 select-none">地址: </span>{leader.address}
                    {leader.lastFetchedAt ? ` · 更新 ${leader.lastFetchedAt}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onToggleLeader(leader.address)}
                  disabled={isUnconfigured}
                  className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed border border-white/10 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
                >
                  {leader.manualPaused ? '恢复开仓' : '暂停开仓'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-x-4 gap-y-3 pt-3 border-t border-white/8">
                <div>
                  <div className="text-[11px] text-slate-400">自动配额</div>
                  <div className="text-sm font-semibold font-mono tabular-nums text-white mt-0.5">
                    {(leader.weight * 100).toFixed(0)}%
                    {quotaUsd !== null ? ` (${fmtUsd(quotaUsd, 0)})` : ''}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">大神真实净值</div>
                  <div className="text-sm font-semibold font-mono tabular-nums text-white mt-0.5">
                    {fmtUsd(leader.liveEquity)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">24h 外部净充入</div>
                  <div
                    className={`text-sm font-semibold font-mono tabular-nums mt-0.5 ${
                      (leader.inflow24h ?? 0) > 0 ? 'text-amber-300' : 'text-slate-200'
                    }`}
                  >
                    {fmtSignedUsd(leader.inflow24h, 0)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">动态缩放 / 门槛</div>
                  <div className="text-sm font-semibold font-mono tabular-nums text-blue-400 mt-0.5">
                    {leader.ratio > 0 ? `${leader.ratio.toFixed(5)} · ${thresholdStr}` : thresholdStr}
                  </div>
                </div>
              </div>

              <div className="pt-3 border-t border-white/8 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-slate-400 shrink-0">大神链上实时持仓：</span>
                  {leader.onchainPositions.length > 0 ? (
                    <span className="font-mono tabular-nums text-slate-200">
                      {leader.onchainPositions
                        .slice(0, 4)
                        .map((p) => `${p.coin} ${p.side} ${fmtUsd(p.notional, 0)}`)
                        .join(' · ')}
                      {leader.onchainPositions.length > 4
                        ? ` · 等共 ${leader.onchainPositions.length} 个`
                        : ''}
                    </span>
                  ) : (
                    <span className="text-slate-500">当前空仓</span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-slate-400 shrink-0">名下虚拟账本 / 蓄水池：</span>
                  {isUnconfigured ? (
                    <span className="text-slate-500">未连接账户，不生成本地虚拟账本</span>
                  ) : vEntries.length === 0 && pEntries.length === 0 ? (
                    <span className="text-slate-500">空仓 · 无待凑整碎单</span>
                  ) : (
                    <span className="font-mono tabular-nums text-slate-200">
                      {vEntries.map(([c, s]) => `${c}:${s > 0 ? '+' : ''}${s}`).join(' / ') || '空仓'}
                      {pEntries.length > 0 && (
                        <span className="text-amber-400">
                          {' '}
                          · 待攒 {pEntries.map(([c, s]) => `${c}:${s > 0 ? '+' : ''}${s}`).join(' / ')}
                        </span>
                      )}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </section>

      {/* 1,500 U Strategy Profile & Withdrawal Discipline Tracker */}
      {(() => {
        const milestone = getWithdrawalMilestoneState(account.configured ? account.equity : null);
        return (
          <section className="bg-[#101622] border border-white/10 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-white">{STRATEGY_PROFILE.TITLE}</h3>
                  <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    40% B + 40% E + 20% C
                  </span>
                  {!status.followXyz && (
                    <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      提示：当前未开启 XYZ 美股合约，建议在设置中开启以同步 E_7 标的
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  1,500 U 起配（$600 B + $600 E + $300 C）· 3 秒聚合直通率 {STRATEGY_PROFILE.FILL_PASS_RATE_PCT}% · 历史扣费年化 +{STRATEGY_PROFILE.ANNUAL_RETURN_PCT}% · 最大月回撤 {STRATEGY_PROFILE.MAX_MONTHLY_DRAWDOWN_PCT}% · 月胜率 {STRATEGY_PROFILE.MONTHLY_WIN_RATE_PCT}%
                </p>
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-300">
                {milestone.stage === 'stage1_ready' && (
                  <span className="text-amber-300 font-semibold">建议出金 ${milestone.recommendedWithdrawUsd}</span>
                )}
                {milestone.stage === 'stage2_ready' && (
                  <span className="text-emerald-400 font-semibold">达标全回本：建议出金 ${milestone.recommendedWithdrawUsd}</span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg bg-[#090d14] border border-white/8 p-3">
                <div className="text-slate-400">第 1 步 · 演习验证与上线</div>
                <div className="text-slate-200 font-medium mt-1">
                  1,500 U 入金统一账户，先 DRY_RUN 观察 24~48h 后切实盘
                </div>
              </div>
              <div
                className={`rounded-lg border p-3 ${
                  milestone.stage === 'stage1_ready'
                    ? 'bg-amber-500/10 border-amber-500/30'
                    : 'bg-[#090d14] border-white/8'
                }`}
              >
                <div className="text-slate-400">第 2 步 · 净值达 $2,200 (+700 U)</div>
                <div className="text-slate-200 font-medium mt-1">
                  手动提取 $500 U 落袋锁定收益，留 $1,700 U 继续跑
                </div>
              </div>
              <div
                className={`rounded-lg border p-3 ${
                  milestone.stage === 'stage2_ready'
                    ? 'bg-emerald-500/10 border-emerald-500/30'
                    : 'bg-[#090d14] border-white/8'
                }`}
              >
                <div className="text-slate-400">第 3 步 · 净值达 $3,000（回本里程碑）</div>
                <div className="text-slate-200 font-medium mt-1">
                  再提取 $1,000 U（100% 收回本金），剩余全为纯利润复利
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>{milestone.label}</span>
                <span className="font-mono tabular-nums">{milestone.progressPct}%</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-white/5 overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    milestone.stage === 'stage2_ready'
                      ? 'bg-emerald-500'
                      : milestone.stage === 'stage1_ready'
                        ? 'bg-amber-400'
                        : 'bg-blue-500'
                  }`}
                  style={{ width: `${milestone.progressPct}%` }}
                />
              </div>
            </div>
          </section>
        );
      })()}

      {/* Personal On-Chain Positions Table */}
      <section className="bg-[#101622] border border-white/10 rounded-xl p-5">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div>
            <h3 className="text-base font-semibold text-white">个人链上真实持仓</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {account.configured
                ? `实时同步 Hyperliquid 主合约与 XYZ 市场 · 更新于 ${account.updatedAt ?? '--'}`
                : '未输入主钱包地址时保持空状态'}
            </p>
          </div>
          {isUnconfigured && (
            <button
              type="button"
              onClick={onOpenWalletModal}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-xs font-medium text-blue-300 whitespace-nowrap shrink-0"
            >
              去绑定地址
            </button>
          )}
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
              {!account.configured ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    尚未配置 MASTER_ADDRESS。配置主钱包公开地址后将从 Hyperliquid API 读取您的真实链上持仓。
                  </td>
                </tr>
              ) : account.positions.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    当前主钱包在 Hyperliquid 链上空仓（0 笔持仓）
                  </td>
                </tr>
              ) : (
                account.positions.map((pos) => (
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
    </div>
  );
}
