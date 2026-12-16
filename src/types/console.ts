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
  triWeight?: number;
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

export interface ConsoleStatus {
  keyMode: KeyMode;
  hasMasterAddress: boolean;
  hasAgentPrivateKey: boolean;
  masterAddressMasked: string;
  masterAddress: string;
  dryRun: boolean;
  followXyz: boolean;
  wsConnected: boolean;
  abstractionMode: string;
  autoModeDesc: string;
  globalPause: boolean;
  globalPauseReason: string;
  maxLeverage: number;
  opens1h: number;
  maxOpens1h: number;
  notifyEnabled: boolean;
  notifyChannels: {
    telegram: boolean;
    webhook: boolean;
  };
  lastRestPollTime: string;
  engineHeartbeat: string;
  uptime: string;
  account: AccountSnapshot;
  leaders: LeaderSnapshot[];
  logs: string[];
}

export interface AuthStatus {
  authConfigured: boolean;
  hasEnvPassword: boolean;
}

export interface DetailedTradeFill {
  leaderAddress: string;
  leaderName: string;
  coin: string;
  isXyz: boolean;
  side: 'B' | 'A';
  sideLabel: '买入' | '卖出';
  dir: string;
  action: '开多' | '平多' | '开空' | '平空' | '其他';
  px: number;
  sz: number;
  notional: number;
  time: number;
  timeStr: string;
  relativeTime: string;
  startPosition: number;
  endPosition: number;
  closedPnl: number;
  hasPnl: boolean;
  fee: number;
  feeToken: string;
  feeRateBps: number;
  crossed: boolean; // true = Taker, false = Maker
  oid: number;
  tid: number | string;
  hash: string;
  twapId: number | null;
  explorerUrl: string;
}

export interface LeaderTradesSummary {
  leaderAddress: string;
  leaderName: string;
  totalTrades: number;
  totalVolume: number;
  totalClosedPnl: number;
  winTrades: number;
  lossTrades: number;
  breakevenTrades: number;
  closingTrades: number;
  winRate: number; // 0-100 percentage
  totalFees: number;
  takerCount: number;
  makerCount: number;
  takerRatio: number; // 0-100 percentage
  topCoins: { coin: string; count: number; volume: number; pnl: number }[];
  firstTradeTime: number | null;
  lastTradeTime: number | null;
}

export interface DetailedTradesResponse {
  ok: boolean;
  days: number;
  cachedAt: number;
  cachedAtStr: string;
  summaryAll: LeaderTradesSummary;
  summaries: Record<string, LeaderTradesSummary>;
  trades: DetailedTradeFill[];
  error?: string;
}
import {
  type Leader1yStats,
  type AlignedTimelineRow,
  type SimulatedPortfolioPoint,
} from '../engine/performanceCurve';

export interface LeaderPerformance1yResponse {
  ok: boolean;
  cachedAt: number;
  cachedAtStr: string;
  startMs: number;
  endMs: number;
  leaders: Leader1yStats[];
  timeline: AlignedTimelineRow[];
  error?: string;
}
