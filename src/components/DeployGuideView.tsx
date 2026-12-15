import { useState } from 'react';
import { Check, Copy, Download, RefreshCw, Terminal } from 'lucide-react';

interface DeployGuideViewProps {
  token: string;
}

const REPO_URL = 'https://github.com/ortersq/DaShen.git';

const ONE_CLICK_SERVER_CMD = `git clone https://github.com/ortersq/DaShen.git hl-copy-bot && cd hl-copy-bot && bash deploy.sh`;

const ONE_CLICK_UPDATE_CMD = `cd hl-copy-bot && bash update.sh`;

const GITHUB_COMMANDS = `git init
git add .
git commit -m "feat: hyperliquid adaptive copy trading console v6.3"
git branch -M main
git remote add origin https://github.com/ortersq/DaShen.git
git push -u origin main`;

const ENV_TEMPLATE = `MASTER_ADDRESS=0x你的42位主钱包地址
AGENT_PRIVATE_KEY=你的API_Wallet私钥
WEB_PASSWORD=请设置强密码
DRY_RUN=true
FOLLOW_XYZ=true
PORT=3000
HOST=0.0.0.0`;

export function DeployGuideView({ token }: DeployGuideViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  }

  async function handleDownloadPython() {
    const res = await fetch('/api/download/python-bot', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'hl_copy_bot.py';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      {/* 1. One-click Deploy & One-click Update Cards */}
      <section className="bg-[#101622] border border-white/10 rounded-xl p-6 space-y-6">
        {/* One Click Deploy */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-blue-400" />
                <h2 className="text-base font-semibold text-white">1. 服务器一键部署命令（Ubuntu / Debian VPS）</h2>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                目标仓库：<span className="font-mono text-slate-200">{REPO_URL}</span>。一键自动安装 Node.js 22、拉取编译、交互式填写 .env 并使用 PM2 启动开机自启守护。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void copyText('oneclick', ONE_CLICK_SERVER_CMD)}
              className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              {copiedId === 'oneclick' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === 'oneclick' ? '已复制命令' : '复制一键部署命令'}
            </button>
          </div>

          <pre className="bg-[#070a10] border border-white/10 rounded-lg p-4 text-xs font-mono text-emerald-300 overflow-x-auto leading-relaxed">
            {ONE_CLICK_SERVER_CMD}
          </pre>
        </div>

        {/* One Click Update (Non-disruptive) */}
        <div className="space-y-3 pt-4 border-t border-white/8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-emerald-400" />
                <h2 className="text-base font-semibold text-white">2. 服务器一键无损更新命令（绝不影响在跑的策略）</h2>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                自动备份现有 <span className="font-mono text-slate-200">.env</span> 密钥与 <span className="font-mono text-slate-200">copy_state_*.json</span> 虚拟持仓账本，不停机预编译新代码，并通过 PM2 热重载无缝接续，分毫不漏单。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void copyText('oneclick-update', ONE_CLICK_UPDATE_CMD)}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              {copiedId === 'oneclick-update' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === 'oneclick-update' ? '已复制更新命令' : '复制一键更新命令'}
            </button>
          </div>

          <pre className="bg-[#070a10] border border-white/10 rounded-lg p-4 text-xs font-mono text-emerald-300 overflow-x-auto leading-relaxed">
            {ONE_CLICK_UPDATE_CMD}
          </pre>
        </div>

        {/* GitHub & Env Details */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-4 border-t border-white/8">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">3. 本地推送到该 GitHub 仓库命令</h3>
              <button
                type="button"
                onClick={() => void copyText('github', GITHUB_COMMANDS)}
                className="px-2.5 py-1 rounded-md bg-white/5 hover:bg-white/10 text-xs text-slate-300 inline-flex items-center gap-1 whitespace-nowrap"
              >
                {copiedId === 'github' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedId === 'github' ? '已复制' : '复制'}
              </button>
            </div>
            <pre className="bg-[#070a10] border border-white/10 rounded-lg p-3.5 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
              {GITHUB_COMMANDS}
            </pre>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">4. 服务端 .env 环境变量模板</h3>
              <button
                type="button"
                onClick={() => void copyText('env', ENV_TEMPLATE)}
                className="px-2.5 py-1 rounded-md bg-white/5 hover:bg-white/10 text-xs text-slate-300 inline-flex items-center gap-1 whitespace-nowrap"
              >
                {copiedId === 'env' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedId === 'env' ? '已复制' : '复制'}
              </button>
            </div>
            <pre className="bg-[#070a10] border border-white/10 rounded-lg p-3.5 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
              {ENV_TEMPLATE}
            </pre>
          </div>
        </div>
      </section>

      {/* Standalone python bot */}
      <section className="bg-[#101622] border border-white/10 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-white">附：Python v6.3 独立脚本 (hl_copy_bot.py)</h3>
          <p className="text-xs text-slate-400 mt-1">
            仓库同时在 <span className="font-mono text-slate-300">python/hl_copy_bot.py</span> 保持最新 v6.3 完整实现，支持独立作为后台 daemon 运行。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleDownloadPython()}
          className="px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          下载 hl_copy_bot.py (v6.3)
        </button>
      </section>
    </div>
  );
}
