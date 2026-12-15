import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';

interface LogsViewProps {
  logs: string[];
}

export function LogsView({ logs }: LogsViewProps) {
  const [query, setQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const filtered = query.trim()
    ? logs.filter((line) => line.toLowerCase().includes(query.trim().toLowerCase()))
    : logs;

  useEffect(() => {
    if (autoScroll && boxRef.current) {
      boxRef.current.scrollTop = boxRef.current.scrollHeight;
    }
  }, [filtered.length, autoScroll]);

  return (
    <section className="bg-[#101622] border border-white/10 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">引擎运行与成交审计日志</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            仅记录真实服务端运行事件、净值校对与实盘/模拟回执（无任何虚假占位日志）
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              aria-label="筛选日志"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选币种或关键词..."
              className="pl-8 pr-3 py-1.5 rounded-lg bg-[#090d14] border border-white/15 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="accent-blue-500"
            />
            自动滚到底部
          </label>
        </div>
      </div>

      <div
        ref={boxRef}
        className="bg-[#070a10] border border-white/10 rounded-lg p-4 h-[480px] overflow-y-auto font-mono text-xs leading-6 text-slate-300 whitespace-pre-wrap"
      >
        {filtered.length > 0 ? filtered.join('\n') : '暂无匹配日志'}
      </div>
    </section>
  );
}
