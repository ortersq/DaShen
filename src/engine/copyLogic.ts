export interface LeaderConfig {
  address: string;
  name: string;
  triWeight: number;
  dualWeight: number;
  initEquity: number;
}

export const A_ADDR = '0x2312171890250347dbf1b082bdf7950504909e92';
export const B_ADDR = '0x7f1e97d8eb3ddb8659cb59d611becc438f89b7a2';
export const C_ADDR = '0xd46979f07f5d1e86ae2dcc5e6e0f3af5fe270471';

// Backwards compatibility alias
export const L15_ADDR = C_ADDR;
export const L7_ADDR = '0xf04ac903c91a028c9a6de6dcb86875920f02206c';

export const LEADERS: Record<string, LeaderConfig> = {
  [A_ADDR]: {
    address: A_ADDR,
    name: 'A_2312_3.3年均衡王',
    triWeight: 0.35,
    dualWeight: 0.55,
    initEquity: 693337.0,
  },
  [B_ADDR]: {
    address: B_ADDR,
    name: 'B_7f1e_宏观偏空核',
    triWeight: 0.35,
    dualWeight: 0.45,
    initEquity: 865730.0,
  },
  [C_ADDR]: {
    address: C_ADDR,
    name: 'C_15_震荡常青补丁',
    triWeight: 0.3,
    dualWeight: 0.0,
    initEquity: 126898.0,
  },
};

export const ENGINE_CONSTANTS = {
  ENTER_DUAL_EQUITY: 550.0,
  EXIT_DUAL_EQUITY: 450.0,
  ENTER_TRI_EQUITY: 850.0,
  EXIT_TRI_EQUITY: 750.0,
  FOLLOW_XYZ: false,
  MAX_ORDER_LEVERAGE: 10,
  MAX_ACCOUNT_LEVERAGE: 11.0,
  LEADER_MIN_EQUITY: 30000.0,
  MAX_RATIO_MULT: 1.5,
  PAUSE_ON_BIG_DEPOSIT: true,
  MAX_OPENS_PER_HOUR: 15,
  MAX_SINGLE_ORDER_MULT: 4.0,
  BATCH_WINDOW_SEC: 0.5,
  DEBOUNCE_IDLE_SEC: 1.5,
  MAX_BATCH_WINDOW_SEC: 4.0,
  MAX_VWAP_DEVIATION: 0.012,
  REST_POLL_SEC: 12.0,
  MAX_RESTART_BACKFILL_MS: 900000,
  MIN_ORDER_USD: 10.5,
  SLIPPAGE: 0.01,
};

export interface FillEvent {
  tid: string | number;
  time: number;
  coin: string;
  px: string | number;
  sz: string | number;
  side: 'B' | 'A' | string;
  dir: string;
  startPosition?: string | number;
}

export interface LedgerUpdateEvent {
  delta?: {
    type?: string;
    usdc?: string | number;
    amount?: string | number;
    token?: string;
    user?: string;
    destination?: string;
  };
}

export interface AutoWeightsResult {
  liveWeights: Record<string, number>;
  onlyReduce: Record<string, boolean>;
  tier: 1 | 2 | 3;
  wasDual: boolean;
  autoModeDesc: string;
  changed: boolean;
}

