import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';

interface DeployGuideViewProps {
  token: string;
}

const GITHUB_COMMANDS = `git init
git add .
git commit -m "init: hyperliquid adaptive copy trading console v6.3"
git branch -M main
git remote add origin https://github.com/你的用户名/你的仓库名.git
git push -u origin main`;

const ONE_CLICK_SERVER_CMD = `git clone https://github.com/你的用户名/你的仓库名.git hl-copy-bot && cd hl-copy-bot && bash deploy.sh`;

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
      <section className="bg-[#101622] border border-white/10 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-white">1. 服务器一键部署命令（Ubuntu / Debian VPS）</h2>
            <p className="text-xs text-slate-400 mt-1">
              仓库根目录已内置 <span className="font-mono text-slate-200">deploy.sh</span>，自动安装 Node.js 22、构建前后端、引导填写 .env 密钥并使用 PM2 后台守护开机自启。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void copyText('oneclick', ONE_CLICK_SERVER_CMD)}
            className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {copiedId === 'oneclick' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedId === 'oneclick' ? '已复制命令' : '复制一键部署命令'}
          </button>
        </div>

        <pre className="bg-[#070a10] border border-white/10 rounded-lg p-4 text-xs font-mono text-emerald-300 overflow-x-auto">
          {ONE_CLICK_SERVER_CMD}
        </pre>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2 border-t border-white/8">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">2. 上传到 GitHub 命令</h3>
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
              <h3 className="text-sm font-semibold text-white">3. 服务端 .env 环境变量模板</h3>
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

      <section className="bg-[#101622] border border-white/10 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-white">附：Python v6.3 独立脚本 (hl_copy_bot.py)</h3>
          <p className="text-xs text-slate-400 mt-1">
            仓库同时在 <span className="font-mono text-slate-300">python/hl_copy_bot.py</span> 保留了你的完整 v6.3 Python 原版脚本，并支持用 systemd 托管运行。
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
