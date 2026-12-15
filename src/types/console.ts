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
  restBackfillHealthy: boolean;
  accountSnapshotComplete: boolean;
  pendingFillCount: number;
  inFlightOrderCount: number;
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
