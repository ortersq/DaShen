import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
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
  L15_ADDR,
  L7_ADDR,
  LEADERS,
  buildLeaderFillKey,
  calculateFilledSizeFromOrderStatus,
  aggregateBatchFills,
  buildBarkNotifyUrl,
  compute24hNetInflow,
  computeSafeLeaderRatio,
  determineAutoWeights,
  floorSize,
  restPollStartTime,
  roundHlPrice,
  shouldAdvanceRestPoll,
  type FillEvent,
  type LedgerUpdateEvent,
} from '../engine/copyLogic';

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

interface PersistedInFlightOrder {
  leader: string;
  coin: string;
  cloid: `0x${string}`;
  isBuy: boolean;
  requestedSz: number;
  baseVirtual: number;
  targetDelta: number;
  refPx: number;
  allowReduceClose: boolean;
  isIncreasingRisk: boolean;
  fillTids: string[];
  createdAt: number;
  emergency?: boolean;
}

interface PersistedBotState {
  virtualPos: Record<string, Record<string, number>>;
  pendingDelta: Record<string, Record<string, number>>;
  lastRestPoll: number;
  processedTids: Record<string, number>;
  inFlightOrders: Record<string, PersistedInFlightOrder>;
  pendingFills: Record<string, FillEvent[]>;
  onlyReduce: Record<string, boolean>;
  manualPaused: Record<string, boolean>;
  globalManualPause: boolean;
  globalPauseReason: string;
  openTimestamps: number[];
  lastHeartbeatDate: string;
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
  return {
    virtualPos: { [L15_ADDR]: {}, [L7_ADDR]: {} },
    pendingDelta: { [L15_ADDR]: {}, [L7_ADDR]: {} },
    lastRestPoll: 0,
    processedTids: {},
    inFlightOrders: {},
    pendingFills: {},
    onlyReduce: { [L15_ADDR]: false, [L7_ADDR]: false },
    manualPaused: { [L15_ADDR]: false, [L7_ADDR]: false },
    globalManualPause: false,
    globalPauseReason: '',
    openTimestamps: [],
    lastHeartbeatDate: '',
    wasDual: false,
  };
}

export class HyperliquidCopyEngine {
  private startTimeMs = Date.now();
  private dryRun = process.env.DRY_RUN !== 'false';
  private followXyz = process.env.FOLLOW_XYZ !== 'false';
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
  private leverageSetCoins = new Set<string>();
  private notifyCooldown = new Map<string, number>();
  private recentLogs: string[] = [];

