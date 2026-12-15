import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import {
  claimInitialPassword,
  hasEnvPassword,
  isAuthConfigured,
  issueSessionToken,
  requireAuth,
  verifyPassword,
} from './src/server/auth';
import { HyperliquidCopyEngine } from './src/server/botEngine';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

async function main() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '256kb' }));

  const engine = new HyperliquidCopyEngine();
  await engine.start();

  // Auth routes
  app.get('/api/auth/status', (_req, res) => {
    res.json({
      authConfigured: isAuthConfigured(),
      hasEnvPassword: hasEnvPassword(),
    });
  });

  app.post('/api/auth/claim', (req, res) => {
    if (isAuthConfigured()) {
      res.status(409).json({ error: '控制台密码已设置，请直接登录' });
      return;
    }
    const password = String(req.body?.password ?? '');
    try {
      const ok = claimInitialPassword(password);
      if (!ok) {
        res.status(409).json({ error: '控制台密码已设置，请直接登录' });
        return;
      }
      const token = issueSessionToken();
      res.json({ token });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : '设置密码失败' });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    if (!isAuthConfigured()) {
      res.status(400).json({ error: '请先设置初始访问密码' });
      return;
    }
    const password = String(req.body?.password ?? '');
    if (!verifyPassword(password)) {
      res.status(401).json({ error: '密码错误，请重新输入' });
      return;
    }
    const token = issueSessionToken();
    res.json({ token });
  });

  // Protected API routes
  app.get('/api/status', requireAuth, (_req, res) => {
    res.json(engine.getStatusSnapshot());
  });

  app.post('/api/refresh', requireAuth, async (_req, res) => {
    try {
      await engine.refreshAll(true);
      res.json({ ok: true, status: engine.getStatusSnapshot() });
    } catch (e) {
      res.status(500).json({ error: e instanceof Error ? e.message : '刷新失败' });
    }
  });

  app.post('/api/config/wallet', requireAuth, async (req, res) => {
    try {
      const result = await engine.configureWallet({
        masterAddress: typeof req.body?.masterAddress === 'string' ? req.body.masterAddress : undefined,
        agentPrivateKey:
          typeof req.body?.agentPrivateKey === 'string' ? req.body.agentPrivateKey : undefined,
        clear: Boolean(req.body?.clear),
      });
      res.json({ ok: true, ...result, status: engine.getStatusSnapshot() });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : '钱包配置失败' });
    }
  });

  app.post('/api/config/settings', requireAuth, async (req, res) => {
    try {
      await engine.updateSettings({
        dryRun: typeof req.body?.dryRun === 'boolean' ? req.body.dryRun : undefined,
        followXyz: typeof req.body?.followXyz === 'boolean' ? req.body.followXyz : undefined,
        notifyWebhookUrl:
          typeof req.body?.notifyWebhookUrl === 'string' ? req.body.notifyWebhookUrl : undefined,
        tgBotToken: typeof req.body?.tgBotToken === 'string' ? req.body.tgBotToken : undefined,
        tgChatId: typeof req.body?.tgChatId === 'string' ? req.body.tgChatId : undefined,
      });
      res.json({ ok: true, status: engine.getStatusSnapshot() });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : '更新设置失败' });
    }
  });

  app.post('/api/toggle_leader', requireAuth, (req, res) => {
    const address = String(req.body?.address ?? '');
    engine.toggleLeaderPause(address);
    res.json({ ok: true, status: engine.getStatusSnapshot() });
  });

  app.post('/api/toggle_global_pause', requireAuth, (_req, res) => {
    engine.toggleGlobalPause();
    res.json({ ok: true, status: engine.getStatusSnapshot() });
  });

  app.post('/api/emergency_close_all', requireAuth, async (_req, res) => {
    try {
      await engine.emergencyCloseAll();
      res.json({ ok: true, status: engine.getStatusSnapshot() });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : '一键全平失败' });
    }
  });

  app.post('/api/notify/test', requireAuth, async (_req, res) => {
    try {
      const result = await engine.sendTestNotification();
      res.json({ ...result, status: engine.getStatusSnapshot() });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : '发送测试通知失败' });
    }
  });

  app.get('/api/leader_trades', requireAuth, async (req, res) => {
    try {
      const days = Math.min(60, Math.max(1, Number(req.query.days ?? 30)));
      const force = req.query.force === 'true' || req.query.force === '1';
      const data = await engine.getLeaderDetailedTrades(days, force);
      res.json(data);
    } catch (e) {
      res.status(500).json({
        ok: false,
        error: e instanceof Error ? e.message : '获取大神操作日志失败',
      });
    }
  });

  // Download standalone Python v6.3 script if user wants it
  app.get('/api/download/python-bot', requireAuth, (_req, res) => {
    const pyPath = path.resolve(process.cwd(), 'python', 'hl_copy_bot.py');
    if (!fs.existsSync(pyPath)) {
      res.status(404).json({ error: 'hl_copy_bot.py not found' });
      return;
    }
    res.download(pyPath, 'hl_copy_bot.py');
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`Hyperliquid Copy Console listening on http://${HOST}:${PORT}`);
  });

  const shutdown = () => {
    engine.stop();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
