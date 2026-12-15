import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import type { AuthStatus } from '../types/console';

interface AuthGateProps {
  authStatus: AuthStatus;
  onAuthenticated: (token: string) => void;
}

export function AuthGate({ authStatus, onAuthenticated }: AuthGateProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isFirstRunSetup = !authStatus.authConfigured;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    const trimmed = password.trim();
    if (!trimmed) {
      setError('请输入控制台密码');
      return;
    }

    if (isFirstRunSetup) {
      if (trimmed.length < 6) {
        setError('初始密码长度至少为 6 位');
        return;
      }
      if (trimmed !== confirmPassword.trim()) {
        setError('两次输入的密码不一致');
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = isFirstRunSetup ? '/api/auth/claim' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: trimmed }),
      });
      const data = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setError(data.error ?? '验证失败，请重试');
        return;
      }
      onAuthenticated(data.token);
    } catch {
      setError('无法连接后端服务，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#090d14] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-[#101622] border border-white/10 rounded-xl p-8">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
            {isFirstRunSetup ? <ShieldCheck className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-white">
              {isFirstRunSetup ? '设置控制台访问密码' : 'Hyperliquid 跟单控制台'}
            </h1>
            <p className="text-xs text-slate-400">
              {isFirstRunSetup
                ? '首次启动保护 · 密码将使用 scrypt 哈希保存于服务端'
                : authStatus.hasEnvPassword
                  ? '已启用服务端 WEB_PASSWORD 环境变量校验'
                  : '请输入管理员密码以解锁实时监控与操作权限'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 mt-6">
          <div>
            <label htmlFor="console-password" className="block text-xs font-medium text-slate-300 mb-1.5">
              {isFirstRunSetup ? '设置管理员密码（至少 6 位）' : '访问密码'}
            </label>
            <input
              id="console-password"
              type="password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={isFirstRunSetup ? '输入新密码...' : '输入控制台密码...'}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-white/15 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          {isFirstRunSetup && (
            <div>
              <label htmlFor="console-password-confirm" className="block text-xs font-medium text-slate-300 mb-1.5">
                确认密码
              </label>
              <input
                id="console-password-confirm"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入以确认..."
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090d14] border border-white/15 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-sm font-semibold text-white transition-colors whitespace-nowrap"
          >
            {submitting ? '正在验证...' : isFirstRunSetup ? '保存密码并进入控制台' : '解锁控制台'}
          </button>
        </form>
      </div>
    </div>
  );
}