  private accountAbstractionMode = '未配置';
  private autoModeDesc = '未配置主钱包地址（只读监控公开大神，不展示虚假账户数据）';
  private liveWeights: Record<string, number> = { [L15_ADDR]: 0.7, [L7_ADDR]: 0.3 };
  private liveRatios: Record<string, number> = { [L15_ADDR]: 0, [L7_ADDR]: 0 };
  private leaderLiveEquities: Record<string, number | null> = { [L15_ADDR]: null, [L7_ADDR]: null };
  private leaderInflow24h: Record<string, number | null> = { [L15_ADDR]: null, [L7_ADDR]: null };
  private leaderAutoPaused: Record<string, boolean> = { [L15_ADDR]: false, [L7_ADDR]: false };
  private leaderPauseReason: Record<string, string> = { [L15_ADDR]: '', [L7_ADDR]: '' };
  private leaderOnchainPositions: Record<string, PositionSnapshot[]> = { [L15_ADDR]: [], [L7_ADDR]: [] };
  private leaderRecentFills: Record<string, RecentLeaderFill[]> = { [L15_ADDR]: [], [L7_ADDR]: [] };
  private leaderLastFetchedAt: Record<string, string | null> = { [L15_ADDR]: null, [L7_ADDR]: null };
  private leaderFetchErrors: Record<string, string | null> = { [L15_ADDR]: null, [L7_ADDR]: null };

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
  private statePersistenceFault = false;
  private accountSnapshotComplete = false;
  private isPolling = false;
  private isRecoveringOrders = false;
  private emergencyClosing = false;
  private restBackfillHealthy = false;
  private pendingRetryAfter = new Map<string, number>();
  private started = false;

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
      this.state = {
        ...base,
        ...loaded,
        virtualPos: {
          [L15_ADDR]: loaded.virtualPos[L15_ADDR] ?? {},
          [L7_ADDR]: loaded.virtualPos[L7_ADDR] ?? {},
        },
        pendingDelta: {
          [L15_ADDR]: loaded.pendingDelta[L15_ADDR] ?? {},
          [L7_ADDR]: loaded.pendingDelta[L7_ADDR] ?? {},
        },
        onlyReduce: {
          [L15_ADDR]: Boolean(loaded.onlyReduce?.[L15_ADDR]),
          [L7_ADDR]: Boolean(loaded.onlyReduce?.[L7_ADDR]),
        },
        manualPaused: {
          [L15_ADDR]: Boolean(loaded.manualPaused?.[L15_ADDR]),
          [L7_ADDR]: Boolean(loaded.manualPaused?.[L7_ADDR]),
        },
        processedTids: loaded.processedTids ?? {},
        inFlightOrders: loaded.inFlightOrders ?? {},
        pendingFills: loaded.pendingFills ?? {},
        openTimestamps: Array.isArray(loaded.openTimestamps) ? loaded.openTimestamps : [],
      };
    } else {
      this.state = base;
    }

    // Restore the durable fill inbox before websocket and REST ingestion resumes.
    this.fillBuffer = new Map<string, FillEvent[]>(
      Object.entries(this.state.pendingFills ?? {}).map(
        ([key, fills]): [string, FillEvent[]] => [key, Array.isArray(fills) ? fills : []]
      )
    );
    for (const [key, fills] of this.fillBuffer.entries()) {
      const [leader] = key.split('::');
      for (const fill of fills) {
        const tid = String(fill.tid ?? '');
        if (leader && tid) this.seenTids.set(buildLeaderFillKey(leader, tid), Date.now() / 1000);
      }
    }

    const nowMs = Date.now();
    const prevPollMs = Number(this.state.lastRestPoll || 0);
    this.minSessionIngestMs = restPollStartTime(prevPollMs, nowMs);
    if (prevPollMs > 0 && nowMs >= prevPollMs) {
      // Resume from the last durable cursor regardless of downtime duration.
      this.state.lastRestPoll = prevPollMs;
    } else {
      this.state.lastRestPoll = nowMs;
    }
  }

  private saveState(): boolean {
    if (this.getKeyMode() === 'unconfigured') return false;
    const stateFile = this.getStateFilePath();
    try {
      const tmp = `${stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8');
      fs.renameSync(tmp, stateFile);
      this.statePersistenceFault = false;
      return true;
    } catch (e) {
      this.statePersistenceFault = true;
      this.logMsg(`状态文件写入失败，已阻止依赖该状态的新订单: ${e instanceof Error ? e.message : String(e)}`);
      return false;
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
    await this.recoverInFlightOrders();
    this.reconcileOnStartup();
    if (this.masterAddress) await this.pollLeadersRestFallback();
    this.setupSchedulers();

    if (this.getKeyMode() !== 'unconfigured') {
      await this.connectWebSocket();
    }
  }

  private async initClients(): Promise<void> {
    try {
      this.symbolConverter = await SymbolConverter.create({
        transport: this.httpTransport,
        dexs: this.followXyz ? ['xyz'] : false,
      });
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

  public async configureWallet(params: {
    masterAddress?: string;
    agentPrivateKey?: string;
    clear?: boolean;
  }): Promise<{ keyMode: KeyMode; message: string }> {
    if (params.clear) {
      this.masterAddress = '';
      this.agentPrivateKey = '';
      this.exchangeClient = null;
      this.accountAbstractionMode = '未配置';
      this.autoModeDesc = '未配置主钱包地址（只读监控公开大神，不展示虚假账户数据）';
      this.accountSnapshotComplete = false;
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
      this.liveRatios = { [L15_ADDR]: 0, [L7_ADDR]: 0 };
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
    await this.recoverInFlightOrders();
    this.reconcileOnStartup();
    await this.pollLeadersRestFallback();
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
        this.dryRun = params.dryRun;
        this.loadState();
        this.logMsg(`运行模式已切换为: ${this.dryRun ? '模拟演习 DRY_RUN' : '实盘交易 LIVE'}`);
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
      this.wsTransport = new WebSocketTransport({
        resubscribe: true,
      });
      this.subClient = new SubscriptionClient({ transport: this.wsTransport });
      await this.wsTransport.ready();
      this.wsConnected = true;

      for (const addr of Object.keys(LEADERS)) {
        await this.subClient.userFills({ user: addr }, (event) => {
          if (event.isSnapshot) return;
          for (const f of event.fills) {
            this.ingestFill(addr, f as unknown as FillEvent);
          }
        });
      }
      this.logMsg('WebSocket 实时成交订阅已建立（#15 & #7）');
    } catch (e) {
      this.wsConnected = false;
      this.logMsg(`WebSocket 连接异常（已启用 12s REST 轮询兜底）: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private setupSchedulers(): void {
    this.batchTimer = setInterval(() => {
      void this.flushBatchBuffer();
      void this.retryPendingDeltas();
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
      if (Object.keys(this.state.inFlightOrders).length > 0) {
        void this.recoverInFlightOrders();
      }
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
    let allPerpOk = true;
    const posList: PositionSnapshot[] = [];
    const seenCoins = new Set<string>();

    for (const dex of this.getPerpDexs()) {
      try {
        const st = await this.infoClient.clearinghouseState(
          dex ? { user: this.masterAddress, dex } : { user: this.masterAddress }
        );
        if (!st) {
          allPerpOk = false;
          continue;
        }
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
        allPerpOk = false;
      }
    }

    let perpAvDisplay = this.accountSnapshot.perpAv ?? 0;
    if (!perpOk) {
      totalNtl = this.accountSnapshot.notional ?? 0;
      upnl = this.accountSnapshot.upnl ?? 0;
      if (!spotOk && this.accountSnapshot.configured) {
        this.accountSnapshotComplete = false;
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

    if (!spotOk || !allPerpOk || !perpOk) {
      this.accountSnapshotComplete = false;
      this.logMsg('[账户快照不完整] 现货或任一合约市场查询失败，暂停新增风险订单');
      return {
        equity: this.accountSnapshot.equity ?? 0,
        notional: this.accountSnapshot.notional ?? 0,
      };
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
    this.accountSnapshotComplete = Number.isFinite(eq) && eq > 0;
    this.accountSnapshot = {
      configured: true,
      equity: Number(eq.toFixed(2)),
      notional: Number(totalNtl.toFixed(2)),
      upnl: Number(upnl.toFixed(2)),
      spotStables: Number(spotStables.toFixed(2)),
      perpAv: Number(perpAvDisplay.toFixed(2)),
      leverage: Number(effLev.toFixed(2)),
      positions: posList,
      updatedAt: this.formatHmsTz8(),
      updatedTs: Date.now(),
    };

    return { equity: eq, notional: totalNtl };
  }

  private applyAutoWeights(myEq: number): void {
    const res = determineAutoWeights(myEq, {
      virtualPos: this.state.virtualPos,
      pendingDelta: this.state.pendingDelta,
      prevWasDual: this.state.wasDual,
      prevOnlyReduce: this.state.onlyReduce,
    });
    this.liveWeights = res.liveWeights;
    this.state.onlyReduce = res.onlyReduce;
    this.state.wasDual = res.wasDual;
    this.autoModeDesc = res.autoModeDesc;
    if (res.changed) {
      this.saveState();
    }
  }

  public async refreshLeadersPublicData(myEq: number): Promise<void> {
    if (this.masterAddress) {
      this.applyAutoWeights(myEq);
    } else {
      this.liveWeights = { [L15_ADDR]: 0.7, [L7_ADDR]: 0.3 };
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
      !this.restBackfillHealthy ||
      (this.liveWeights[addr] ?? 0) <= 0
    );
  }

  private ingestFill(leader: string, fill: FillEvent): void {
    const tid = String(fill.tid ?? '');
    if (!tid) return;
    if (Number(fill.time ?? 0) < this.minSessionIngestMs) return;
    const fillKey = buildLeaderFillKey(leader, tid);
    if (fillKey in this.state.processedTids || tid in this.state.processedTids) return; // legacy state-file compatibility
    if (
      Object.values(this.state.inFlightOrders ?? {}).some(
        (intent) => intent.leader === leader && intent.fillTids.includes(tid)
      )
    ) return;
    if (this.seenTids.has(fillKey)) return;

    const coin = fill.coin ?? '';
    if (!coin || coin.startsWith('@') || coin.includes('/')) return;
    if (!this.followXyz && coin.includes(':')) return;

    const key = `${leader}::${coin}`;
    if ((this.state.pendingFills[key] ?? []).some((item) => String(item.tid ?? '') === tid)) {
      this.seenTids.set(fillKey, Date.now() / 1000);
      return;
    }
    this.seenTids.set(fillKey, Date.now() / 1000);
    const list = this.fillBuffer.get(key) ?? [];
    list.push(fill);
    this.fillBuffer.set(key, list);
    const durable = this.state.pendingFills[key] ?? [];
    if (!durable.some((item) => String(item.tid ?? '') === tid)) {
      this.state.pendingFills[key] = [...durable, fill];
    }
    this.saveState();
  }

  private removePendingFills(leader: string, coin: string, tids: string[]): void {
    const key = `${leader}::${coin}`;
    const remove = new Set(tids);
    const remaining = (this.state.pendingFills[key] ?? []).filter(
      (fill) => !remove.has(String(fill.tid ?? ''))
    );
    if (remaining.length === 0) delete this.state.pendingFills[key];
    else this.state.pendingFills[key] = remaining;

    const queued = (this.fillBuffer.get(key) ?? []).filter(
      (fill) => !remove.has(String(fill.tid ?? ''))
    );
    if (queued.length === 0) this.fillBuffer.delete(key);
    else this.fillBuffer.set(key, queued);
  }

  private markFillsProcessed(leader: string, fills: FillEvent[]): void {
    const nowMs = Date.now();
    const byCoin = new Map<string, string[]>();
    for (const f of fills) {
      const tid = String(f.tid ?? '');
      if (tid) {
        this.state.processedTids[buildLeaderFillKey(leader, tid)] = nowMs;
        const coin = String(f.coin ?? '');
        const tids = byCoin.get(coin) ?? [];
        tids.push(tid);
        byCoin.set(coin, tids);
      }
    }
    for (const [coin, tids] of byCoin) this.removePendingFills(leader, coin, tids);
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

  private floorSizeChecked(coin: string, rawSz: number): { sz: number; supported: boolean } {
    const dec = this.symbolConverter?.getSzDecimals(coin);
    if (dec === undefined) {
      this.logMsg(`无法获取 ${coin} 精度(可能暂不支持该品种)`);
      return { sz: 0, supported: false };
    }
    return { sz: floorSize(rawSz, dec), supported: true };
  }

  private async getFilledSizeByCloid(cloid: `0x${string}`, requestedSz: number): Promise<number | null> {
    try {
      const result = await this.infoClient.orderStatus({ user: this.masterAddress, oid: cloid });
      if (result.status !== 'order') return null;

      const order = result.order.order as unknown as { origSz?: string; sz?: string };
      return calculateFilledSizeFromOrderStatus(
        requestedSz,
        result.order.status,
        order.origSz,
        order.sz
      );
    } catch {
      return null;
    }
  }

  private applyInFlightOrder(intent: PersistedInFlightOrder, filledSz: number): void {
    const signedFilled = intent.isBuy ? filledSz : -filledSz;
    const nextVirtual = intent.baseVirtual + signedFilled;
    const remainingDelta = intent.targetDelta - signedFilled;
    const key = `${intent.leader}::${intent.coin}`;

    if (Math.abs(nextVirtual) < 1e-8) {
      delete this.state.virtualPos[intent.leader][intent.coin];
    } else {
      this.state.virtualPos[intent.leader][intent.coin] = Number(nextVirtual.toFixed(8));
    }

    if (Math.abs(remainingDelta) < 1e-8) {
      delete this.state.pendingDelta[intent.leader][intent.coin];
    } else {
      this.state.pendingDelta[intent.leader][intent.coin] = Number(remainingDelta.toFixed(8));
    }

    if (intent.isIncreasingRisk && filledSz > 0) {
      this.state.openTimestamps.push(Date.now() / 1000);
    }

    for (const tid of intent.fillTids) {
      if (tid) this.state.processedTids[buildLeaderFillKey(intent.leader, tid)] = Date.now();
    }
    this.removePendingFills(intent.leader, intent.coin, intent.fillTids);
    delete this.state.inFlightOrders[key];
  }

  private async recoverInFlightOrders(): Promise<void> {
    if (this.isRecoveringOrders || this.isFlushing) return;
    const intents = Object.entries(this.state.inFlightOrders ?? {});
    if (intents.length === 0) return;

    this.isRecoveringOrders = true;
    let unresolved = false;
    try {
      for (const [, intent] of intents) {
      const filledSz = await this.getFilledSizeByCloid(intent.cloid, intent.requestedSz);
      if (filledSz === null) {
        unresolved = true;
        this.logMsg(`[订单待核实] ${intent.coin} CLOID=${intent.cloid} 状态未知或仍在活动，禁止自动重发`);
        continue;
      }

      if (intent.emergency) {
        delete this.state.inFlightOrders[`emergency::${intent.coin}`];
        this.logMsg(`[紧急订单恢复] ${intent.coin} CLOID=${intent.cloid} 已核实成交 ${filledSz}/${intent.requestedSz}`);
      } else {
        this.applyInFlightOrder(intent, filledSz);
        this.logMsg(`[订单恢复] ${intent.coin} CLOID=${intent.cloid} 已核实成交 ${filledSz}/${intent.requestedSz}`);
      }
      for (const tid of intent.fillTids) {
        this.state.processedTids[buildLeaderFillKey(intent.leader, tid)] = Date.now();
      }
      this.saveState();
    }

    if (unresolved || Object.keys(this.state.inFlightOrders).length > 0) {
      this.state.globalManualPause = true;
      if (!this.state.globalPauseReason.startsWith('紧急全平')) {
        this.state.globalPauseReason = '存在结果未确认的订单，必须先核实链上状态';
      }
      this.saveState();
    }
    } finally {
      this.isRecoveringOrders = false;
    }
  }

  private async executeTrade(
    coin: string,
    isBuy: boolean,
    sz: number,
    refPx: number,
    allowReduceClose: boolean,
    cloid: `0x${string}`
  ): Promise<number | null> {
    if (sz <= 0) return 0;

    if (this.dryRun) {
      this.logMsg(
        `[模拟下单] ${isBuy ? '买入/做多' : '卖出/做空'} ${sz} ${coin} (约$${(sz * refPx).toFixed(
          1
        )}, reduce_only=${allowReduceClose})`
      );
      return sz;
    }

    if (!this.exchangeClient || !this.symbolConverter) {
      this.logMsg(`[实盘跳过] 未配置 API Wallet 私钥，无法执行 ${coin} 实盘下单`);
      return 0;
    }

    const assetId = this.symbolConverter.getAssetId(coin);
    const szDec = this.symbolConverter.getSzDecimals(coin) ?? 2;
    if (assetId === undefined) {
      this.logMsg(`[不支持品种] 未找到 ${coin} 的资产编号`);
      return 0;
    }

    try {
      if (!this.leverageSetCoins.has(coin)) {
        try {
          await this.exchangeClient.updateLeverage({
            asset: assetId,
            isCross: true,
            leverage: ENGINE_CONSTANTS.MAX_ORDER_LEVERAGE,
          });
          this.leverageSetCoins.add(coin);
        } catch {
          try {
            await this.exchangeClient.updateLeverage({
              asset: assetId,
              isCross: false,
              leverage: ENGINE_CONSTANTS.MAX_ORDER_LEVERAGE,
            });
            this.leverageSetCoins.add(coin);
          } catch {
            // Leverage configuration failure must not be treated as a filled order.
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

      const slip = allowReduceClose
        ? Math.max(ENGINE_CONSTANTS.SLIPPAGE * 2.5, 0.03)
        : ENGINE_CONSTANTS.SLIPPAGE * (coin.includes(':') ? 1.5 : 1.0);
      const rawLimitPx = midPx * (isBuy ? 1 + slip : 1 - slip);
      const limitPxStr = formatPrice(String(roundHlPrice(rawLimitPx, szDec)), szDec);
      const szStr = formatSize(String(sz), szDec);

      const res = await this.exchangeClient.order({
        orders: [
          {
            a: assetId,
            b: isBuy,
            p: limitPxStr,
            s: szStr,
            r: allowReduceClose,
            t: { limit: { tif: 'Ioc' } },
            c: cloid,
          },
        ],
        grouping: 'na',
      });

      this.logMsg(`[实盘回执] ${coin} ${isBuy ? '买' : '卖'} ${szStr} @限价$${limitPxStr} -> ${res.status}`);
      const statuses = res.response?.data?.statuses ?? [];
      if (statuses.length === 0) {
        return await this.getFilledSizeByCloid(cloid, sz);
      }

      const st0 = statuses[0] as unknown as Record<string, unknown>;
      if ('error' in st0) {
        this.logMsg(`[下单被拒] ${String(st0.error)}`);
        return 0;
      }

      if ('filled' in st0 && st0.filled && typeof st0.filled === 'object') {
        const filled = st0.filled as { totalSz?: string; avgPx?: string };
        const filledSz = Number(filled.totalSz);
        if (!Number.isFinite(filledSz) || filledSz < 0 || filledSz > sz + 1e-8) {
          return await this.getFilledSizeByCloid(cloid, sz);
        }
        this.logMsg(`[实际成交] ${coin} 数量: ${filledSz} @ $${filled.avgPx ?? '-'}`);
        return filledSz;
      }

      // An unexpected IOC response is not proof of zero execution.
      return await this.getFilledSizeByCloid(cloid, sz);
    } catch (e) {
      this.logMsg(`[执行结果待核实] ${coin}: ${e instanceof Error ? e.message : String(e)}`);
      return await this.getFilledSizeByCloid(cloid, sz);
    }
  }

  private async flushBatchBuffer(): Promise<void> {
    if (this.statePersistenceFault || this.emergencyClosing || this.isFlushing || this.fillBuffer.size === 0 || !this.masterAddress) return;
    this.isFlushing = true;

    const batches = Array.from(this.fillBuffer.entries());
    this.fillBuffer.clear();

    let stateDirty = false;
    let didTrade = false;
    let batchAddedNtl = 0;

    try {
      for (const [key, fills] of batches) {
        const [leader, coin] = key.split('::');
        const cfg = LEADERS[leader];
        if (!cfg) continue;
        if (this.state.inFlightOrders[key]) {
          const deferred = this.fillBuffer.get(key) ?? [];
          this.fillBuffer.set(key, [...fills, ...deferred]);
          continue;
        }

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
            `[${cfg.name}] ${coin} 聚合 ${agg.sortedFills.length} 笔成交 | 同比例变动:${
              agg.totalNewDelta >= 0 ? '+' : ''
            }${agg.totalNewDelta.toFixed(6)} (@$${agg.lastPx.toFixed(2)}) | 比例:${ratio.toFixed(6)}`
          );

          if (agg.hasClose && Math.abs(curV) > 1e-8 && Math.abs(agg.batchOpenDelta) < 1e-9) {
            const leaderRem = await this.getLivePosSafe(leader, coin);
            const otherVirtual = Object.keys(LEADERS)
              .filter((addr) => addr !== leader)
              .reduce(
                (acc, addr) =>
                  acc +
                  (this.state.virtualPos[addr]?.[coin] ?? 0) +
                  (this.state.pendingDelta[addr]?.[coin] ?? 0),
                0
              );

            // Full-residual cleanup is only safe when this leader is the sole virtual exposure.
            // With multiple leaders on the same coin, let the normal aggregate path handle netting.
            if (leaderRem !== null && Math.abs(leaderRem) === 0 && Math.abs(otherVirtual) < 1e-8) {
              const onchainSz = await this.getLivePosSafe(this.masterAddress, coin);
              if (onchainSz === null) {
                const deferred = this.fillBuffer.get(key) ?? [];
                this.fillBuffer.set(key, [...fills, ...deferred]);
                continue;
              }

              if (Math.abs(onchainSz) < 1e-8) {
                delete this.state.virtualPos[leader][coin];
                delete this.state.pendingDelta[leader][coin];
                this.markFillsProcessed(leader, fills);
                this.saveState();
                stateDirty = false;
                continue;
              }

              const { sz: closeSz, supported } = this.floorSizeChecked(coin, Math.abs(onchainSz));
              if (!supported || closeSz <= 0) {
                const deferred = this.fillBuffer.get(key) ?? [];
                this.fillBuffer.set(key, [...fills, ...deferred]);
                continue;
              }

              const isBuy = onchainSz < 0;
              const targetDelta = -onchainSz;
              const intent: PersistedInFlightOrder = {
                leader,
                coin,
                cloid: `0x${randomBytes(16).toString('hex')}`,
                isBuy,
                requestedSz: closeSz,
                baseVirtual: onchainSz,
                targetDelta,
                refPx: agg.lastPx,
                allowReduceClose: true,
                isIncreasingRisk: false,
                fillTids: fills.map((f) => String(f.tid ?? '')).filter(Boolean),
                createdAt: Date.now(),
              };
              this.state.pendingDelta[leader][coin] = Number(targetDelta.toFixed(8));
              this.state.inFlightOrders[key] = intent;
              if (!this.saveState()) {
                delete this.state.inFlightOrders[key];
                const deferred = this.fillBuffer.get(key) ?? [];
                this.fillBuffer.set(key, [...fills, ...deferred]);
                this.state.globalManualPause = true;
                this.state.globalPauseReason = '无法持久化平仓订单意图，已停止交易';
                continue;
              }

              const filled = await this.executeTrade(
                coin, isBuy, closeSz, agg.lastPx, true, intent.cloid
              );
              if (filled === null) {
                this.state.globalManualPause = true;
                this.state.globalPauseReason = '平仓订单结果未确认，必须先核实链上状态';
                this.saveState();
                stateDirty = false;
              } else {
                this.applyInFlightOrder(intent, filled);
                this.saveState();
                stateDirty = false;
                if (filled > 0) didTrade = true;
                else this.pendingRetryAfter.set(key, Date.now() + 5000);
              }
              continue;
            }
          }

          const baseV = curV + agg.cleanedPend;
          const newPend = agg.cleanedPend + agg.totalNewDelta;
          const newVTotal = baseV + agg.totalNewDelta;
          const isIncreasingRisk =
            Math.abs(agg.batchOpenDelta) > 1e-9 || Math.abs(newVTotal) > Math.abs(baseV) + 1e-9;

          const { sz: execSz, supported } = this.floorSizeChecked(coin, Math.abs(newPend));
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
            if (snapAgeSec > 3) {
              await this.refreshMySnapshot(false);
              batchAddedNtl = 0;
            }
            if (!this.accountSnapshotComplete) {
              const deferred = this.fillBuffer.get(key) ?? [];
              this.fillBuffer.set(key, [...fills, ...deferred]);
              continue;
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

            const nowS = Date.now() / 1000;
            this.state.openTimestamps = this.state.openTimestamps.filter((t) => nowS - t <= 3600);
            if (this.state.openTimestamps.length >= ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR) {
              this.state.globalManualPause = true;
              this.state.globalPauseReason = `1h开仓达${ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR}次熔断`;
              this.markFillsProcessed(leader, fills);
              this.saveState();
              stateDirty = false;
              this.logMsg(`[熔断] 1小时内开仓已达 ${ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR} 次上限，已全局暂停新开仓`);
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

          const intent: PersistedInFlightOrder = {
            leader,
            coin,
            cloid: `0x${randomBytes(16).toString('hex')}`,
            isBuy,
            requestedSz: execSz,
            baseVirtual: curV,
            targetDelta: newPend,
            refPx: agg.lastPx,
            allowReduceClose: canReduce,
            isIncreasingRisk,
            fillTids: fills.map((f) => String(f.tid ?? '')).filter(Boolean),
            createdAt: Date.now(),
          };
          this.state.pendingDelta[leader][coin] = Number(newPend.toFixed(8));
          this.state.inFlightOrders[key] = intent;
          if (!this.saveState()) {
            delete this.state.inFlightOrders[key];
            const deferred = this.fillBuffer.get(key) ?? [];
            this.fillBuffer.set(key, [...fills, ...deferred]);
            this.state.globalManualPause = true;
            this.state.globalPauseReason = '无法持久化订单意图，已停止交易';
            continue;
          }

          const filledSz = await this.executeTrade(
            coin, isBuy, execSz, agg.lastPx, canReduce, intent.cloid
          );
          if (filledSz === null) {
            this.state.globalManualPause = true;
            this.state.globalPauseReason = '订单回执未确认，必须先核实链上状态';
            this.saveState();
            stateDirty = false;
            continue;
          }

          this.applyInFlightOrder(intent, filledSz);
          if (isIncreasingRisk && filledSz > 0) {
            batchAddedNtl += filledSz * agg.lastPx;
          }
          this.saveState();
          stateDirty = false;
          if (filledSz > 0) didTrade = true;
          else this.pendingRetryAfter.set(key, Date.now() + 5000);
        } catch (e) {
          this.logMsg(`处理 [${coin}] 批次异常: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } finally {
      if (stateDirty) this.saveState();
      if (didTrade) await this.refreshMySnapshot(false);
      this.isFlushing = false;
    }
  }

  private async retryPendingDeltas(): Promise<void> {
    if (this.statePersistenceFault || this.emergencyClosing || this.isFlushing || !this.masterAddress || this.getKeyMode() !== 'full') return;

    const candidates: Array<{ leader: string; coin: string; delta: number }> = [];
    for (const leader of Object.keys(LEADERS)) {
      for (const [coin, delta] of Object.entries(this.state.pendingDelta[leader] ?? {})) {
        if (Math.abs(delta) >= 1e-8) candidates.push({ leader, coin, delta });
      }
    }
    if (candidates.length === 0) return;

    this.isFlushing = true;
    let didTrade = false;
    let retryAddedNotional = 0;
    try {
      for (const item of candidates) {
        const key = `${item.leader}::${item.coin}`;
        if (this.state.inFlightOrders[key]) continue;
        const nextAllowed = this.pendingRetryAfter.get(key) ?? 0;
        if (Date.now() < nextAllowed) continue;

        const { sz: execSz, supported } = this.floorSizeChecked(item.coin, Math.abs(item.delta));
        if (!supported || execSz <= 0) continue;

        const dex = item.coin.includes(':') ? item.coin.split(':')[0] : '';
        let refPx = 0;
        try {
          const mids = await this.infoClient.allMids(dex ? { dex } : undefined);
          refPx = Number(mids[item.coin] ?? 0);
        } catch {
          refPx = 0;
        }
        if (refPx <= 0 || execSz * refPx < ENGINE_CONSTANTS.MIN_ORDER_USD) continue;

        const livePos = await this.getLivePosSafe(this.masterAddress, item.coin);
        if (livePos === null) continue;
        const isBuy = item.delta > 0;
        const signedTry = isBuy ? execSz : -execSz;
        const afterTry = livePos + signedTry;
        const canReduce =
          Math.abs(afterTry) < Math.abs(livePos) - 1e-10 &&
          (livePos * afterTry >= -1e-12 || Math.abs(afterTry) < 1e-8);
        const blocked = this.isOpenBlocked(item.leader);
        if (blocked && !canReduce) continue;

        const isIncreasingRisk = !canReduce;
        if (isIncreasingRisk) {
          const snapAgeSec = (Date.now() - this.accountSnapshot.updatedTs) / 1000;
          if (snapAgeSec > 3) await this.refreshMySnapshot(false);
          if (!this.accountSnapshotComplete) continue;
          const myEq = this.accountSnapshot.equity ?? 0;
          const myNtl = this.accountSnapshot.notional ?? 0;
          const notional = execSz * refPx;
          if (myEq <= 0 || notional > myEq * ENGINE_CONSTANTS.MAX_SINGLE_ORDER_MULT) continue;
          if ((myNtl + retryAddedNotional + notional) / myEq > ENGINE_CONSTANTS.MAX_ACCOUNT_LEVERAGE) continue;

          const nowS = Date.now() / 1000;
          this.state.openTimestamps = this.state.openTimestamps.filter((t) => nowS - t <= 3600);
          if (this.state.openTimestamps.length >= ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR) {
            this.state.globalManualPause = true;
            this.state.globalPauseReason = `1h开仓达${ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR}次熔断`;
            this.saveState();
            continue;
          }
        }

        const curV = this.state.virtualPos[item.leader]?.[item.coin] ?? 0;
        const intent: PersistedInFlightOrder = {
          leader: item.leader,
          coin: item.coin,
          cloid: `0x${randomBytes(16).toString('hex')}`,
          isBuy,
          requestedSz: execSz,
          baseVirtual: curV,
          targetDelta: item.delta,
          refPx,
          allowReduceClose: canReduce,
          isIncreasingRisk,
          fillTids: [],
          createdAt: Date.now(),
        };
        this.state.inFlightOrders[key] = intent;
        if (!this.saveState()) {
          delete this.state.inFlightOrders[key];
          this.state.globalManualPause = true;
          this.state.globalPauseReason = '无法持久化待执行订单意图，已停止交易';
          continue;
        }

        const filled = await this.executeTrade(
          item.coin, isBuy, execSz, refPx, canReduce, intent.cloid
        );
        if (filled === null) {
          this.state.globalManualPause = true;
          this.state.globalPauseReason = '待执行订单回执未确认，必须先核实链上状态';
          this.saveState();
          continue;
        }

        this.applyInFlightOrder(intent, filled);
        if (filled > 0) {
          didTrade = true;
          if (isIncreasingRisk) retryAddedNotional += filled * refPx;
        }
        this.saveState();
        if (filled === 0) this.pendingRetryAfter.set(key, Date.now() + 5000);
      }
    } finally {
      if (didTrade) await this.refreshMySnapshot(false);
      this.isFlushing = false;
    }
  }

  private async pollLeaderFillsByTime(
    leader: string,
    startTime: number,
    endTime: number
  ): Promise<boolean> {
    let requestCount = 0;
    const maxRequests = 64;
    const uniqueFillTids = new Set<string>();
    const collect = async (fromMs: number, toMs: number, depth: number): Promise<boolean> => {
      requestCount += 1;
      if (requestCount > maxRequests || depth > 32 || fromMs > toMs) return false;

      let fills: FillEvent[];
      try {
        fills = await this.infoClient.userFillsByTime({
          user: leader,
          startTime: fromMs,
          endTime: toMs,
        }) as unknown as FillEvent[];
      } catch {
        return false;
      }
      if (!Array.isArray(fills)) return false;

      for (const fill of fills) {
        uniqueFillTids.add(String(fill.tid ?? `${fill.time}:${fill.coin}:${fill.side}:${fill.sz}:${fill.px}`));
        this.ingestFill(leader, fill);
      }
      // Hyperliquid exposes only its most recent 10,000 fills via userFillsByTime.
      // Hitting that ceiling means earlier history may be unavailable; fail closed.
      if (uniqueFillTids.size >= 10000) return false;

      // The endpoint caps a response at 2,000 fills. Split a capped time range
      // recursively so dense periods are not silently truncated.
      if (fills.length < 2000) return true;
      if (fromMs >= toMs) return false;

      const middle = Math.floor((fromMs + toMs) / 2);
      if (middle < fromMs || middle >= toMs) return false;

      const firstOk = await collect(fromMs, middle, depth + 1);
      if (!firstOk) return false;
      return collect(middle + 1, toMs, depth + 1);
    };

    return collect(startTime, endTime, 0);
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

      const outcomes: boolean[] = [];
      for (const addr of Object.keys(LEADERS)) {
        outcomes.push(await this.pollLeaderFillsByTime(addr, pollFrom, nowMs));
      }

      if (shouldAdvanceRestPoll(outcomes) && !this.statePersistenceFault) {
        this.state.lastRestPoll = nowMs;
        this.minSessionIngestMs = Math.max(0, nowMs - 120000);
        this.restBackfillHealthy = this.saveState();
        if (this.restBackfillHealthy) {
          this.logMsg('[REST补单] 所有领导者时间窗口查询完成，补单游标已持久化');
        }
      } else {
        this.restBackfillHealthy = false;
        this.state.globalManualPause = true;
        this.state.globalPauseReason = 'REST补单不完整或接口返回达到分页上限，已暂停新增风险';
        this.saveState();
        this.logMsg('[REST补单异常] 至少一个领导者的成交历史未完整获取，系统暂停新增风险订单');
      }
    } finally {
      this.isPolling = false;
    }
  }

  private cleanupSeenAndOldTids(): void {
    const nowS = Date.now() / 1000;
    for (const [k, t] of this.seenTids.entries()) {
      if (nowS - t > 7200) this.seenTids.delete(k);
    }
    // Keep processed TIDs durable: the REST cursor may intentionally remain behind
    // during outages, and pruning by wall-clock time can re-enable duplicate fills.
    this.state.openTimestamps = this.state.openTimestamps.filter((t) => nowS - t <= 3600);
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
    if (!this.accountSnapshotComplete) {
      this.state.globalManualPause = true;
      this.state.globalPauseReason = '启动账户快照不完整，无法安全对账';
      this.saveState();
      return;
    }
    const onchainMap = new Map<string, number>();
    for (const p of this.accountSnapshot.positions) {
      onchainMap.set(p.coin, p.szi);
    }
    const allCoins = new Set<string>(onchainMap.keys());
    for (const a of Object.keys(LEADERS)) {
      for (const c of Object.keys(this.state.virtualPos[a] ?? {})) allCoins.add(c);
      for (const c of Object.keys(this.state.pendingDelta[a] ?? {})) allCoins.add(c);
    }

    let hasDrift = false;
    for (const c of Array.from(allCoins).sort()) {
      const vSum = Object.keys(LEADERS).reduce(
        (acc, a) =>
          acc +
          (this.state.virtualPos[a]?.[c] ?? 0),
        0
      );
      const oc = onchainMap.get(c) ?? 0;
      if (Math.abs(vSum - oc) > 1e-5) {
        hasDrift = true;
        this.logMsg(
          `[启动对账差异] ${c}: 本地目标=${vSum.toFixed(6)} vs 链上真实=${oc.toFixed(6)}`
        );
      }
    }

    if (hasDrift || Object.keys(this.state.inFlightOrders).length > 0) {
      this.state.globalManualPause = true;
      this.state.globalPauseReason = hasDrift
        ? '启动对账发现虚拟账本与链上仓位不一致'
        : '存在未确认订单，必须先核实链上状态';
      this.saveState();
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

  public async toggleGlobalPause(): Promise<void> {
    if (this.statePersistenceFault) {
      throw new Error('状态文件写入异常，禁止解除全局暂停');
    }
    if (this.state.globalManualPause && Object.keys(this.state.inFlightOrders).length > 0) {
      throw new Error('存在未确认订单，禁止解除全局暂停；请先核实交易所订单状态');
    }

    if (this.state.globalManualPause && !this.dryRun && this.getKeyMode() !== 'unconfigured') {
      if (!this.restBackfillHealthy) throw new Error('REST 补单尚未完成，不能恢复跟单');
      const onchain = await this.getAccountPositionsStrict();
      const coins = new Set<string>(onchain.keys());
      for (const leader of Object.keys(LEADERS)) {
        for (const coin of Object.keys(this.state.virtualPos[leader] ?? {})) coins.add(coin);
      }
      const mismatches: string[] = [];
      for (const coin of coins) {
        const virtual = Object.keys(LEADERS).reduce(
          (sum, leader) => sum + (this.state.virtualPos[leader]?.[coin] ?? 0),
          0
        );
        const actual = onchain.get(coin)?.szi ?? 0;
        if (Math.abs(virtual - actual) > 1e-5) {
          mismatches.push(`${coin}: 本地=${virtual.toFixed(6)}, 链上=${actual.toFixed(6)}`);
        }
      }
      if (mismatches.length > 0) {
        throw new Error(`账本与链上仓位仍不一致，拒绝恢复跟单：${mismatches.join('; ')}`);
      }
    }

    this.state.globalManualPause = !this.state.globalManualPause;
    if (this.state.globalManualPause) {
      this.state.globalPauseReason = '手动全局暂停';
    } else {
      this.state.globalPauseReason = '';
      this.state.openTimestamps = [];
    }
    if (!this.saveState()) throw new Error('暂停状态持久化失败');
    this.logMsg(
      `[前台操作] ${
        this.state.globalManualPause ? '开启全局暂停开新仓' : '恢复全局正常跟单(已清空1h计数器)'
      }`
    );
  }

  private async getAccountPositionsStrict(): Promise<Map<string, { szi: number; entryPx: number }>> {
    const positions = new Map<string, { szi: number; entryPx: number }>();
    const dexResults = await Promise.all(
      this.getPerpDexs().map(async (dex) => {
        const state = await this.infoClient.clearinghouseState(
          dex ? { user: this.masterAddress, dex } : { user: this.masterAddress }
        );
        if (!state) throw new Error(`无法获取 ${dex || '主合约'}账户持仓`);
        return state;
      })
    );

    for (const dexState of dexResults) {
      for (const item of dexState.assetPositions ?? []) {
        const coin = item.position?.coin;
        if (!coin) continue;
        const szi = Number(item.position.szi ?? 0);
        const entryPx = Number(item.position.entryPx ?? 0);
        if (!Number.isFinite(szi) || !Number.isFinite(entryPx)) {
          throw new Error(`账户持仓数据异常: ${coin}`);
        }
        if (Math.abs(szi) < 1e-10) positions.delete(coin);
        else positions.set(coin, { szi, entryPx });
      }
    }
    return positions;
  }

  public async emergencyCloseAll(): Promise<void> {
    if (!this.masterAddress) throw new Error('未配置主钱包地址，无法执行全平操作');
    if (this.emergencyClosing) throw new Error('紧急全平正在执行，请勿重复触发');
    if (this.statePersistenceFault) throw new Error('状态文件异常，无法安全持久化紧急订单');

    this.emergencyClosing = true;
    this.state.globalManualPause = true;
    this.state.globalPauseReason = '紧急全平执行中';
    if (!this.saveState()) {
      this.emergencyClosing = false;
      throw new Error('无法持久化紧急全平暂停状态，未发送订单');
    }
    this.logMsg('[紧急] 手动触发一键全平所有仓位');

    try {
      while (this.isFlushing || this.isRecoveringOrders) {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      await this.recoverInFlightOrders();
      if (Object.keys(this.state.inFlightOrders).length > 0) {
        throw new Error('存在尚未确认的旧订单，紧急全平暂不提交新订单；请先核实旧订单状态');
      }
      this.fillBuffer.clear();

      if (this.dryRun) {
        for (const a of Object.keys(LEADERS)) {
          this.state.virtualPos[a] = {};
          this.state.pendingDelta[a] = {};
        }
        this.saveState();
        await this.refreshMySnapshot(false);
        this.state.globalPauseReason = '模拟全平完成（未发送实盘单）';
        this.saveState();
        this.logMsg('[模拟全平] DRY_RUN 模式下已清空模拟账本，未发送实盘单');
        return;
      }

      const initialPositions = await this.getAccountPositionsStrict();
      for (const [coin, position] of initialPositions.entries()) {
        if (Math.abs(position.szi) < 1e-9) continue;
        const { sz, supported } = this.floorSizeChecked(coin, Math.abs(position.szi));
        if (!supported || sz <= 0) throw new Error(`无法获取 ${coin} 精度，紧急平仓停止且保持暂停`);

        const key = `emergency::${coin}`;
        const intent: PersistedInFlightOrder = {
          leader: L15_ADDR,
          coin,
          cloid: `0x${randomBytes(16).toString('hex')}`,
          isBuy: position.szi < 0,
          requestedSz: sz,
          baseVirtual: position.szi,
          targetDelta: -position.szi,
          refPx: position.entryPx,
          allowReduceClose: true,
          isIncreasingRisk: false,
          fillTids: [],
          createdAt: Date.now(),
          emergency: true,
        };
        this.state.inFlightOrders[key] = intent;
        if (!this.saveState()) {
          delete this.state.inFlightOrders[key];
          throw new Error(`无法持久化 ${coin} 紧急平仓订单意图，未发送该订单`);
        }

        const filled = await this.executeTrade(
          coin, intent.isBuy, sz, position.entryPx, true, intent.cloid
        );
        if (filled === null) {
          this.state.globalPauseReason = `紧急全平订单结果未知: ${coin}`;
          this.saveState();
          throw new Error(`${coin} 平仓回执未知，已保留订单意图并停止后续执行`);
        }

        delete this.state.inFlightOrders[key];
        if (filled + 1e-8 < sz) {
          this.logMsg(`[紧急] ${coin} 部分成交 ${filled}/${sz}，将在链上复核后决定是否继续`);
        }
        if (!this.saveState()) throw new Error(`${coin} 平仓回执已取得，但账本写入失败；系统保持暂停`);
      }

      const residual = await this.getAccountPositionsStrict();
      if (residual.size > 0) {
        const details = Array.from(residual.entries())
          .map(([coin, position]) => `${coin}=${position.szi}`)
          .join(', ');
        this.state.globalManualPause = true;
        this.state.globalPauseReason = '紧急全平未完全确认：仍有残余链上仓位';
        this.saveState();
        throw new Error(`未能确认全部平仓，剩余仓位: ${details}；系统保持暂停`);
      }

      if (Object.keys(this.state.inFlightOrders).length > 0) {
        this.state.globalManualPause = true;
        this.state.globalPauseReason = '紧急全平仍存在未确认订单';
        this.saveState();
        throw new Error('仍存在未确认订单，不能清空虚拟账本');
      }

      for (const a of Object.keys(LEADERS)) {
        this.state.virtualPos[a] = {};
        this.state.pendingDelta[a] = {};
      }
      this.state.globalManualPause = true;
      this.state.globalPauseReason = '紧急全平已确认，等待人工复核后再恢复跟单';
      if (!this.saveState()) throw new Error('链上仓位已归零，但账本落盘失败；系统保持暂停');
      this.logMsg('[紧急] 所有合约市场链上仓位已确认归零；虚拟账本已清空，系统保持全局暂停');
    } finally {
      this.emergencyClosing = false;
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
        else if (!this.restBackfillHealthy) reason = 'REST 成交补单待确认';
        else if (!this.accountSnapshotComplete) reason = '账户风险快照不完整';
        else reason = this.leaderPauseReason[addr] || '风控触发';
      }
      return {
        address: addr,
        name: cfg.name,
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
      restBackfillHealthy: this.restBackfillHealthy,
      accountSnapshotComplete: this.accountSnapshotComplete,
      pendingFillCount: Object.values(this.state.pendingFills).reduce((sum, fills) => sum + fills.length, 0),
      inFlightOrderCount: Object.keys(this.state.inFlightOrders).length,
      maxLeverage: ENGINE_CONSTANTS.MAX_ACCOUNT_LEVERAGE,
      opens1h,
      maxOpens1h: ENGINE_CONSTANTS.MAX_OPENS_PER_HOUR,
      notifyEnabled: this.hasNotifyConfigured(),
      notifyChannels: {
        telegram: Boolean(this.tgBotToken && this.tgChatId),
        webhook: Boolean(this.notifyWebhookUrl),
      },
      lastRestPollTime: lastRestPollStr,
      engineHeartbeat: '正常运行 (2s 批处理 / 12s 巡检)',
      uptime,
      account: this.accountSnapshot,
      leaders,
      logs: [...this.recentLogs],
    };
  }
}
