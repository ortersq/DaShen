import fs from 'node:fs';
import path from 'node:path';
import {
  ExchangeClient,
  HttpTransport,
  InfoClient,
  SubscriptionClient,
  WebSocketTransport,
} from '@nktkas/hyperliquid';
import { formatPrice, formatSize, SymbolConverter } from '@nktkas/hyperliquid/utils';
import { isAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import WebSocket from 'ws';
import {
  ENGINE_CONSTANTS,
  LEADERS,
  aggregateBatchFills,
  buildBarkNotifyUrl,
  checkAndRecordOpenWave,
  compute24hNetInflow,
  computeSafeLeaderRatio,
  determineAutoWeights,
  floorSize,
  isTradablePerpCoin,
  makeFillDedupKey,
  planFullCloseOnLeaderFlat,
  prioritizeBatchesForFlush,
  roundHlPrice,
  shouldAdvanceRestPoll,
  type FillEvent,
  type LedgerUpdateEvent,
} from '../engine/copyLogic';
import type {
  DetailedTradeFill,
  DetailedTradesResponse,
  LeaderTradesSummary,
} from '../types/console';

export type KeyMode = 'unconfigured' | 'readonly' | 'full';

export interface PositionSnapshot {
  dex: string;
  coin: string;
  side: '多' | '空';
  szi: number;
  entryPx: number;
  notional: number;
  upnl: number;
  lev: string | number;
}

export interface AccountSnapshot {
  configured: boolean;
  equity: number | null;
  notional: number | null;
  upnl: number | null;
  spotStables: number | null;
  perpAv: number | null;
  leverage: number | null;
  positions: PositionSnapshot[];
  updatedAt: string | null;
  updatedTs: number;
}

export interface RecentLeaderFill {
  tid: string;
  time: number;
  coin: string;
  side: string;
  dir: string;
  sz: number;
  px: number;
  notional: number;
  closedPnl: number;
}

export interface LeaderSnapshot {
  address: string;
  name: string;
  triWeight: number;
  dualWeight: number;
  weight: number;
  liveEquity: number | null;
  inflow24h: number | null;
  ratio: number;
  paused: boolean;
  onlyReduce: boolean;
  manualPaused: boolean;
  autoPaused: boolean;
  pauseReason: string;
  virtualPos: Record<string, number>;
  pendingDelta: Record<string, number>;
  onchainPositions: PositionSnapshot[];
  recentFills: RecentLeaderFill[];
  lastFetchedAt: string | null;
  fetchError: string | null;
}

interface PersistedBotState {
  virtualPos: Record<string, Record<string, number>>;
  pendingDelta: Record<string, Record<string, number>>;
  lastRestPoll: number;
  processedTids: Record<string, number>;
  onlyReduce: Record<string, boolean>;
  manualPaused: Record<string, boolean>;
  globalManualPause: boolean;
  globalPauseReason: string;
  openTimestamps: number[];
  lastCoinWave: Record<string, number>;
  lastHeartbeatDate: string;
  tier?: number;
  wasDual: boolean;
}

function isSafeWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function maskAddress(addr: string): string {
  if (!addr || addr.length < 12) return '';
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function createEmptyState(): PersistedBotState {
  const virtualPos: Record<string, Record<string, number>> = {};
  const pendingDelta: Record<string, Record<string, number>> = {};
  const onlyReduce: Record<string, boolean> = {};
  const manualPaused: Record<string, boolean> = {};
  for (const a of Object.keys(LEADERS)) {
    virtualPos[a] = {};
    pendingDelta[a] = {};
    onlyReduce[a] = false;
    manualPaused[a] = false;
  }
  return {
    virtualPos,
    pendingDelta,
    lastRestPoll: 0,
    processedTids: {},
    onlyReduce,
    manualPaused,
    globalManualPause: false,
    globalPauseReason: '',
    openTimestamps: [],
    lastCoinWave: {},
    lastHeartbeatDate: '',
    tier: 1,
    wasDual: false,
  };
}

export class HyperliquidCopyEngine {
  private startTimeMs = Date.now();
  private dryRun = process.env.DRY_RUN !== 'false';
  private followXyz =
    process.env.FOLLOW_XYZ !== undefined
      ? process.env.FOLLOW_XYZ === 'true'
      : ENGINE_CONSTANTS.FOLLOW_XYZ;
  private notifyInDryRun = process.env.NOTIFY_IN_DRY_RUN === 'true';

  private masterAddress = '';
  private agentPrivateKey = '';
  private tgBotToken = (process.env.TG_BOT_TOKEN ?? '').trim();
  private tgChatId = (process.env.TG_CHAT_ID ?? '').trim();
  private notifyWebhookUrl = (process.env.NOTIFY_WEBHOOK_URL ?? '').trim();

  private httpTransport = new HttpTransport({ timeout: 15000 });
  private infoClient = new InfoClient({ transport: this.httpTransport });
  private symbolConverter: SymbolConverter | null = null;
  private exchangeClient: ExchangeClient | null = null;
  private wsTransport: WebSocketTransport | null = null;
  private subClient: SubscriptionClient | null = null;
  private wsConnected = false;

  private state: PersistedBotState = createEmptyState();
  private minSessionIngestMs = Date.now();
  private seenTids = new Map<string, number>();
  private fillBuffer = new Map<string, FillEvent[]>();
  private bufferFirstArrival = new Map<string, number>();
  private bufferLastArrival = new Map<string, number>();
  private leverageSetCoins = new Set<string>();
  private coinMaxLeverage = new Map<string, number>();
  private lastSymbolReloadMs = 0;
  private stateEpoch = 0;
  private lastOrphanCloseRetryMs = new Map<string, number>();
  private notifyCooldown = new Map<string, number>();
  private recentLogs: string[] = [];

  private accountAbstractionMode = '未配置';
  private autoModeDesc = '未配置主钱包地址（只读监控公开大神，不展示虚假账户数据）';
  private liveWeights: Record<string, number> = Object.fromEntries(
    Object.entries(LEADERS).map(([addr, cfg]) => [addr, cfg.triWeight])
  );
  private liveRatios: Record<string, number> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, 0])
  );
  private leaderLiveEquities: Record<string, number | null> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, null])
  );
  private leaderInflow24h: Record<string, number | null> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, null])
  );
  private leaderAutoPaused: Record<string, boolean> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, false])
  );
  private leaderPauseReason: Record<string, string> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, ''])
  );
  private leaderOnchainPositions: Record<string, PositionSnapshot[]> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, []])
  );
  private leaderRecentFills: Record<string, RecentLeaderFill[]> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, []])
  );
  private leaderLastFetchedAt: Record<string, string | null> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, null])
  );
  private leaderFetchErrors: Record<string, string | null> = Object.fromEntries(
    Object.keys(LEADERS).map((addr) => [addr, null])
  );

  private accountSnapshot: AccountSnapshot = {
    configured: false,
    equity: null,
    notional: null,
    upnl: null,
    spotStables: null,
    perpAv: null,
    leverage: null,
    positions: [],
    updatedAt: null,
    updatedTs: 0,
  };

  private batchTimer: NodeJS.Timeout | null = null;
  private snapshotTimer: NodeJS.Timeout | null = null;
  private ratioTimer: NodeJS.Timeout | null = null;
  private restPollTimer: NodeJS.Timeout | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private isFlushing = false;
  private isPolling = false;
  private started = false;
  private detailedTradesCache: {
    timestamp: number;
    days: number;
    data: DetailedTradesResponse;
  } | null = null;

  private getStateFilePath(): string {
    return path.resolve(process.cwd(), this.dryRun ? 'copy_state_dry.json' : 'copy_state_live.json');
  }

  private getPerpDexs(): string[] {
    return this.followXyz ? ['', 'xyz'] : [''];
  }

  private formatTsTz8(date = new Date()): string {
    return date.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  private formatHmsTz8(date = new Date()): string {
    return date.toLocaleTimeString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  private logMsg(msg: string): void {
    const line = `[${this.formatTsTz8()}] ${msg}`;
    console.log(line);
    this.recentLogs.push(line);
    if (this.recentLogs.length > 150) {
      this.recentLogs.shift();
    }

    if (
      msg.includes('[实际成交]') ||
      msg.includes('[紧急]') ||
      msg.includes('[熔断]') ||
      msg.includes('[启动对账差异]')
    ) {
      void this.sendPhoneNotify(line);
    } else if (msg.includes('[模拟下单]') && this.notifyInDryRun) {
      void this.sendPhoneNotify(line);
    } else if (msg.includes('[下单被拒]') || msg.includes('[执行异常]')) {
      void this.sendPhoneNotify(line, 'err_reject', 60);
    } else if (msg.includes('[总杠杆封顶]')) {
      void this.sendPhoneNotify(line, 'lev_block', 60);
    }
  }

  public hasNotifyConfigured(): boolean {
    return Boolean((this.tgBotToken && this.tgChatId) || this.notifyWebhookUrl);
  }

  private async sendPhoneNotify(text: string, cooldownKey?: string, cooldownSec = 60): Promise<void> {
    if (!this.hasNotifyConfigured()) return;
    if (cooldownKey) {
      const nowS = Date.now() / 1000;
      const last = this.notifyCooldown.get(cooldownKey) ?? 0;
      if (nowS - last < cooldownSec) return;
      this.notifyCooldown.set(cooldownKey, nowS);
    }

    try {
      if (this.tgBotToken && this.tgChatId) {
        await fetch(`https://api.telegram.org/bot${this.tgBotToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: this.tgChatId, text }),
          signal: AbortSignal.timeout(10000),
        });
      }
      if (this.notifyWebhookUrl && isSafeWebhookUrl(this.notifyWebhookUrl)) {
        const wh = this.notifyWebhookUrl.trim();
        const whLow = wh.toLowerCase();
        if (whLow.includes('api.day.app')) {
          const url = buildBarkNotifyUrl(wh, 'HL跟单提醒', text);
          await fetch(url, { signal: AbortSignal.timeout(10000) });
        } else if (whLow.includes('dingtalk') || whLow.includes('qyapi.weixin.qq.com')) {
          await fetch(wh, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
            signal: AbortSignal.timeout(10000),
          });
        } else {
          await fetch(wh, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msg_type: 'text', content: { text } }),
            signal: AbortSignal.timeout(10000),
          });
        }
      }
    } catch {
      // swallow outbound notification failure
    }
  }

  private loadState(): void {
    const stateFile = this.getStateFilePath();
    let loaded: Partial<PersistedBotState> | null = null;
    try {
      if (fs.existsSync(stateFile)) {
        loaded = JSON.parse(fs.readFileSync(stateFile, 'utf-8')) as Partial<PersistedBotState>;
      }
    } catch {
      loaded = null;
    }

    const base = createEmptyState();
    if (loaded && loaded.virtualPos && loaded.pendingDelta) {
      const virtualPos: Record<string, Record<string, number>> = {};
      const pendingDelta: Record<string, Record<string, number>> = {};
      const onlyReduce: Record<string, boolean> = {};
      const manualPaused: Record<string, boolean> = {};
      for (const a of Object.keys(LEADERS)) {
        virtualPos[a] = loaded.virtualPos[a] ?? {};
        pendingDelta[a] = loaded.pendingDelta[a] ?? {};
        onlyReduce[a] = Boolean(loaded.onlyReduce?.[a]);
        manualPaused[a] = Boolean(loaded.manualPaused?.[a]);
      }
      this.state = {
        ...base,
        ...loaded,
        virtualPos,
        pendingDelta,
        onlyReduce,
        manualPaused,
        processedTids: loaded.processedTids ?? {},
        openTimestamps: Array.isArray(loaded.openTimestamps) ? loaded.openTimestamps : [],
        lastCoinWave: loaded.lastCoinWave && typeof loaded.lastCoinWave === 'object' ? loaded.lastCoinWave : {},
      };
    } else {
      this.state = base;
    }

    const nowMs = Date.now();
    const prevPollMs = Number(this.state.lastRestPoll || 0);
    if (
      prevPollMs > 0 &&
      nowMs - prevPollMs > 0 &&
      nowMs - prevPollMs <= ENGINE_CONSTANTS.MAX_RESTART_BACKFILL_MS
    ) {
      this.state.lastRestPoll = prevPollMs;
      this.minSessionIngestMs = prevPollMs - 120000;
    } else {
      this.state.lastRestPoll = nowMs;
      this.minSessionIngestMs = nowMs;
    }
  }

  private saveState(): void {
    if (this.getKeyMode() === 'unconfigured') return;
    const stateFile = this.getStateFilePath();
    try {
      const tmp = `${stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8');
      fs.renameSync(tmp, stateFile);
    } catch {
      // ignore disk write issues in read-only containers
    }
  }

  public getKeyMode(): KeyMode {
    if (!this.masterAddress) return 'unconfigured';
    if (!this.agentPrivateKey) return 'readonly';
    return 'full';
  }

  public async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    const envMaster = (process.env.MASTER_ADDRESS ?? '').trim();
    const envAgent = (process.env.AGENT_PRIVATE_KEY ?? '').trim();

    if (envMaster && isAddress(envMaster) && !envMaster.includes('你的')) {
      this.masterAddress = envMaster;
    }
    if (envAgent && !envAgent.includes('你的') && envAgent.length >= 64) {
      this.agentPrivateKey = envAgent.startsWith('0x') ? envAgent : `0x${envAgent}`;
    }

    this.loadState();
    await this.initClients();

    if (this.getKeyMode() === 'unconfigured') {
      this.logMsg('系统已就绪（未配置主钱包地址与 API 私钥 — 仅实时同步公开大神数据，不展示任何虚假个人账户数据）');
    } else {
      this.logMsg(
        `引擎启动 | 模式: ${this.dryRun ? '模拟演习 DRY_RUN' : '实盘 LIVE'} | 密钥状态: ${
          this.getKeyMode() === 'full' ? '完整签名就绪' : '只读主地址监控'
        } | XYZ: ${this.followXyz}`
      );
    }

    await this.refreshAll(true);
    this.reconcileOnStartup();
    this.setupSchedulers();

    if (this.getKeyMode() !== 'unconfigured') {
      await this.connectWebSocket();
    }
  }

  private async refreshCoinMaxLeverage(): Promise<void> {
    try {
      const mainMeta = await this.infoClient.meta();
      for (const item of mainMeta?.universe ?? []) {
        if (item.name && typeof item.maxLeverage === 'number' && item.maxLeverage > 0) {
          this.coinMaxLeverage.set(item.name, item.maxLeverage);
        }
      }
      if (this.followXyz) {
        const xyzMeta = await this.infoClient.meta({ dex: 'xyz' }).catch(() => null);
        for (const item of xyzMeta?.universe ?? []) {
          if (item.name && typeof item.maxLeverage === 'number' && item.maxLeverage > 0) {
            this.coinMaxLeverage.set(item.name, item.maxLeverage);
          }
        }
      }
    } catch {
      // keep existing leverage cache on transient meta error
    }
  }

  private async ensureSymbolLoaded(coin: string): Promise<boolean> {
    if (
      this.symbolConverter &&
      this.symbolConverter.getAssetId(coin) !== undefined &&
      this.symbolConverter.getSzDecimals(coin) !== undefined
    ) {
      return true;
    }
    const now = Date.now();
    if (now - this.lastSymbolReloadMs < 60_000) {
      return false;
    }
    this.lastSymbolReloadMs = now;
    try {
      if (this.symbolConverter) {
        await this.symbolConverter.reload();
      } else {
        this.symbolConverter = await SymbolConverter.create({
          transport: this.httpTransport,
          dexs: this.followXyz ? ['xyz'] : false,
        });
      }
      await this.refreshCoinMaxLeverage();
      return (
        this.symbolConverter.getAssetId(coin) !== undefined &&
        this.symbolConverter.getSzDecimals(coin) !== undefined
      );
    } catch {
      return false;
    }
  }

  private async initClients(): Promise<void> {
    try {
      this.symbolConverter = await SymbolConverter.create({
        transport: this.httpTransport,
        dexs: this.followXyz ? ['xyz'] : false,
      });
      this.lastSymbolReloadMs = Date.now();
      await this.refreshCoinMaxLeverage();
    } catch (e) {
      this.logMsg(`初始化币种精度表异常: ${e instanceof Error ? e.message : String(e)}`);
    }

    if (this.agentPrivateKey && this.masterAddress) {
      try {
        const wallet = privateKeyToAccount(this.agentPrivateKey as `0x${string}`);
        this.exchangeClient = new ExchangeClient({
          transport: this.httpTransport,
          wallet,
        });
      } catch (e) {
        this.exchangeClient = null;
        this.agentPrivateKey = '';
        this.logMsg(`API Wallet 私钥格式无效，已降级为只读模式: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      this.exchangeClient = null;
    }
  }

  private resetTransientBuffers(): void {
    this.fillBuffer.clear();
    this.bufferFirstArrival.clear();
    this.bufferLastArrival.clear();
    this.seenTids.clear();
    this.lastOrphanCloseRetryMs.clear();
  }

  public async configureWallet(params: {
    masterAddress?: string;
    agentPrivateKey?: string;
    clear?: boolean;
  }): Promise<{ keyMode: KeyMode; message: string }> {
    this.stateEpoch += 1;
    this.resetTransientBuffers();
    this.leverageSetCoins.clear();
    this.accountAbstractionMode = 'unknown';

    if (params.clear) {
      this.masterAddress = '';
      this.agentPrivateKey = '';
      this.exchangeClient = null;
      this.state = createEmptyState();
      this.accountAbstractionMode = '未配置';
      this.autoModeDesc = '未配置主钱包地址（只读监控公开大神，不展示虚假账户数据）';
      this.accountSnapshot = {
        configured: false,
        equity: null,
        notional: null,
        upnl: null,
        spotStables: null,
        perpAv: null,
        leverage: null,
        positions: [],
        updatedAt: null,
        updatedTs: 0,
      };
      this.liveRatios = Object.fromEntries(Object.keys(LEADERS).map((addr) => [addr, 0]));
      await this.disconnectWebSocket();
      this.logMsg('已清除当前会话的主钱包地址与私钥配置，切换回未配置空状态');
      return { keyMode: 'unconfigured', message: '已断开钱包连接' };
    }

    const nextMaster = (params.masterAddress ?? '').trim();
    if (!nextMaster || !isAddress(nextMaster)) {
      throw new Error('请输入有效的 42 位 0x 开头 EVM 主钱包地址');
    }

    const nextKeyRaw = (params.agentPrivateKey ?? '').trim();
    let normalizedKey = '';
    if (nextKeyRaw) {
      normalizedKey = nextKeyRaw.startsWith('0x') ? nextKeyRaw : `0x${nextKeyRaw}`;
      // validate format via privateKeyToAccount
      privateKeyToAccount(normalizedKey as `0x${string}`);
    }

    this.masterAddress = nextMaster;
    if (normalizedKey) {
      this.agentPrivateKey = normalizedKey;
    } else if (params.agentPrivateKey !== undefined && nextKeyRaw === '') {
      this.agentPrivateKey = '';
    }

    this.loadState();
    await this.initClients();
    await this.refreshAll(true);
    this.reconcileOnStartup();
    await this.connectWebSocket();

    const mode = this.getKeyMode();
    this.logMsg(
      `已绑定主地址 ${maskAddress(this.masterAddress)}（${
        mode === 'full' ? '完整跟单模式，私钥仅驻留服务端内存' : '只读实时监测模式'
      }）`
    );
    return {
      keyMode: mode,
      message: mode === 'full' ? '已连接主地址与 API 私钥（仅驻留内存）' : '已连接主地址（只读实时行情模式）',
    };
  }

  public async updateSettings(params: {
    dryRun?: boolean;
    followXyz?: boolean;
    notifyWebhookUrl?: string;
    tgBotToken?: string;
    tgChatId?: string;
  }): Promise<void> {
    if (typeof params.dryRun === 'boolean') {
      if (!params.dryRun && this.getKeyMode() !== 'full') {
        throw new Error('切换到实盘模式 (LIVE) 前必须先配置有效的 MASTER_ADDRESS 和 AGENT_PRIVATE_KEY');
      }
      if (this.dryRun !== params.dryRun) {
        this.stateEpoch += 1;
        this.resetTransientBuffers();
        this.dryRun = params.dryRun;
        this.loadState();
        this.logMsg(`运行模式已切换为: ${this.dryRun ? '模拟演习 DRY_RUN' : '实盘交易 LIVE'}`);
        if (this.masterAddress) {
          await this.refreshAll(true);
          this.reconcileOnStartup();
        }
      }
    }

    if (typeof params.followXyz === 'boolean' && this.followXyz !== params.followXyz) {
      this.followXyz = params.followXyz;
      await this.initClients();
      await this.refreshAll(false);
      this.logMsg(`XYZ 美股合约监听开关已设为: ${this.followXyz ? '开启' : '关闭'}`);
    }

    if (typeof params.notifyWebhookUrl === 'string') {
      const url = params.notifyWebhookUrl.trim();
      if (url && !isSafeWebhookUrl(url)) {
        throw new Error('通知 Webhook URL 必须为合法的公网 http/https 地址');
      }
      this.notifyWebhookUrl = url;
    }
    if (typeof params.tgBotToken === 'string') {
      this.tgBotToken = params.tgBotToken.trim();
    }
    if (typeof params.tgChatId === 'string') {
      this.tgChatId = params.tgChatId.trim();
    }
  }

  private async disconnectWebSocket(): Promise<void> {
    this.wsConnected = false;
    try {
      if (this.wsTransport) {
        await this.wsTransport.close();
      }
    } catch {
      // ignore
    }
    this.wsTransport = null;
    this.subClient = null;
  }

  private async connectWebSocket(): Promise<void> {
    await this.disconnectWebSocket();
    try {
      if (typeof globalThis.WebSocket === 'undefined') {
        globalThis.WebSocket = WebSocket as unknown as typeof globalThis.WebSocket;
      }
      const transport = new WebSocketTransport({
        resubscribe: true,
      });
      this.wsTransport = transport;
      transport.socket.addEventListener('open', () => {
        if (this.wsTransport === transport) {
          this.wsConnected = true;
        }
      });
      transport.socket.addEventListener('close', () => {
        if (this.wsTransport === transport) {
          this.wsConnected = false;
        }
      });
      transport.socket.addEventListener('error', () => {
        if (this.wsTransport === transport && transport.socket.readyState !== 1) {
          this.wsConnected = false;
        }
      });

      this.subClient = new SubscriptionClient({ transport });
      await transport.ready();
      this.wsConnected = true;

      for (const addr of Object.keys(LEADERS)) {
        await this.subClient.userFills({ user: addr }, (event) => {
          if (event.isSnapshot) return;
          for (const f of event.fills) {
            this.ingestFill(addr, f as unknown as FillEvent);
          }
        });
      }
      this.logMsg('WebSocket 实时成交订阅已建立（高胜率阿尔法铁三角 B_7f1e / E_7 / C_15）');
    } catch (e) {
      this.wsConnected = false;
      this.logMsg(`WebSocket 连接异常（已启用 12s REST 轮询兜底）: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private setupSchedulers(): void {
    this.batchTimer = setInterval(() => {
      void this.flushBatchBuffer();
    }, ENGINE_CONSTANTS.BATCH_WINDOW_SEC * 1000);

    this.snapshotTimer = setInterval(() => {
      void this.refreshMySnapshot(false);
    }, 15000);

    this.restPollTimer = setInterval(() => {
      void this.pollLeadersRestFallback();
    }, ENGINE_CONSTANTS.REST_POLL_SEC * 1000);

    this.ratioTimer = setInterval(() => {
      void this.refreshAll(false);
    }, 60000);

    this.cleanupTimer = setInterval(() => {
      this.cleanupSeenAndOldTids();
      void this.checkDailyHeartbeat();
    }, 60000);
  }

  public stop(): void {
    if (this.batchTimer) clearInterval(this.batchTimer);
    if (this.snapshotTimer) clearInterval(this.snapshotTimer);
    if (this.restPollTimer) clearInterval(this.restPollTimer);
    if (this.ratioTimer) clearInterval(this.ratioTimer);
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.saveState();
    void this.disconnectWebSocket();
  }

  private async detectAbstractionMode(): Promise<void> {
    if (!this.masterAddress) {
      this.accountAbstractionMode = '未配置';
      return;
    }
    try {
      const res = await this.infoClient.userAbstraction({ user: this.masterAddress });
      if (typeof res === 'string' && res) {
        this.accountAbstractionMode = res;
        return;
      }
    } catch {
      // fallback inference below
    }

    try {
      const [spot, st] = await Promise.all([
        this.infoClient.spotClearinghouseState({ user: this.masterAddress }),
        this.infoClient.clearinghouseState({ user: this.masterAddress }),
      ]);
      const spotU = (spot?.balances ?? [])
        .filter((b) => b.coin === 'USDC' || b.coin === 'USDH' || b.coin === 'USDT0')
        .reduce((acc, b) => acc + Number(b.total || 0), 0);
      const perpAv = Number(st?.marginSummary?.accountValue ?? 0);
      if (perpAv > 0 && spotU / perpAv < 0.1) {
        this.accountAbstractionMode = 'default';
        return;
      }
    } catch {
      // ignore
    }
    this.accountAbstractionMode = 'unifiedAccount';
  }

  public async refreshMySnapshot(debugLog = false): Promise<{ equity: number; notional: number }> {
    if (!this.masterAddress) {
      return { equity: 0, notional: 0 };
    }
    if (this.accountAbstractionMode === '未配置' || this.accountAbstractionMode === 'unknown') {
      await this.detectAbstractionMode();
    }

    let spotStables = this.accountSnapshot.spotStables ?? 0;
    let spotOk = false;
    try {
      const spot = await this.infoClient.spotClearinghouseState({ user: this.masterAddress });
      if (spot && Array.isArray(spot.balances)) {
        spotOk = true;
        spotStables = spot.balances
          .filter((b) => b.coin === 'USDC' || b.coin === 'USDH' || b.coin === 'USDT0')
          .reduce((acc, b) => acc + Number(b.total || 0), 0);
      }
    } catch (e) {
      this.logMsg(`查询现货稳定币异常: ${e instanceof Error ? e.message : String(e)}`);
    }

    let upnl = 0;
    let totalNtl = 0;
    let mainMsAv = 0;
    let xyzMsAv = 0;
    let hasXyzInMain = false;
    let perpOk = false;
    const posList: PositionSnapshot[] = [];
    const seenCoins = new Set<string>();

    for (const dex of this.getPerpDexs()) {
      try {
        const st = await this.infoClient.clearinghouseState(
          dex ? { user: this.masterAddress, dex } : { user: this.masterAddress }
        );
        if (!st) continue;
        perpOk = true;
        const msAv = Number(st.marginSummary?.accountValue ?? 0);
        const apList = st.assetPositions ?? [];
        if (dex === '') {
          mainMsAv = msAv;
          hasXyzInMain = apList.some((ap) => String(ap.position?.coin ?? '').includes(':'));
        } else {
          xyzMsAv = msAv;
        }

        for (const ap of apList) {
          const p = ap.position;
          const c = p?.coin ?? '';
          if (!c || seenCoins.has(c)) continue;
          const szi = Number(p.szi ?? 0);
          if (Math.abs(szi) < 1e-10) continue;
          seenCoins.add(c);
          const ntl = Math.abs(Number(p.positionValue ?? 0));
          const u = Number(p.unrealizedPnl ?? 0);
          const epx = Number(p.entryPx ?? 0);
          const levVal = p.leverage?.value ?? '-';
          upnl += u;
          totalNtl += ntl;
          posList.push({
            dex: c.includes(':') ? 'XYZ市场' : '主合约',
            coin: c,
            side: szi > 0 ? '多' : '空',
            szi,
            entryPx: Number(epx.toFixed(4)),
            notional: Number(ntl.toFixed(2)),
            upnl: Number(u.toFixed(2)),
            lev: levVal,
          });
        }
      } catch {
        // ignore single dex query error
      }
    }

    let perpAvDisplay = this.accountSnapshot.perpAv ?? 0;
    let finalPositions = posList;
    if (!perpOk) {
      totalNtl = this.accountSnapshot.notional ?? 0;
      upnl = this.accountSnapshot.upnl ?? 0;
      finalPositions = [...(this.accountSnapshot.positions ?? [])];
      if (!spotOk && this.accountSnapshot.configured) {
        return {
          equity: this.accountSnapshot.equity ?? 0,
          notional: totalNtl,
        };
      }
    } else {
      if (
        this.accountAbstractionMode === 'unifiedAccount' ||
        this.accountAbstractionMode === 'portfolioMargin'
      ) {
        perpAvDisplay = Math.max(mainMsAv, xyzMsAv);
      } else {
        perpAvDisplay = hasXyzInMain ? mainMsAv : mainMsAv + xyzMsAv;
      }
    }

    const eqRt =
      this.accountAbstractionMode === 'unifiedAccount' ||
      this.accountAbstractionMode === 'portfolioMargin'
        ? Math.max(perpAvDisplay, spotStables)
        : perpAvDisplay + spotStables;

    let portEq = 0;
    if (debugLog || eqRt <= 0) {
      try {
        const port = await this.infoClient.portfolio({ user: this.masterAddress });
        const dayEntry = port.find(([k]) => k === 'day')?.[1];
        const avHist = dayEntry?.accountValueHistory ?? [];
        if (avHist.length > 0) {
          portEq = Number(avHist[avHist.length - 1][1] ?? 0);
        }
      } catch {
        // ignore
      }
    }

    const eq = eqRt > 0 ? eqRt : portEq;
    if (debugLog) {
      this.logMsg(
        `[净值校对] 模式=${this.accountAbstractionMode} | 实时eq=$${eqRt.toFixed(2)} (spot=$${spotStables.toFixed(
          2
        )}, perp_av=$${perpAvDisplay.toFixed(2)}, 浮盈=$${upnl.toFixed(2)}) | portfolio=$${portEq.toFixed(2)}`
      );
    }

    const effLev = eq > 0 ? totalNtl / eq : 0;
    this.accountSnapshot = {
      configured: true,
      equity: Number(eq.toFixed(2)),
      notional: Number(totalNtl.toFixed(2)),
      upnl: Number(upnl.toFixed(2)),
      spotStables: Number(spotStables.toFixed(2)),
      perpAv: Number(perpAvDisplay.toFixed(2)),
      leverage: Number(effLev.toFixed(2)),
      positions: finalPositions,
      updatedAt: this.formatHmsTz8(),
      updatedTs: Date.now(),
    };

    return { equity: eq, notional: totalNtl };
  }

  private applyAutoWeights(myEq: number): void {
    const res = determineAutoWeights(myEq, {
      virtualPos: this.state.virtualPos,
      pendingDelta: this.state.pendingDelta,
      tier: this.state.tier,
      prevTier: this.state.tier,
      prevWasDual: this.state.wasDual,
      prevOnlyReduce: this.state.onlyReduce,
    });
    this.liveWeights = res.liveWeights;
    this.state.onlyReduce = res.onlyReduce;
    this.state.tier = res.tier;
    this.state.wasDual = res.wasDual;
    this.autoModeDesc = res.autoModeDesc;
    for (const a of Object.keys(LEADERS)) {
      if ((res.liveWeights[a] ?? 0) <= 0 && !res.onlyReduce[a]) {
        this.state.pendingDelta[a] = {};
      }
    }
    if (res.changed) {
      this.saveState();
    }
  }

  public async refreshLeadersPublicData(myEq: number): Promise<void> {
    if (this.masterAddress) {
      this.applyAutoWeights(myEq);
    } else {
      this.liveWeights = Object.fromEntries(
        Object.entries(LEADERS).map(([addr, cfg]) => [addr, cfg.triWeight])
      );
      this.autoModeDesc = '未配置主钱包地址（只读监控公开大神，不展示虚假账户数据）';
    }

    const nowMs = Date.now();
    const dayAgoMs = nowMs - 86400 * 1000;

    await Promise.all(
      Object.values(LEADERS).map(async (cfg) => {
        const addr = cfg.address;
        try {
          const [port, events, mainState, xyzState, recentFills] = await Promise.all([
            this.infoClient.portfolio({ user: addr }),
            this.infoClient.userNonFundingLedgerUpdates({ user: addr, startTime: dayAgoMs }),
            this.infoClient.clearinghouseState({ user: addr }),
            this.followXyz
              ? this.infoClient.clearinghouseState({ user: addr, dex: 'xyz' }).catch(() => null)
              : Promise.resolve(null),
            this.infoClient.userFillsByTime({ user: addr, startTime: dayAgoMs }).catch(() => []),
          ]);

          const dayEntry = port.find(([k]) => k === 'day')?.[1];
          const avHist = dayEntry?.accountValueHistory ?? [];
          const liveEq = avHist.length > 0 ? Number(avHist[avHist.length - 1][1] ?? 0) : null;
          this.leaderLiveEquities[addr] = liveEq;

          const inflow = compute24hNetInflow((events ?? []) as LedgerUpdateEvent[], addr);
          this.leaderInflow24h[addr] = Number(inflow.toFixed(2));

          // Parse real on-chain positions of the leader
          const lPos: PositionSnapshot[] = [];
          const seen = new Set<string>();
          for (const st of [mainState, xyzState]) {
            if (!st) continue;
            for (const ap of st.assetPositions ?? []) {
              const p = ap.position;
              const c = p?.coin ?? '';
              if (!c || seen.has(c)) continue;
              const szi = Number(p.szi ?? 0);
              if (Math.abs(szi) < 1e-10) continue;
              seen.add(c);
              lPos.push({
                dex: c.includes(':') ? 'XYZ市场' : '主合约',
                coin: c,
                side: szi > 0 ? '多' : '空',
                szi,
                entryPx: Number(Number(p.entryPx ?? 0).toFixed(4)),
                notional: Number(Math.abs(Number(p.positionValue ?? 0)).toFixed(2)),
                upnl: Number(Number(p.unrealizedPnl ?? 0).toFixed(2)),
                lev: p.leverage?.value ?? '-',
              });
            }
          }
          this.leaderOnchainPositions[addr] = lPos;

          // Latest 10 real on-chain fills from Hyperliquid
          const fillsArr = Array.isArray(recentFills) ? recentFills : [];
          this.leaderRecentFills[addr] = fillsArr
            .slice(-12)
            .reverse()
            .map((f) => {
              const sz = Number(f.sz ?? 0);
              const px = Number(f.px ?? 0);
              return {
                tid: String(f.tid ?? ''),
                time: Number(f.time ?? 0),
                coin: String(f.coin ?? ''),
                side: f.side === 'B' ? '买入' : '卖出',
                dir: String(f.dir ?? ''),
                sz,
                px,
                notional: Number((sz * px).toFixed(2)),
                closedPnl: Number(Number(f.closedPnl ?? 0).toFixed(2)),
              };
            });

          this.leaderLastFetchedAt[addr] = this.formatHmsTz8();
          this.leaderFetchErrors[addr] = null;

          if (liveEq !== null) {
            if (liveEq < ENGINE_CONSTANTS.LEADER_MIN_EQUITY) {
              this.leaderAutoPaused[addr] = true;
              this.leaderPauseReason[addr] = `净值跌破 $${ENGINE_CONSTANTS.LEADER_MIN_EQUITY.toLocaleString('en-US')}`;
            } else {
              const bigInflow =
                ENGINE_CONSTANTS.PAUSE_ON_BIG_DEPOSIT && inflow > liveEq * 0.25;
              this.leaderAutoPaused[addr] = bigInflow;
              this.leaderPauseReason[addr] = bigInflow
                ? `24h净充入 $${Math.round(inflow).toLocaleString('en-US')}`
                : '';
            }

            if (this.masterAddress && myEq > 0) {
              const w = this.liveWeights[addr] ?? 0;
              this.liveRatios[addr] = computeSafeLeaderRatio(myEq, w, liveEq, cfg.initEquity);
            } else {
              this.liveRatios[addr] = 0;
            }
          }
        } catch (e) {
          this.leaderFetchErrors[addr] = e instanceof Error ? e.message : String(e);
        }
      })
    );
  }

  public async refreshAll(debugLog = false): Promise<void> {
    let myEq = 0;
    if (this.masterAddress) {
      const snap = await this.refreshMySnapshot(debugLog);
      myEq = snap.equity;
    }
    await this.refreshLeadersPublicData(myEq);
  }

  private isOpenBlocked(addr: string): boolean {
    return (
      this.state.globalManualPause ||
      Boolean(this.state.manualPaused[addr]) ||
      Boolean(this.leaderAutoPaused[addr]) ||
      Boolean(this.state.onlyReduce[addr]) ||
      (this.liveWeights[addr] ?? 0) <= 0
    );
  }

  private ingestFill(leader: string, fill: FillEvent): void {
    const tid = String(fill.tid ?? '');
    if (!tid) return;
    if (Number(fill.time ?? 0) < this.minSessionIngestMs) return;
    const coin = fill.coin ?? '';
    if (!isTradablePerpCoin(coin, this.followXyz)) return;

    const dedupKey = makeFillDedupKey(leader, tid);
    if (dedupKey in this.state.processedTids) return;
    if (this.seenTids.has(dedupKey)) return;

    const nowS = Date.now() / 1000;
    this.seenTids.set(dedupKey, nowS);

    const key = `${leader}::${coin}`;
    const list = this.fillBuffer.get(key) ?? [];
    list.push(fill);
    this.fillBuffer.set(key, list);
    if (!this.bufferFirstArrival.has(key)) {
      this.bufferFirstArrival.set(key, nowS);
    }
    this.bufferLastArrival.set(key, nowS);
  }

  private markFillsProcessed(leader: string, fills: FillEvent[]): void {
    const nowMs = Date.now();
    for (const f of fills) {
      const tid = String(f.tid ?? '');
      if (tid) this.state.processedTids[makeFillDedupKey(leader, tid)] = nowMs;
    }
  }

  private async getLivePosSafe(userAddr: string, coin: string): Promise<number | null> {
    const dex = coin.includes(':') ? coin.split(':')[0] : '';
    try {
      const st = await this.infoClient.clearinghouseState(
        dex ? { user: userAddr, dex } : { user: userAddr }
      );
      if (!st) return null;
      for (const ap of st.assetPositions ?? []) {
        if (ap.position?.coin === coin) {
          return Number(ap.position.szi ?? 0);
        }
      }
      return 0;
    } catch {
      return null;
    }
  }

  private async floorSizeCheckedAsync(
    coin: string,
    rawSz: number
  ): Promise<{ sz: number; szDec: number; supported: boolean }> {
    let dec = this.symbolConverter?.getSzDecimals(coin);
    if (dec === undefined) {
      await this.ensureSymbolLoaded(coin);
      dec = this.symbolConverter?.getSzDecimals(coin);
    }
    if (dec === undefined) {
      this.logMsg(`无法获取 ${coin} 精度(可能暂不支持该品种)`);
      return { sz: 0, szDec: 2, supported: false };
    }
    return { sz: floorSize(rawSz, dec), szDec: dec, supported: true };
  }

  private async executeTrade(
    coin: string,
    isBuy: boolean,
    sz: number,
    refPx: number,
    allowReduceClose: boolean,
    vwapRef = 0
  ): Promise<number> {
    if (sz <= 0) return 0;

    if (this.dryRun) {
      this.logMsg(
        `[模拟下单] ${isBuy ? '买入/做多' : '卖出/做空'} ${sz} ${coin} (约$${(sz * refPx).toFixed(
          1
        )}, reduce_only=${allowReduceClose})`
      );
      return sz;
    }

    if (!this.exchangeClient) {
      this.logMsg(`[实盘跳过] 未配置 API Wallet 私钥，无法执行 ${coin} 实盘下单`);
      return 0;
    }

    if (this.symbolConverter?.getAssetId(coin) === undefined) {
      await this.ensureSymbolLoaded(coin);
    }
    const assetId = this.symbolConverter?.getAssetId(coin);
    const szDec = this.symbolConverter?.getSzDecimals(coin) ?? 2;
    if (assetId === undefined) {
      this.logMsg(`[不支持品种] 未找到 ${coin} 的资产编号`);
      return 0;
    }

    try {
      if (!this.leverageSetCoins.has(coin)) {
        const targetLev = Math.max(
          1,
          Math.min(
            ENGINE_CONSTANTS.MAX_ORDER_LEVERAGE,
            this.coinMaxLeverage.get(coin) ?? ENGINE_CONSTANTS.MAX_ORDER_LEVERAGE
          )
        );
        try {
          await this.exchangeClient.updateLeverage({
            asset: assetId,
            isCross: true,
            leverage: targetLev,
          });
          this.leverageSetCoins.add(coin);
        } catch {
          try {
            await this.exchangeClient.updateLeverage({
              asset: assetId,
              isCross: false,
              leverage: targetLev,
            });
            this.leverageSetCoins.add(coin);
          } catch {
            // ignore leverage update error
          }
        }
      }

      const dex = coin.includes(':') ? coin.split(':')[0] : '';
      let midPx = refPx;
      try {
        const mids = await this.infoClient.allMids(dex ? { dex } : undefined);
        const candidate = Number(mids[coin] ?? refPx);
        if (candidate > 0) midPx = candidate;
      } catch {
        // use refPx
      }

      if (midPx <= 0) {
        this.logMsg(`[无法定价] ${coin} 无有效参考价，放弃下单`);
        return 0;
      }

      let rawLimitPx: number;
      if (!allowReduceClose && vwapRef > 0) {
        const priceDev = isBuy ? (midPx - vwapRef) / vwapRef : (vwapRef - midPx) / vwapRef;
        if (priceDev > ENGINE_CONSTANTS.MAX_VWAP_DEVIATION) {
          rawLimitPx = vwapRef * (isBuy ? 1 + ENGINE_CONSTANTS.MAX_VWAP_DEVIATION : 1 - ENGINE_CONSTANTS.MAX_VWAP_DEVIATION);
          this.logMsg(
            `[防扫盘锁价] ${coin} 盘口 $${midPx.toFixed(2)} 偏离巨鲸均价 $${vwapRef.toFixed(2)} 达 ${(
              priceDev * 100
            ).toFixed(2)}%，死锁限价 $${roundHlPrice(rawLimitPx, szDec)}`
          );
        } else {
          const slip = ENGINE_CONSTANTS.SLIPPAGE * (coin.includes(':') ? 1.5 : 1.0);
          rawLimitPx = midPx * (isBuy ? 1 + slip : 1 - slip);
        }
      } else {
        const slip = allowReduceClose
          ? Math.max(ENGINE_CONSTANTS.SLIPPAGE * 2.5, 0.03)
          : ENGINE_CONSTANTS.SLIPPAGE * (coin.includes(':') ? 1.5 : 1.0);
        rawLimitPx = midPx * (isBuy ? 1 + slip : 1 - slip);
      }

      const limitPxStr = formatPrice(rawLimitPx, szDec, 'perp');
      const szStr = formatSize(sz, szDec);

      const res = await this.exchangeClient.order({
        orders: [
          {
            a: assetId,
            b: isBuy,
            p: limitPxStr,
            s: szStr,
            r: allowReduceClose,
            t: { limit: { tif: 'Ioc' } },
          },
        ],
        grouping: 'na',
      });

      this.logMsg(`[实盘回执] ${coin} ${isBuy ? '买' : '卖'} ${szStr} @限价$${limitPxStr} -> ${res.status}`);
      const statuses = res.response?.data?.statuses ?? [];
      if (statuses.length === 0) return 0;
      const st0 = statuses[0] as unknown as Record<string, unknown>;
      if ('error' in st0) {
        this.logMsg(`[下单被拒] ${String(st0.error)}`);
        return 0;
      }
      if ('filled' in st0 && st0.filled && typeof st0.filled === 'object') {
        const filled = st0.filled as { totalSz?: string; avgPx?: string };
        const filledSz = Number(filled.totalSz ?? sz);
        this.logMsg(`[实际成交] ${coin} 数量: ${filledSz} @ $${filled.avgPx ?? '-'}`);
        return filledSz;
      }
    } catch (e) {
      this.logMsg(`[执行异常] ${coin}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return 0;
  }

  private async flushBatchBuffer(): Promise<void> {
    if (this.isFlushing || this.fillBuffer.size === 0 || !this.masterAddress) return;
    const nowS = Date.now() / 1000;
    const rawBatches: [string, FillEvent[]][] = [];
    for (const k of Array.from(this.fillBuffer.keys())) {
      const firstT = this.bufferFirstArrival.get(k) ?? nowS;
      const lastT = this.bufferLastArrival.get(k) ?? nowS;
      if (
        nowS - lastT >= ENGINE_CONSTANTS.DEBOUNCE_IDLE_SEC ||
        nowS - firstT >= ENGINE_CONSTANTS.MAX_BATCH_WINDOW_SEC
      ) {
        const list = this.fillBuffer.get(k);
        if (list) rawBatches.push([k, list]);
        this.fillBuffer.delete(k);
        this.bufferFirstArrival.delete(k);
        this.bufferLastArrival.delete(k);
      }
    }
    if (rawBatches.length === 0) return;

    const batches = prioritizeBatchesForFlush(rawBatches);
    const flushEpoch = this.stateEpoch;
    this.isFlushing = true;

    let stateDirty = false;
    let didTrade = false;
    let batchAddedNtl = 0;

    try {
      for (const [key, fills] of batches) {
        if (this.stateEpoch !== flushEpoch) break;
        const [leader, coin] = key.split('::');
        const cfg = LEADERS[leader];
        if (!cfg) continue;

        try {
          const ratio = this.liveRatios[leader] ?? 0;
          const curV = this.state.virtualPos[leader]?.[coin] ?? 0;
          const pend = this.state.pendingDelta[leader]?.[coin] ?? 0;

          if (ratio <= 0 && Math.abs(curV) < 1e-8 && Math.abs(pend) < 1e-8) {
            this.markFillsProcessed(leader, fills);
            stateDirty = true;
            continue;
          }

          const blocked = this.isOpenBlocked(leader);
          const agg = aggregateBatchFills({ fills, ratio, curV, pend, blocked });

          if (agg.pendWasCleaned) {
            delete this.state.pendingDelta[leader][coin];
            stateDirty = true;
          }

          if (agg.lastPx <= 0) {
            this.logMsg(`[${cfg.name}] ${coin} 批次无有效价格，跳过本批`);
            this.markFillsProcessed(leader, fills);
            stateDirty = true;
            continue;
          }

          if (agg.skippedPureOpenWhenBlocked) {
            this.logMsg(`[${cfg.name}] 保护暂停/收尾中，跳过纯新开仓 ${coin}`);
            this.markFillsProcessed(leader, fills);
            stateDirty = true;
            continue;
          }

          if (Math.abs(agg.totalNewDelta) < 1e-9 && !agg.hasClose) {
            this.markFillsProcessed(leader, fills);
            stateDirty = true;
            continue;
          }

          this.logMsg(
            `[${cfg.name}] ${coin} 动态聚合 ${agg.sortedFills.length} 笔成交 | 净变动:${
              agg.totalNewDelta >= 0 ? '+' : ''
            }${agg.totalNewDelta.toFixed(6)} | 巨鲸均价:$${agg.vwapPx.toFixed(2)} | 比例:${ratio.toFixed(6)}`
          );

          if (agg.hasClose && Math.abs(curV) > 1e-8 && Math.abs(agg.batchOpenDelta) < 1e-9) {
            const leaderRem = await this.getLivePosSafe(leader, coin);
            if (this.stateEpoch !== flushEpoch) break;
            if (leaderRem !== null && Math.abs(leaderRem) === 0) {
              const { sz: flooredCurV, szDec, supported } = await this.floorSizeCheckedAsync(
                coin,
                Math.abs(curV)
              );
              if (this.stateEpoch !== flushEpoch) break;
              if (!supported) {
                this.markFillsProcessed(leader, fills);
                stateDirty = true;
                continue;
              }
              const onchainSz = await this.getLivePosSafe(this.masterAddress, coin);
              if (this.stateEpoch !== flushEpoch) break;
              const totalV = Object.keys(LEADERS).reduce(
                (acc, a) => acc + (this.state.virtualPos[a]?.[coin] ?? 0),
                0
              );

              const plan = planFullCloseOnLeaderFlat({
                dryRun: this.dryRun,
                curV,
                flooredCurV,
                onchainSz,
                totalV,
                lastPx: agg.lastPx,
                minOrderUsd: ENGINE_CONSTANTS.MIN_ORDER_USD,
                szDecimals: szDec,
              });

              if (plan.action === 'skip_already_flat_onchain') {
                this.logMsg(`[${cfg.name}] 链上已无 ${coin} 持仓，直接清理名下账本残留`);
                delete this.state.virtualPos[leader][coin];
                delete this.state.pendingDelta[leader][coin];
                this.markFillsProcessed(leader, fills);
                this.saveState();
                stateDirty = false;
                continue;
              }

              if (plan.action === 'execute') {
                const isBuy = curV < 0;
                this.logMsg(`大神已清仓 ${coin}，全平名下残留 ${plan.closeSz}`);
                const filled = await this.executeTrade(
                  coin,
                  isBuy,
                  plan.closeSz,
                  agg.lastPx,
                  plan.canReduce,
                  agg.vwapPx
                );
                if (this.stateEpoch !== flushEpoch) break;

                const postOnchainSz = filled === 0 && !this.dryRun
                  ? await this.getLivePosSafe(this.masterAddress, coin)
                  : onchainSz;
                if (this.stateEpoch !== flushEpoch) break;
                const onchainAlreadyZero =
                  !this.dryRun && postOnchainSz !== null && Math.abs(postOnchainSz) < 1e-8;

                if (filled > 0 || onchainAlreadyZero) {
                  delete this.state.virtualPos[leader][coin];
                  delete this.state.pendingDelta[leader][coin];
                  this.markFillsProcessed(leader, fills);
                  this.saveState();
                  stateDirty = false;
                  didTrade = true;
                } else {
                  this.state.pendingDelta[leader][coin] = Number((-curV).toFixed(8));
                  this.markFillsProcessed(leader, fills);
                  stateDirty = true;
                }
              } else {
                this.state.pendingDelta[leader][coin] = Number((-curV).toFixed(8));
                this.markFillsProcessed(leader, fills);
                stateDirty = true;
              }
              continue;
            }
          }

          const baseV = curV + agg.cleanedPend;
          const newPend = agg.cleanedPend + agg.totalNewDelta;
          const newVTotal = baseV + agg.totalNewDelta;
          const isIncreasingRisk =
            Math.abs(agg.batchOpenDelta) > 1e-9 || Math.abs(newVTotal) > Math.abs(baseV) + 1e-9;

          const { sz: execSz, supported } = await this.floorSizeCheckedAsync(coin, Math.abs(newPend));
          if (this.stateEpoch !== flushEpoch) break;
          if (!supported) {
            this.markFillsProcessed(leader, fills);
            stateDirty = true;
            continue;
          }

          const notional = execSz * agg.lastPx;
          if (execSz <= 0 || notional < ENGINE_CONSTANTS.MIN_ORDER_USD) {
            if (Math.abs(newPend) < 1e-8) {
              delete this.state.pendingDelta[leader][coin];
            } else {
              this.state.pendingDelta[leader][coin] = Number(newPend.toFixed(8));
            }
            this.markFillsProcessed(leader, fills);
            stateDirty = true;
            if (Math.abs(newPend) >= 1e-8) {
              this.logMsg(
                `[蓄水池攒单] ${coin} 累计待执行 ${newPend.toFixed(6)} (约 $${(
                  Math.abs(newPend) * agg.lastPx
                ).toFixed(2)} < $10.5)，继续等待合并`
              );
            }
            continue;
          }

          if (isIncreasingRisk) {
            const snapAgeSec = (Date.now() - this.accountSnapshot.updatedTs) / 1000;
            if (didTrade || snapAgeSec > 3) {
              await this.refreshMySnapshot(false);
              if (this.stateEpoch !== flushEpoch) break;
              batchAddedNtl = 0;
            }
            const myEq = this.accountSnapshot.equity ?? 0;
            const myNtl = this.accountSnapshot.notional ?? 0;

            if (myEq > 0 && notional > myEq * ENGINE_CONSTANTS.MAX_SINGLE_ORDER_MULT) {
              this.logMsg(`[单笔金额锁] ${coin} 金额 $${notional.toFixed(0)} 超出净值 4x，已拦截`);
              this.markFillsProcessed(leader, fills);
              stateDirty = true;
              continue;
            }
            if (myEq > 0 && (myNtl + batchAddedNtl + notional) / myEq > ENGINE_CONSTANTS.MAX_ACCOUNT_LEVERAGE) {
              this.logMsg(`[总杠杆封顶] 账户总敞口将超 ${ENGINE_CONSTANTS.MAX_ACCOUNT_LEVERAGE}x，拦截新增 ${coin}`);
              this.markFillsProcessed(leader, fills);
              stateDirty = true;
              continue;
            }

            const nowSOpen = Date.now() / 1000;
            const waveRes = checkAndRecordOpenWave({
              coin,
              nowSec: nowSOpen,
              openTimestamps: this.state.openTimestamps,
              lastCoinWave: this.state.lastCoinWave,
              maxOpensPerHour: ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR,
            });
            this.state.openTimestamps = waveRes.openTimestamps;
            this.state.lastCoinWave = waveRes.lastCoinWave;
            if (!waveRes.allowed) {
              this.state.globalManualPause = true;
              this.state.globalPauseReason = `1h独立建仓波次达${ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR}次熔断`;
              this.markFillsProcessed(leader, fills);
              this.saveState();
              stateDirty = false;
              this.logMsg(`[波次死循环熔断] 1小时内独立建仓波次已达 ${ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR} 次上限，已全局暂停新开仓`);
              continue;
            }
          }

          const isBuy = newPend > 0;
          const signedTry = isBuy ? execSz : -execSz;
          const totalV = Object.keys(LEADERS).reduce(
            (acc, a) => acc + (this.state.virtualPos[a]?.[coin] ?? 0),
            0
          );
          const afterTryV = totalV + signedTry;
          const canReduce =
            Math.abs(afterTryV) < Math.abs(totalV) - 1e-10 &&
            (totalV * afterTryV >= -1e-12 || Math.abs(afterTryV) < 1e-8);

          const filledSz = await this.executeTrade(
            coin,
            isBuy,
            execSz,
            agg.lastPx,
            canReduce,
            agg.vwapPx
          );
          if (this.stateEpoch !== flushEpoch) break;

          if (filledSz > 0) {
            const signedFilled = isBuy ? filledSz : -filledSz;
            const newV = curV + signedFilled;
            const remPend = newPend - signedFilled;
            if (Math.abs(newV) < 1e-8) {
              delete this.state.virtualPos[leader][coin];
            } else {
              this.state.virtualPos[leader][coin] = Number(newV.toFixed(8));
            }
            if (Math.abs(remPend) < 1e-8) {
              delete this.state.pendingDelta[leader][coin];
            } else {
              this.state.pendingDelta[leader][coin] = Number(remPend.toFixed(8));
            }
            if (isIncreasingRisk) {
              batchAddedNtl += filledSz * agg.lastPx;
            }
            this.markFillsProcessed(leader, fills);
            this.saveState();
            stateDirty = false;
            didTrade = true;
          } else {
            if (!isIncreasingRisk) {
              this.state.pendingDelta[leader][coin] = Number(newPend.toFixed(8));
            }
            this.markFillsProcessed(leader, fills);
            stateDirty = true;
          }
        } catch (e) {
          this.logMsg(`处理 [${coin}] 批次异常: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } finally {
      if (stateDirty && this.stateEpoch === flushEpoch) this.saveState();
      if (didTrade && this.stateEpoch === flushEpoch) await this.refreshMySnapshot(false);
      this.isFlushing = false;
    }
  }

  private async retryOrphanPendingCloses(): Promise<void> {
    if (this.isFlushing || !this.masterAddress) return;
    if (this.getKeyMode() !== 'full' && !this.dryRun) return;

    const nowMs = Date.now();
    const retryEpoch = this.stateEpoch;
    let didRetryTrade = false;
    let dirty = false;

    for (const leader of Object.keys(LEADERS)) {
      if (this.stateEpoch !== retryEpoch) return;
      const pendMap = this.state.pendingDelta[leader] ?? {};
      for (const [coin, pend] of Object.entries(pendMap)) {
        if (this.stateEpoch !== retryEpoch) return;
        const curV = this.state.virtualPos[leader]?.[coin] ?? 0;
        if (Math.abs(curV) < 1e-8 || curV * pend >= 0) continue;
        // Only auto-retry if pendingDelta is trying to close substantially all of curV or reduce-only mode is active
        if (Math.abs(curV + pend) > 1e-6 && !this.state.onlyReduce[leader]) continue;

        const retryKey = `${leader}::${coin}`;
        if (nowMs - (this.lastOrphanCloseRetryMs.get(retryKey) ?? 0) < 15_000) continue;

        // Skip if there are buffered fills waiting for this coin
        if (this.fillBuffer.has(retryKey)) continue;

        const leaderRem = await this.getLivePosSafe(leader, coin);
        if (this.stateEpoch !== retryEpoch) return;
        if (leaderRem === null || Math.abs(leaderRem) > 0) continue;

        this.lastOrphanCloseRetryMs.set(retryKey, nowMs);
        const { sz: flooredCurV, szDec, supported } = await this.floorSizeCheckedAsync(coin, Math.abs(curV));
        if (!supported || this.stateEpoch !== retryEpoch) continue;

        const dex = coin.includes(':') ? coin.split(':')[0] : '';
        let midPx = 0;
        try {
          const mids = await this.infoClient.allMids(dex ? { dex } : undefined);
          midPx = Number(mids[coin] ?? 0);
        } catch {
          midPx = 0;
        }
        if (midPx <= 0) continue;

        const onchainSz = await this.getLivePosSafe(this.masterAddress, coin);
        if (this.stateEpoch !== retryEpoch) return;
        const totalV = Object.keys(LEADERS).reduce(
          (acc, a) => acc + (this.state.virtualPos[a]?.[coin] ?? 0),
          0
        );

        const plan = planFullCloseOnLeaderFlat({
          dryRun: this.dryRun,
          curV,
          flooredCurV,
          onchainSz,
          totalV,
          lastPx: midPx,
          minOrderUsd: ENGINE_CONSTANTS.MIN_ORDER_USD,
          szDecimals: szDec,
        });

        if (plan.action === 'skip_already_flat_onchain') {
          delete this.state.virtualPos[leader][coin];
          delete this.state.pendingDelta[leader][coin];
          dirty = true;
          this.logMsg(`[残留清理] ${coin} 链上已平仓，自动清理虚拟账本`);
        } else if (plan.action === 'execute') {
          const isBuy = curV < 0;
          this.logMsg(`[自动补平] 大神已清仓 ${coin}，自动补单全平残留 ${plan.closeSz}`);
          const filled = await this.executeTrade(coin, isBuy, plan.closeSz, midPx, plan.canReduce);
          if (this.stateEpoch !== retryEpoch) return;
          if (filled > 0) {
            delete this.state.virtualPos[leader][coin];
            delete this.state.pendingDelta[leader][coin];
            dirty = true;
            didRetryTrade = true;
          }
        }
      }
    }

    if (dirty && this.stateEpoch === retryEpoch) this.saveState();
    if (didRetryTrade && this.stateEpoch === retryEpoch) await this.refreshMySnapshot(false);
  }

  private async pollLeadersRestFallback(): Promise<void> {
    if (this.isPolling || !this.masterAddress) return;
    this.isPolling = true;
    try {
      const nowMs = Date.now();
      const pollFrom = Math.max(
        this.minSessionIngestMs,
        Number(this.state.lastRestPoll || nowMs) - 120000
      );

      // Advance lastRestPoll ONLY if ALL leaders' REST polls succeed
      const outcomes: boolean[] = [];
      for (const addr of Object.keys(LEADERS)) {
        try {
          const fills = await this.infoClient.userFillsByTime({ user: addr, startTime: pollFrom });
          if (!Array.isArray(fills)) {
            outcomes.push(false);
            continue;
          }
          for (const f of fills) {
            this.ingestFill(addr, f as unknown as FillEvent);
          }
          outcomes.push(true);
        } catch {
          outcomes.push(false);
        }
      }
      if (shouldAdvanceRestPoll(outcomes)) {
        this.state.lastRestPoll = nowMs;
      }

      await this.retryOrphanPendingCloses();
    } finally {
      this.isPolling = false;
    }
  }

  private cleanupSeenAndOldTids(): void {
    const nowS = Date.now() / 1000;
    const cutoffMs = Date.now() - (ENGINE_CONSTANTS.MAX_RESTART_BACKFILL_MS + 600000);
    for (const [k, t] of this.seenTids.entries()) {
      if (nowS - t > 7200) this.seenTids.delete(k);
    }
    for (const [k, t] of Object.entries(this.state.processedTids)) {
      if (t < cutoffMs) delete this.state.processedTids[k];
    }
    this.state.openTimestamps = this.state.openTimestamps.filter((t) => nowS - t <= 3600);
    for (const [c, t] of Object.entries(this.state.lastCoinWave)) {
      if (nowS - t > 3600) delete this.state.lastCoinWave[c];
    }
    this.saveState();
  }

  private async checkDailyHeartbeat(): Promise<void> {
    if (!this.masterAddress || !this.hasNotifyConfigured()) return;
    const nowStr = new Date().toLocaleString('en-CA', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
    });
    const [datePart, timePart] = nowStr.split(',').map((s) => s.trim());
    const hour = Number((timePart ?? '0').split(':')[0]);
    if (hour === 9 && this.state.lastHeartbeatDate !== datePart) {
      const { equity, notional } = await this.refreshMySnapshot(false);
      await this.sendPhoneNotify(
        `[跟单早报 ${datePart}]\n模式: ${this.dryRun ? '模拟' : '实盘'} | ${this.autoModeDesc}\n净值: $${equity.toFixed(
          2
        )} | 浮盈: $${(this.accountSnapshot.upnl ?? 0).toFixed(2)}\n持仓数: ${
          this.accountSnapshot.positions.length
        } | 总敞口: $${notional.toFixed(2)}`
      );
      this.state.lastHeartbeatDate = datePart;
      this.saveState();
    }
  }

  private reconcileOnStartup(): void {
    if (this.dryRun || this.getKeyMode() === 'unconfigured') return;
    const onchainMap = new Map<string, number>();
    for (const p of this.accountSnapshot.positions) {
      onchainMap.set(p.coin, p.szi);
    }
    const allCoins = new Set<string>(onchainMap.keys());
    for (const a of Object.keys(LEADERS)) {
      for (const c of Object.keys(this.state.virtualPos[a] ?? {})) {
        allCoins.add(c);
      }
    }
    for (const c of Array.from(allCoins).sort()) {
      const vSum = Object.keys(LEADERS).reduce(
        (acc, a) => acc + (this.state.virtualPos[a]?.[c] ?? 0),
        0
      );
      const oc = onchainMap.get(c) ?? 0;
      if (Math.abs(vSum - oc) > 1e-5) {
        this.logMsg(
          `[启动对账差异] ${c}: 本地账本=${vSum.toFixed(6)} vs 链上真实=${oc.toFixed(6)}`
        );
      }
    }
  }

  public toggleLeaderPause(address: string): void {
    const cfg = LEADERS[address];
    if (!cfg) return;
    const next = !this.state.manualPaused[address];
    this.state.manualPaused[address] = next;
    this.saveState();
    this.logMsg(`[前台操作] ${next ? '暂停' : '恢复'} [${cfg.name}] 新开仓`);
  }

  public toggleGlobalPause(): void {
    this.state.globalManualPause = !this.state.globalManualPause;
    if (this.state.globalManualPause) {
      this.state.globalPauseReason = '手动全局暂停';
    } else {
      this.state.globalPauseReason = '';
      this.state.openTimestamps = [];
      this.state.lastCoinWave = {};
    }
    this.saveState();
    this.logMsg(
      `[前台操作] ${
        this.state.globalManualPause ? '开启全局暂停开新仓' : '恢复全局正常跟单(已清空波次计数器)'
      }`
    );
  }

  public async emergencyCloseAll(): Promise<void> {
    if (!this.masterAddress) {
      throw new Error('未配置主钱包地址，无法执行全平操作');
    }
    this.logMsg('[紧急] 手动触发一键全平所有仓位');
    this.stateEpoch += 1;
    this.fillBuffer.clear();
    this.bufferFirstArrival.clear();
    this.bufferLastArrival.clear();

    // Wait briefly if a batch flush is mid-flight so state isn't overwritten asynchronously
    const waitStart = Date.now();
    while (this.isFlushing && Date.now() - waitStart < 5000) {
      await new Promise((r) => setTimeout(r, 50));
    }

    if (this.dryRun) {
      for (const a of Object.keys(LEADERS)) {
        this.state.virtualPos[a] = {};
        this.state.pendingDelta[a] = {};
      }
      this.saveState();
      await this.refreshMySnapshot(false);
      this.logMsg('[模拟全平] DRY_RUN 模式下已清空模拟账本，未发送实盘单');
      return;
    }

    await this.refreshMySnapshot(false);
    const positions = [...this.accountSnapshot.positions];
    const failedCoins: string[] = [];
    for (const p of positions) {
      if (Math.abs(p.szi) < 1e-9) continue;
      const isBuy = p.szi < 0;
      const filled = await this.executeTrade(p.coin, isBuy, Math.abs(p.szi), p.entryPx, true);
      if (filled <= 0) {
        failedCoins.push(p.coin);
      }
    }

    await this.refreshMySnapshot(false);
    const remainingCoins = this.accountSnapshot.positions
      .filter((p) => Math.abs(p.szi) >= 1e-9)
      .map((p) => p.coin);

    for (const a of Object.keys(LEADERS)) {
      if (remainingCoins.length === 0) {
        this.state.virtualPos[a] = {};
        this.state.pendingDelta[a] = {};
      } else {
        for (const coin of Object.keys(this.state.virtualPos[a] ?? {})) {
          if (!remainingCoins.includes(coin)) {
            delete this.state.virtualPos[a][coin];
            delete this.state.pendingDelta[a][coin];
          }
        }
      }
    }
    this.saveState();
    if (remainingCoins.length > 0 || failedCoins.length > 0) {
      const msg = `部分仓位未能立即全平，请手动核查链上持仓: ${(
        remainingCoins.length > 0 ? remainingCoins : failedCoins
      ).join(', ')}`;
      this.logMsg(`[紧急] ${msg}`);
      throw new Error(msg);
    }
  }

  public async sendTestNotification(): Promise<{ ok: boolean; message: string; channel: string }> {
    if (!this.hasNotifyConfigured()) {
      throw new Error('未配置任何通知通道！请先在“钱包与参数设置”中填入 Telegram 或 Webhook 配置。');
    }

    const text = `🧪 [测试通知]\n时间: ${this.formatTsTz8()}\n状态: Hyperliquid 跟单台推送通道测试成功！\n当前模式: ${
      this.dryRun ? '模拟演习 DRY_RUN' : '实盘交易 LIVE'
    }\n风控保险丝: 全部正常`;

    const results: string[] = [];

    if (this.tgBotToken && this.tgChatId) {
      try {
        const resp = await fetch(`https://api.telegram.org/bot${this.tgBotToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: this.tgChatId, text }),
          signal: AbortSignal.timeout(10000),
        });
        const data = (await resp.json()) as { ok?: boolean; description?: string };
        if (!resp.ok || !data.ok) {
          throw new Error(`Telegram API 响应错误: ${data.description || resp.statusText}`);
        }
        results.push('Telegram 发送成功');
      } catch (e) {
        throw new Error(`Telegram 推送失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (this.notifyWebhookUrl && isSafeWebhookUrl(this.notifyWebhookUrl)) {
      try {
        const wh = this.notifyWebhookUrl.trim();
        const whLow = wh.toLowerCase();
        if (whLow.includes('api.day.app')) {
          const url = buildBarkNotifyUrl(wh, 'HL跟单提醒', text);
          const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
          if (!r.ok) throw new Error(`Bark 返回状态码 ${r.status}`);
        } else if (whLow.includes('dingtalk') || whLow.includes('qyapi.weixin.qq.com')) {
          const r = await fetch(wh, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msgtype: 'text', text: { content: text } }),
            signal: AbortSignal.timeout(10000),
          });
          if (!r.ok) throw new Error(`钉钉/企业微信返回状态码 ${r.status}`);
        } else {
          const r = await fetch(wh, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ msg_type: 'text', content: { text } }),
            signal: AbortSignal.timeout(10000),
          });
          if (!r.ok) throw new Error(`Webhook 返回状态码 ${r.status}`);
        }
        results.push('Webhook 发送成功');
      } catch (e) {
        throw new Error(`Webhook 推送失败: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    this.logMsg(`[手动测试] 推送测试成功: ${results.join(' / ')}`);
    return { ok: true, message: results.join(' / '), channel: results.join(', ') };
  }

  public getStatusSnapshot() {
    const secs = Math.floor((Date.now() - this.startTimeMs) / 1000);
    const days = Math.floor(secs / 86400);
    const h = Math.floor((secs % 86400) / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    const uptime = days > 0 ? `${days}天 ${h}小时 ${m}分` : `${h}小时 ${m}分 ${s}秒`;
    const nowS = Date.now() / 1000;
    const opens1h = this.state.openTimestamps.filter((t) => nowS - t <= 3600).length;

    const leaders: LeaderSnapshot[] = Object.values(LEADERS).map((cfg) => {
      const addr = cfg.address;
      const paused = this.isOpenBlocked(addr);
      let reason = '';
      if (paused) {
        if (this.state.globalManualPause) reason = this.state.globalPauseReason || '全局手动暂停';
        else if (this.state.manualPaused[addr]) reason = '手动暂停';
        else if (this.state.onlyReduce[addr]) reason = '收尾仅平不开';
        else reason = this.leaderPauseReason[addr] || '风控触发';
      }
      return {
        address: addr,
        name: cfg.name,
        triWeight: cfg.triWeight,
        dualWeight: cfg.dualWeight,
        weight: this.liveWeights[addr] ?? 0,
        liveEquity: this.leaderLiveEquities[addr],
        inflow24h: this.leaderInflow24h[addr],
        ratio: this.liveRatios[addr] ?? 0,
        paused,
        onlyReduce: Boolean(this.state.onlyReduce[addr]),
        manualPaused: Boolean(this.state.manualPaused[addr]),
        autoPaused: Boolean(this.leaderAutoPaused[addr]),
        pauseReason: reason,
        virtualPos: { ...(this.state.virtualPos[addr] ?? {}) },
        pendingDelta: { ...(this.state.pendingDelta[addr] ?? {}) },
        onchainPositions: this.leaderOnchainPositions[addr] ?? [],
        recentFills: this.leaderRecentFills[addr] ?? [],
        lastFetchedAt: this.leaderLastFetchedAt[addr],
        fetchError: this.leaderFetchErrors[addr],
      };
    });

    const lastRestPollStr =
      Number(this.state.lastRestPoll || 0) > 0
        ? this.formatHmsTz8(new Date(Number(this.state.lastRestPoll)))
        : '--';

    return {
      keyMode: this.getKeyMode(),
      hasMasterAddress: Boolean(this.masterAddress),
      hasAgentPrivateKey: Boolean(this.agentPrivateKey),
      masterAddressMasked: this.masterAddress ? maskAddress(this.masterAddress) : '',
      masterAddress: this.masterAddress,
      dryRun: this.dryRun,
      followXyz: this.followXyz,
      wsConnected: this.wsConnected,
      abstractionMode: this.accountAbstractionMode,
      autoModeDesc: this.autoModeDesc,
      globalPause: this.state.globalManualPause,
      globalPauseReason: this.state.globalPauseReason,
      maxLeverage: ENGINE_CONSTANTS.MAX_ACCOUNT_LEVERAGE,
      opens1h,
      maxOpens1h: ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR,
      notifyEnabled: this.hasNotifyConfigured(),
      notifyChannels: {
        telegram: Boolean(this.tgBotToken && this.tgChatId),
        webhook: Boolean(this.notifyWebhookUrl),
      },
      lastRestPollTime: lastRestPollStr,
      engineHeartbeat: '正常运行 (1.5~4s 滑动批处理 / 12s 巡检)',
      uptime,
      account: this.accountSnapshot,
      leaders,
      logs: [...this.recentLogs],
    };
  }

  private formatDateTimeTz8(d: Date): string {
    return d.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  }

  private formatRelativeTime(ts: number, now: number): string {
    const diffSec = Math.floor((now - ts) / 1000);
    if (diffSec < 60) return `${Math.max(1, diffSec)}秒前`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour}小时前`;
    const diffDay = Math.floor(diffHour / 24);
    return `${diffDay}天前`;
  }

  public async getLeaderDetailedTrades(
    days: number = 30,
    force: boolean = false
  ): Promise<DetailedTradesResponse> {
    const now = Date.now();
    if (
      !force &&
      this.detailedTradesCache &&
      this.detailedTradesCache.days === days &&
      now - this.detailedTradesCache.timestamp < 60_000
    ) {
      return this.detailedTradesCache.data;
    }

    const startTime = now - days * 24 * 3600 * 1000;
    const leadersToFetch = Object.values(LEADERS).map((cfg) => ({
      address: cfg.address,
      name: cfg.name,
    }));

    const allTrades: DetailedTradeFill[] = [];
    const summaries: Record<string, LeaderTradesSummary> = {};

    await Promise.all(
      leadersToFetch.map(async (leader) => {
        try {
          const rawFills = (await this.infoClient.userFillsByTime({
            user: leader.address,
            startTime,
            aggregateByTime: false,
          })) as any[];

          const leaderTrades: DetailedTradeFill[] = (rawFills || []).map((f) => {
            const px = Number(f.px ?? 0);
            const sz = Number(f.sz ?? 0);
            const notional = Number((px * sz).toFixed(2));
            const closedPnl = Number(Number(f.closedPnl ?? 0).toFixed(4));
            const fee = Number(Number(f.fee ?? 0).toFixed(4));
            const feeToken = String(f.feeToken || 'USDC');
            const feeRateBps = notional > 0 ? Number(((fee / notional) * 10000).toFixed(2)) : 0;
            const startPosition = Number(Number(f.startPosition ?? 0).toFixed(4));
            const side = f.side === 'B' ? 'B' : 'A';
            const endPosition = Number((startPosition + (side === 'B' ? sz : -sz)).toFixed(4));
            const crossed = Boolean(f.crossed);
            const rawDir = String(f.dir || '');
            let action: '开多' | '平多' | '开空' | '平空' | '其他' = '其他';
            const sideLabel: '买入' | '卖出' = side === 'B' ? '买入' : '卖出';

            if (rawDir.includes('Open Long')) action = '开多';
            else if (rawDir.includes('Close Long')) action = '平多';
            else if (rawDir.includes('Open Short')) action = '开空';
            else if (rawDir.includes('Close Short')) action = '平空';
            else if (side === 'B') action = startPosition >= 0 ? '开多' : '平空';
            else if (side === 'A') action = startPosition <= 0 ? '开空' : '平多';

            const fillTime = Number(f.time ?? now);
            const hash = String(f.hash ?? '');

            return {
              leaderAddress: leader.address,
              leaderName: leader.name,
              coin: String(f.coin ?? ''),
              isXyz: String(f.coin ?? '').includes(':'),
              side,
              sideLabel,
              dir: rawDir || action,
              action,
              px,
              sz,
              notional,
              time: fillTime,
              timeStr: this.formatDateTimeTz8(new Date(fillTime)),
              relativeTime: this.formatRelativeTime(fillTime, now),
              startPosition,
              endPosition,
              closedPnl,
              hasPnl: Math.abs(closedPnl) > 0.0001,
              fee,
              feeToken,
              feeRateBps,
              crossed,
              oid: Number(f.oid ?? 0),
              tid: f.tid ?? '',
              hash,
              twapId: f.twapId ?? null,
              explorerUrl: hash ? `https://app.hyperliquid.xyz/explorer/tx/${hash}` : '',
            };
          });

          leaderTrades.sort((a, b) => b.time - a.time);
          allTrades.push(...leaderTrades);

          summaries[leader.address] = this.calculateTradesSummary(
            leader.address,
            leader.name,
            leaderTrades
          );
        } catch (err) {
          console.error(`Failed to fetch 30d fills for leader ${leader.name}:`, err);
          summaries[leader.address] = this.calculateTradesSummary(
            leader.address,
            leader.name,
            []
          );
        }
      })
    );

    allTrades.sort((a, b) => b.time - a.time);

    const summaryAll = this.calculateTradesSummary(
      'all',
      '全部大神汇总',
      allTrades
    );

    const result: DetailedTradesResponse = {
      ok: true,
      days,
      cachedAt: now,
      cachedAtStr: this.formatDateTimeTz8(new Date(now)),
      summaryAll,
      summaries,
      trades: allTrades,
    };

    this.detailedTradesCache = {
      timestamp: now,
      days,
      data: result,
    };

    return result;
  }

  private calculateTradesSummary(
    address: string,
    name: string,
    trades: DetailedTradeFill[]
  ): LeaderTradesSummary {
    const totalTrades = trades.length;
    const totalVolume = Number(trades.reduce((sum, t) => sum + t.notional, 0).toFixed(2));
    const totalClosedPnl = Number(trades.reduce((sum, t) => sum + t.closedPnl, 0).toFixed(2));
    const winTrades = trades.filter((t) => t.closedPnl > 0.0001).length;
    const lossTrades = trades.filter((t) => t.closedPnl < -0.0001).length;
    const breakevenTrades = trades.filter(
      (t) =>
        (t.dir.toLowerCase().includes('close') || t.action.startsWith('平')) &&
        Math.abs(t.closedPnl) <= 0.0001
    ).length;
    const closingTrades = winTrades + lossTrades + breakevenTrades;
    const winRate =
      winTrades + lossTrades > 0
        ? Number(((winTrades / (winTrades + lossTrades)) * 100).toFixed(1))
        : 0;
    const totalFees = Number(trades.reduce((sum, t) => sum + t.fee, 0).toFixed(2));
    const takerCount = trades.filter((t) => t.crossed).length;
    const makerCount = trades.filter((t) => !t.crossed).length;
    const takerRatio =
      totalTrades > 0 ? Number(((takerCount / totalTrades) * 100).toFixed(1)) : 0;

    const coinMap = new Map<string, { count: number; volume: number; pnl: number }>();
    for (const t of trades) {
      const cur = coinMap.get(t.coin) ?? { count: 0, volume: 0, pnl: 0 };
      cur.count += 1;
      cur.volume += t.notional;
      cur.pnl += t.closedPnl;
      coinMap.set(t.coin, cur);
    }

    const topCoins = Array.from(coinMap.entries())
      .map(([coin, data]) => ({
        coin,
        count: data.count,
        volume: Number(data.volume.toFixed(2)),
        pnl: Number(data.pnl.toFixed(2)),
      }))
      .sort((a, b) => b.volume - a.volume)
      .slice(0, 8);

    return {
      leaderAddress: address,
      leaderName: name,
      totalTrades,
      totalVolume,
      totalClosedPnl,
      winTrades,
      lossTrades,
      breakevenTrades,
      closingTrades,
      winRate,
      totalFees,
      takerCount,
      makerCount,
      takerRatio,
      topCoins,
      firstTradeTime: trades[trades.length - 1]?.time ?? null,
      lastTradeTime: trades[0]?.time ?? null,
    };
  }
}