export function determineAutoWeights(
  myEq: number,
  params: {
    virtualPos: Record<string, Record<string, number>>;
    pendingDelta: Record<string, Record<string, number>>;
    tier?: number;
    prevTier?: number;
    prevWasDual?: boolean;
    prevOnlyReduce?: Record<string, boolean>;
  }
): AutoWeightsResult {
  const hasRealPos = (addr: string): boolean => {
    const vp = params.virtualPos[addr] || {};
    return Object.values(vp).some((v) => Math.abs(v) > 1e-8);
  };

  const prevTier: 1 | 2 | 3 =
    (params.prevTier as 1 | 2 | 3) ||
    (params.tier as 1 | 2 | 3) ||
    (params.prevWasDual ? 2 : 1);

  const liveWeights: Record<string, number> = {};
  const onlyReduce: Record<string, boolean> = {};
  let targetTier: 1 | 2 | 3 = prevTier;
  let autoModeDesc = '';
  let changed = false;

  if (myEq < 50.0) {
    for (const [a, cfg] of Object.entries(LEADERS)) {
      if (hasRealPos(a)) {
        liveWeights[a] = cfg.triWeight > 0 ? cfg.triWeight : cfg.dualWeight;
        onlyReduce[a] = true;
      } else {
        liveWeights[a] = 0.0;
        onlyReduce[a] = false;
        if (params.pendingDelta[a] && Object.keys(params.pendingDelta[a]).length > 0) {
          changed = true;
        }
      }
    }
    autoModeDesc = `⚠️ 余额 $${myEq.toFixed(1)} 过低(或未充USDC)，待机/收尾中`;
  } else {
    if (
      myEq >= ENGINE_CONSTANTS.ENTER_TRI_EQUITY ||
      (prevTier === 3 && myEq >= ENGINE_CONSTANTS.EXIT_TRI_EQUITY)
    ) {
      targetTier = 3;
    } else if (
      myEq >= ENGINE_CONSTANTS.ENTER_DUAL_EQUITY ||
      (prevTier >= 2 && myEq >= ENGINE_CONSTANTS.EXIT_DUAL_EQUITY)
    ) {
      targetTier = 2;
    } else {
      targetTier = 1;
    }

    if (targetTier === 3) {
      for (const [a, cfg] of Object.entries(LEADERS)) {
        liveWeights[a] = cfg.triWeight;
        onlyReduce[a] = false;
      }
      autoModeDesc = `自动三核 (余额 $${Math.round(myEq).toLocaleString('en-US')}，35%A + 35%B + 30%C)`;
    } else if (targetTier === 2) {
      for (const [a, cfg] of Object.entries(LEADERS)) {
        if (cfg.dualWeight > 0) {
          liveWeights[a] = cfg.dualWeight;
          onlyReduce[a] = false;
        } else if (hasRealPos(a)) {
          liveWeights[a] = cfg.triWeight;
          onlyReduce[a] = true;
        } else {
          liveWeights[a] = 0.0;
          onlyReduce[a] = false;
          if (params.pendingDelta[a] && Object.keys(params.pendingDelta[a]).length > 0) {
            changed = true;
          }
        }
      }
      const cClosing = onlyReduce[C_ADDR] ? ', C收尾中' : '';
      autoModeDesc = `自动双核 (余额 $${Math.round(myEq).toLocaleString('en-US')}，55%A + 45%B${cClosing})`;
    } else {
      const closingNames: string[] = [];
      for (const [a, cfg] of Object.entries(LEADERS)) {
        if (a === A_ADDR) {
          liveWeights[a] = 1.0;
          onlyReduce[a] = false;
        } else if (hasRealPos(a)) {
          liveWeights[a] = cfg.dualWeight > 0 ? cfg.dualWeight : cfg.triWeight;
          onlyReduce[a] = true;
          closingNames.push(cfg.name.slice(0, 1));
        } else {
          liveWeights[a] = 0.0;
          onlyReduce[a] = false;
          if (params.pendingDelta[a] && Object.keys(params.pendingDelta[a]).length > 0) {
            changed = true;
          }
        }
      }
      const tailStr = closingNames.length > 0 ? ` (${closingNames.join('/')}收尾中)` : '';
      autoModeDesc = `自动单核 (余额 $${Math.round(myEq).toLocaleString('en-US')}，100% 专注 A_0x2312)${tailStr}`;
    }

    if (prevTier !== targetTier) {
      changed = true;
    }
  }

  if (params.prevOnlyReduce) {
    for (const a of Object.keys(LEADERS)) {
      if (params.prevOnlyReduce[a] !== onlyReduce[a]) {
        changed = true;
      }
    }
  }

  return {
    liveWeights,
    onlyReduce,
    tier: targetTier,
    wasDual: targetTier >= 2,
    autoModeDesc,
    changed,
  };
}

export function computeSafeLeaderRatio(
  myEq: number,
  weight: number,
  liveLeaderEq: number,
  initLeaderEq: number,
  maxRatioMult = ENGINE_CONSTANTS.MAX_RATIO_MULT
): number {
  if (myEq <= 0 || weight <= 0) return 0;
  const safeLeaderEq = Math.max(liveLeaderEq, initLeaderEq / maxRatioMult);
  if (safeLeaderEq <= 0) return 0;
  return (myEq * weight) / safeLeaderEq;
}

export function compute24hNetInflow(events: LedgerUpdateEvent[], leaderAddr: string): number {
  const target = leaderAddr.toLowerCase();
  let netInflow = 0;
  for (const ev of events) {
    const d = ev.delta ?? {};
    const tp = d.type ?? '';
    if (tp === 'deposit') {
      netInflow += Number(d.usdc ?? 0);
    } else if (tp === 'withdraw') {
      netInflow -= Number(d.usdc ?? 0);
    } else if (
      (tp === 'send' || tp === 'internalTransfer') &&
      new Set(['USDC', 'USDH', 'USDT0']).has(d.token ?? 'USDC')
    ) {
      const src = String(d.user ?? '').toLowerCase();
      const dst = String(d.destination ?? '').toLowerCase();
      const amt = Number(d.usdc ?? d.amount ?? 0);
      if (dst === target && src !== target) {
        netInflow += amt;
      } else if (src === target && dst !== target) {
        netInflow -= amt;
      }
    }
  }
  return netInflow;
}

