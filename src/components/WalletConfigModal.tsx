import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { ConsoleStatus } from '../types/console';

interface WalletConfigModalProps {
  open: boolean;
  status: ConsoleStatus;
  token: string;
  onClose: () => void;
  onUpdated: (next: ConsoleStatus) => void;
}

export function WalletConfigModal({
  open,
  status,
  token,
  onClose,
  onUpdated,
}: WalletConfigModalProps) {
  const [masterAddress, setMasterAddress] = useState(status.masterAddress || '');
  const [agentPrivateKey, setAgentPrivateKey] = useState('');
  const [dryRun, setDryRun] = useState(status.dryRun);
  const [followXyz, setFollowXyz] = useState(status.followXyz);
  const [notifyWebhookUrl, setNotifyWebhookUrl] = useState('');
  const [tgBotToken, setTgBotToken] = useState('');
  const [tgChatId, setTgChatId] = useState('');
  const [error, setError] = useState('');
  const [testSuccess, setTestSuccess] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMasterAddress(status.masterAddress || '');
    setDryRun(status.dryRun);
    setFollowXyz(status.followXyz);
    setError('');
    setTestSuccess('');
  }, [open, status.masterAddress, status.dryRun, status.followXyz]);

  if (!open) return null;

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const trimmedAddr = masterAddress.trim();
      if (trimmedAddr) {
        const walletRes = await fetch('/api/config/wallet', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            masterAddress: trimmedAddr,
            agentPrivateKey: agentPrivateKey.trim() || undefined,
          }),
        });
        const walletData = (await walletRes.json()) as { status?: ConsoleStatus; error?: string };
        if (!walletRes.ok) {
          setError(walletData.error ?? '保存钱包配置失败');
          setSaving(false);
          return;
        }
        if (walletData.status) {
          onUpdated(walletData.status);
        }
      }

      const settingsRes = await fetch('/api/config/settings', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          dryRun,
          followXyz,
          ...(notifyWebhookUrl.trim() ? { notifyWebhookUrl: notifyWebhookUrl.trim() } : {}),
          ...(tgBotToken.trim() ? { tgBotToken: tgBotToken.trim() } : {}),
          ...(tgChatId.trim() ? { tgChatId: tgChatId.trim() } : {}),
        }),
      });
      const settingsData = (await settingsRes.json()) as { status?: ConsoleStatus; error?: string };
      if (!settingsRes.ok) {
        setError(settingsData.error ?? '更新运行设置失败');
        setSaving(false);
        return;
      }
      if (settingsData.status) {
        onUpdated(settingsData.status);
      }
      setAgentPrivateKey('');
      onClose();
    } catch {
      setError('请求失败，请检查网络连接');
    } finally {
      setSaving(false);
    }
  }

  async function handleClearWallet() {
    setError('');
    setSaving(true);
    try {
      const res = await fetch('/api/config/wallet', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ clear: true }),
      });
      const data = (await res.json()) as { status?: ConsoleStatus; error?: string };
      if (!res.ok) {
        setError(data.error ?? '清除配置失败');
        return;
      }
      setMasterAddress('');
      setAgentPrivateKey('');
      if (data.status) onUpdated(data.status);
      onClose();
    } catch {
      setError('请求失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wallet-modal-title"
    >
      <div className="w-full max-w-xl bg-[#101622] border border-white/10 rounded-xl p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between pb-4 border-b border-white/10">
          <div>
            <h2 id="wallet-modal-title" className="text-base font-semibold text-white">
              连接 Hyperliquid 钱包与引擎参数
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              仅填入主钱包公开地址即可进行实时只读监控与 DRY_RUN 模拟；API 私钥仅驻留服务端内存，绝不写入浏览器或返传前端。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/5"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4 mt-5">
          <div>
            <label htmlFor="master-address-input" className="block text-xs font-medium text-slate-300 mb-1.5">
              主钱包公开地址 (MASTER_ADDRESS)
            </label>
            <input
              id="master-address-input"
              type="text"
              value={masterAddress}
              onChange={(e) => setMasterAddress(e.target.value)}
              placeholder="0x 开头 42 位主钱包地址（只读查询余额与真实持仓）"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-white/15 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label htmlFor="agent-key-input" className="block text-xs font-medium text-slate-300 mb-1.5">
              API Wallet 私钥 (可选 · 仅驻留内存，生产服务器请写入 .env)
            </label>
            <input
              id="agent-key-input"
              type="password"
              value={agentPrivateKey}
              onChange={(e) => setAgentPrivateKey(e.target.value)}
              placeholder={
                status.hasAgentPrivateKey
                  ? '已加载服务端私钥（留空保持不变）'
                  : '从 app.hyperliquid.xyz/API 生成（无提现权限）'
              }
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-white/15 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <label className="flex items-center justify-between px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-white/10 cursor-pointer">
              <div>
                <span className="block text-xs font-medium text-slate-200">模拟演习模式 (DRY_RUN)</span>
                <span className="block text-[11px] text-slate-400">开启后只打印日志不发实盘单</span>
              </div>
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                className="w-4 h-4 accent-blue-500"
              />
            </label>

            <label className="flex items-center justify-between px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-white/10 cursor-pointer">
              <div>
                <span className="block text-xs font-medium text-slate-200">跟踪 XYZ 美股合约</span>
                <span className="block text-[11px] text-slate-400">默认开启：同步合约账户下的 xyz: 美股与指数标的（E_7 爆发核必需）</span>
              </div>
              <input
                type="checkbox"
                checked={followXyz}
                onChange={(e) => setFollowXyz(e.target.checked)}
                className="w-4 h-4 accent-blue-500"
              />
            </label>
          </div>

          <div className="pt-2 border-t border-white/10 space-y-3">
            <p className="text-xs font-medium text-slate-300">手机实时推送通知（选填 · 留空保持服务端 .env 配置）</p>
            <div>
              <label htmlFor="webhook-input" className="block text-[11px] text-slate-400 mb-1">
                Bark / 飞书 / 钉钉 Webhook URL
              </label>
              <input
                id="webhook-input"
                type="url"
                value={notifyWebhookUrl}
                onChange={(e) => setNotifyWebhookUrl(e.target.value)}
                placeholder="https://api.day.app/你的Key/"
                className="w-full px-3 py-2 rounded-lg bg-[#090d14] border border-white/15 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="tg-token-input" className="block text-[11px] text-slate-400 mb-1">
                  Telegram Bot Token
                </label>
                <input
                  id="tg-token-input"
                  type="password"
                  value={tgBotToken}
                  onChange={(e) => setTgBotToken(e.target.value)}
                  placeholder="可选"
                  className="w-full px-3 py-2 rounded-lg bg-[#090d14] border border-white/15 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
              <div>
                <label htmlFor="tg-chat-input" className="block text-[11px] text-slate-400 mb-1">
                  Telegram Chat ID
                </label>
                <input
                  id="tg-chat-input"
                  type="text"
                  value={tgChatId}
                  onChange={(e) => setTgChatId(e.target.value)}
                  placeholder="可选"
                  className="w-full px-3 py-2 rounded-lg bg-[#090d14] border border-white/15 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={async () => {
                  setError('');
                  setTestSuccess('');
                  try {
                    // Update settings first if user typed them
                    if (notifyWebhookUrl.trim() || tgBotToken.trim() || tgChatId.trim()) {
                      const setRes = await fetch('/api/config/settings', {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          ...(notifyWebhookUrl.trim() ? { notifyWebhookUrl: notifyWebhookUrl.trim() } : {}),
                          ...(tgBotToken.trim() ? { tgBotToken: tgBotToken.trim() } : {}),
                          ...(tgChatId.trim() ? { tgChatId: tgChatId.trim() } : {}),
                        }),
                      });
                      const setJson = (await setRes.json()) as { error?: string };
                      if (!setRes.ok) {
                        setError(setJson.error ?? '保存推送参数失败');
                        return;
                      }
                    }
                    const res = await fetch('/api/notify/test', {
                      method: 'POST',
                      headers: { Authorization: `Bearer ${token}` },
                    });
                    const d = (await res.json()) as { ok?: boolean; message?: string; error?: string };
                    if (!res.ok) {
                      setError(d.error ?? '测试推送失败，请核对 Token 和 Chat ID');
                    } else {
                      setTestSuccess(`测试消息已成功发出（${d.message || '请查看手机通知'}）`);
                    }
                  } catch (err) {
                    setError('发送测试推送失败: ' + String(err));
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-xs font-medium text-blue-300"
              >
                🔔 立即测试推送连通性
              </button>
            </div>
          </div>

          {testSuccess && (
            <p role="status" className="text-xs text-emerald-400">
              {testSuccess}
            </p>
          )}

          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/10">
            {status.hasMasterAddress ? (
              <button
                type="button"
                onClick={handleClearWallet}
                disabled={saving}
                className="px-3.5 py-2 rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 text-xs font-medium whitespace-nowrap"
              >
                断开当前钱包
              </button>
            ) : (
              <span className="text-xs text-slate-500">当前未连接钱包</span>
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-xs font-medium text-slate-200 whitespace-nowrap"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-semibold text-white whitespace-nowrap"
              >
                {saving ? '保存中...' : '保存并刷新真实数据'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
