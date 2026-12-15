import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Search } from 'lucide-react';
import type { ConsoleStatus } from '../types/console';
import { fmtSignedUsd, fmtUsd } from '../utils/format';

interface LogsViewProps {
  logs: string[];
  status: ConsoleStatus;
}

export function LogsView({ logs, status }: LogsViewProps) {
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [copiedReport, setCopiedReport] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const filtered = query.trim()
    ? logs.filter((line) => line.toLowerCase().includes(query.trim().toLowerCase()))
    : logs;

  useEffect(() => {
    if (autoScroll && boxRef.current) {
      boxRef.current.scrollTop = boxRef.current.scrollHeight;
    }
  }, [filtered.length, autoScroll]);

  function generateDiagnosticReport(): string {
    const now = new Date().toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
    });
    const { account } = status;
    const l15 = status.leaders.find((l) => l.name.includes('15')) ?? status.leaders[0];
    const l7 = status.leaders.find((l) => l.name.includes('7')) ?? status.leaders[1];

    const lines: string[] = [
      '================== HL 自适应跟单台诊断报告 ==================',
      `生成时间: ${now} (UTC+8)`,
      `运行时长: ${status.uptime}`,
      `运行模式: ${status.dryRun ? '模拟演习 DRY_RUN' : '实盘交易 LIVE'} | XYZ美股: ${status.followXyz ? '已开启' : '关闭'}`,
      `密钥状态: ${status.keyMode === 'full' ? '完整签名就绪' : status.keyMode === 'readonly' ? '只读地址' : '未配置'} (主地址: ${status.masterAddressMasked || '未绑定'})`,
      `引擎心跳: ${status.engineHeartbeat} | 上次REST补漏: ${status.lastRestPollTime}`,
      `WebSocket连接: ${status.wsConnected ? '已连接 (活跃)' : '断开 (REST兜底中)'}`,
      `账户模式: ${status.abstractionMode} | 1h开仓: ${status.opens1h}/${status.maxOpens1h}`,
      `当前策略状态: ${status.autoModeDesc}`,
      `账户净值: ${account.configured ? fmtUsd(account.equity) : '未配置'} | 浮盈: ${account.configured ? fmtSignedUsd(account.upnl) : '--'} | 现货: ${account.configured ? fmtUsd(account.spotStables) : '--'} | 合约: ${account.configured ? fmtUsd(account.perpAv) : '--'}`,
      `名义持仓: ${account.configured ? fmtUsd(account.notional) : '--'} | 有效杠杆: ${account.configured ? `${account.leverage}x` : '--'} (封顶 ${status.maxLeverage}x)`,
      `推送状态: ${status.notifyEnabled ? '已开启' : '未开启'} (TG: ${status.notifyChannels?.telegram ? '已配' : '未配'}, Webhook: ${status.notifyChannels?.webhook ? '已配' : '未配'})`,
      '',
      '------------------ 大神实时状态 ------------------',
      `[#15] 净值: ${fmtUsd(l15?.liveEquity)} | 配额: ${(Number(l15?.weight || 0) * 100).toFixed(0)}% | 比例: ${l15?.ratio.toFixed(6)} | 24h净充: ${fmtSignedUsd(l15?.inflow24h, 0)} | 状态: ${l15?.paused ? `暂停(${l15.pauseReason})` : '正常'}`,
      `[#7]  净值: ${fmtUsd(l7?.liveEquity)} | 配额: ${(Number(l7?.weight || 0) * 100).toFixed(0)}% | 比例: ${l7?.ratio.toFixed(6)} | 24h净充: ${fmtSignedUsd(l7?.inflow24h, 0)} | 状态: ${l7?.onlyReduce ? '仅平不开收尾' : l7?.paused ? `暂停(${l7.pauseReason})` : '正常'}`,
      '',
      '------------------ 最近运行日志 (最新 60 条) ------------------',
      ...logs.slice(-60),
      '==============================================================',
    ];

    return lines.join('\n');
  }

  async function handleCopyReport() {
    try {
      const text = generateDiagnosticReport();
      await navigator.clipboard.writeText(text);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2000);
    } catch {
      // fallback
    }
  }

  function handleDownloadLogs() {
    const content = logs.join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '_');
    a.href = url;
    a.download = `hl_copy_logs_${ts}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="bg-[#101622] border border-white/10 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">引擎运行与成交审计日志</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            实时记录真实服务端运行事件、净值校对与实盘/模拟回执（遇到问题可一键复制报告发给开发者秒排查）
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleCopyReport()}
            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            {copiedReport ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedReport ? '已复制！直接粘贴发送即可' : '📋 一键复制排查报告'}
          </button>
          <button
            type="button"
            onClick={handleDownloadLogs}
            className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            导出全部日志 (.txt)
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/8">
        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            aria-label="筛选日志"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选币种、TID 或关键词..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#090d14] border border-white/15 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoScroll}
            onChange={(e) => setAutoScroll(e.target.checked)}
            className="accent-blue-500"
          />
          自动滚到底部 (最新在下)
        </label>
      </div>

      <div
        ref={boxRef}
        className="bg-[#070a10] border border-white/10 rounded-lg p-4 h-[500px] overflow-y-auto font-mono text-xs leading-6 text-slate-300 whitespace-pre-wrap select-text"
      >
        {filtered.length > 0 ? filtered.join('\n') : '暂无匹配日志'}
      </div>
    </section>
  );
}