export function sortFillsChronologically<T extends Pick<FillEvent, 'time' | 'tid'>>(fills: T[]): T[] {
  return [...fills].sort((a, b) => {
    const dt = Number(a.time || 0) - Number(b.time || 0);
    if (dt !== 0) return dt;
    const tidA = Number(a.tid || 0);
    const tidB = Number(b.tid || 0);
    if (!Number.isNaN(tidA) && !Number.isNaN(tidB)) {
      return tidA - tidB;
    }
    return String(a.tid || '').localeCompare(String(b.tid || ''));
  });
}

export interface BatchAggregationInput {
  fills: FillEvent[];
  ratio: number;
  curV: number;
  pend: number;
  blocked: boolean;
}

export interface BatchAggregationResult {
  sortedFills: FillEvent[];
  lastPx: number;
  vwapPx: number;
  cleanedPend: number;
  pendWasCleaned: boolean;
  hasClose: boolean;
  batchOpenDelta: number;
  batchCloseDelta: number;
  totalNewDelta: number;
  skippedPureOpenWhenBlocked: boolean;
}

export function aggregateBatchFills(input: BatchAggregationInput): BatchAggregationResult {
  const sortedFills = sortFillsChronologically(input.fills);
  let totalSzInBatch = 0;
  let totalUsdInBatch = 0;
  let lastPx = 0;
  for (const f of sortedFills) {
    const p = Number(f.px || 0);
    const s = Number(f.sz || 0);
    if (p > 0 && s > 0) {
      totalSzInBatch += s;
      totalUsdInBatch += p * s;
      lastPx = p;
    } else if (p > 0) {
      lastPx = p;
    }
  }
  const vwapPx = totalSzInBatch > 0 ? totalUsdInBatch / totalSzInBatch : lastPx;

  // v6.3 Fix #2: clear stale same-direction pending_delta BEFORE computing batch_close_delta
  let cleanedPend = input.pend;
  let pendWasCleaned = false;
  if (input.blocked && ((input.curV === 0 && Math.abs(cleanedPend) > 0) || input.curV * cleanedPend > 0)) {
    cleanedPend = 0;
    pendWasCleaned = true;
  }

  let hasClose = false;
  let batchOpenDelta = 0;
  let batchCloseDelta = 0;

  for (const f of sortedFills) {
    const sz = Number(f.sz || 0);
    const side = f.side || '';
    const direction = f.dir || '';
    const sDelta = side === 'B' ? sz * input.ratio : -(sz * input.ratio);

    if (direction.includes('Open')) {
      batchOpenDelta += sDelta;
    } else if (direction.includes('Close')) {
      hasClose = true;
      const avail = input.curV + cleanedPend + batchOpenDelta + batchCloseDelta;
      if (direction.includes('Close Long') && avail > 0) {
        batchCloseDelta += Math.max(sDelta, -avail);
      } else if (direction.includes('Close Short') && avail < 0) {
        batchCloseDelta += Math.min(sDelta, -avail);
      }
    } else if (direction.includes('>')) {
      hasClose = true;
      const startPos = Math.abs(Number(f.startPosition || 0));
      const openPart = Math.max(sz - startPos, 0);
      const avail = input.curV + cleanedPend + batchOpenDelta + batchCloseDelta;
      if (direction.includes('Long > Short')) {
        if (avail > 0) {
          batchCloseDelta += Math.max(-(startPos * input.ratio), -avail);
        }
        batchOpenDelta -= openPart * input.ratio;
      } else {
        if (avail < 0) {
          batchCloseDelta += Math.min(startPos * input.ratio, -avail);
        }
        batchOpenDelta += openPart * input.ratio;
      }
    }
  }

  let skippedPureOpenWhenBlocked = false;
  if (input.blocked && Math.abs(batchOpenDelta) > 1e-9) {
    if (Math.abs(batchCloseDelta) < 1e-9) {
      skippedPureOpenWhenBlocked = true;
    }
    batchOpenDelta = 0;
  }

  return {
    sortedFills,
    lastPx,
    vwapPx,
    cleanedPend,
    pendWasCleaned,
    hasClose,
    batchOpenDelta,
    batchCloseDelta,
    totalNewDelta: batchOpenDelta + batchCloseDelta,
    skippedPureOpenWhenBlocked,
  };
}

export function floorSize(rawSize: number, szDecimals: number): number {
  const factor = 10 ** szDecimals;
  return Math.floor(Math.abs(rawSize) * factor) / factor;
}

export function roundHlPrice(rawPx: number, szDecimals = 2): number {
  const maxDec = Math.max(6 - szDecimals, 0);
  const sig = Number(rawPx.toPrecision(5));
  const factor = 10 ** maxDec;
  return Math.round(sig * factor) / factor;
}

export function shouldAdvanceRestPoll(pollOutcomes: boolean[]): boolean {
  return pollOutcomes.length > 0 && pollOutcomes.every(Boolean);
}

export function buildBarkNotifyUrl(baseUrl: string, title: string, body: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}/${encodeURIComponent(title)}/${encodeURIComponent(body)}`;
}
