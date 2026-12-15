export interface LeaderConfig {
  address: string;
  name: string;
  dualWeight: number;
  initEquity: number;
}

export const L15_ADDR = '0xd46979f07f5d1e86ae2dcc5e6e0f3af5fe270471';
export const L7_ADDR = '0xf04ac903c91a028c9a6de6dcb86875920f02206c';

export const LEADERS: Record<string, LeaderConfig> = {
  [L15_ADDR]: {
    address: L15_ADDR,
    name: '15_加密全Taker常青树',
    dualWeight: 0.7,
    initEquity: 121502.0,
  },
  [L7_ADDR]: {
    address: L7_ADDR,
    name: '7_美股7连胜蜕变猎手',
    dualWeight: 0.3,
    initEquity: 72895.0,
  },
};

export const ENGINE_CONSTANTS = {
  ENTER_DUAL_EQUITY: 600.0,
  EXIT_DUAL_EQUITY: 500.0,
  MAX_ORDER_LEVERAGE: 10,
  MAX_ACCOUNT_LEVERAGE: 11.0,
  LEADER_MIN_EQUITY: 30000.0,
  MAX_RATIO_MULT: 1.5,
  PAUSE_ON_BIG_DEPOSIT: true,
  MAX_OPENS_PER_HOUR: 20,
  MAX_SINGLE_ORDER_MULT: 4.0,
  BATCH_WINDOW_SEC: 2.0,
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
  wasDual: boolean;
  autoModeDesc: string;
  changed: boolean;
}

export function determineAutoWeights(
  myEq: number,
  params: {
    virtualPos: Record<string, Record<string, number>>;
    pendingDelta: Record<string, Record<string, number>>;
    prevWasDual: boolean;
    prevOnlyReduce: Record<string, boolean>;
  }
): AutoWeightsResult {
  const l7Vp = params.virtualPos[L7_ADDR] ?? {};
  const l7Pd = params.pendingDelta[L7_ADDR] ?? {};
  const l7HasPos =
    Object.values(l7Vp).some((v) => Math.abs(v) > 1e-8) ||
    Object.values(l7Pd).some((v) => Math.abs(v) > 1e-8);

  if (myEq < 50.0) {
    return {
      liveWeights: { [L15_ADDR]: 0.0, [L7_ADDR]: 0.0 },
      onlyReduce: { [L15_ADDR]: false, [L7_ADDR]: false },
      wasDual: params.prevWasDual,
      autoModeDesc: `余额 $${myEq.toFixed(1)} 过低(或未充USDC)，待机中`,
      changed: false,
    };
  }

  const wantDual =
    myEq >= ENGINE_CONSTANTS.ENTER_DUAL_EQUITY ||
    (params.prevWasDual && myEq >= ENGINE_CONSTANTS.EXIT_DUAL_EQUITY);

  const liveWeights: Record<string, number> = { [L15_ADDR]: 0, [L7_ADDR]: 0 };
  const onlyReduce: Record<string, boolean> = { [L15_ADDR]: false, [L7_ADDR]: false };
  let wasDual = params.prevWasDual;
  let autoModeDesc = '';

  if (!wantDual) {
    liveWeights[L15_ADDR] = 1.0;
    onlyReduce[L15_ADDR] = false;
    wasDual = false;
    if (l7HasPos) {
      liveWeights[L7_ADDR] = LEADERS[L7_ADDR].dualWeight;
      onlyReduce[L7_ADDR] = true;
      autoModeDesc = '双核收尾中 (#7仅平不开，平完后自动切100%单核)';
    } else {
      liveWeights[L7_ADDR] = 0.0;
      onlyReduce[L7_ADDR] = false;
      autoModeDesc = `自动单核 (余额 $${Math.round(myEq).toLocaleString('en-US')}，100% 专注 #15)`;
    }
  } else {
    liveWeights[L15_ADDR] = LEADERS[L15_ADDR].dualWeight;
    liveWeights[L7_ADDR] = LEADERS[L7_ADDR].dualWeight;
    onlyReduce[L15_ADDR] = false;
    onlyReduce[L7_ADDR] = false;
    wasDual = true;
    autoModeDesc = `自动双核 (余额 $${Math.round(myEq).toLocaleString('en-US')}，70% #15 + 30% #7)`;
  }

  const changed =
    Boolean(params.prevOnlyReduce[L7_ADDR]) !== onlyReduce[L7_ADDR] ||
    Boolean(params.prevOnlyReduce[L15_ADDR]) !== onlyReduce[L15_ADDR] ||
    params.prevWasDual !== wasDual;

  return { liveWeights, onlyReduce, wasDual, autoModeDesc, changed };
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
  let lastPx = 0;
  for (let i = sortedFills.length - 1; i >= 0; i--) {
    const p = Number(sortedFills[i].px || 0);
    if (p > 0) {
      lastPx = p;
      break;
    }
  }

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

export function buildLeaderFillKey(leader: string, tid: string | number): string {
  return `${leader.toLowerCase()}::${String(tid)}`;
}

export function restPollStartTime(previousPollMs: number, nowMs: number, overlapMs = 120000): number {
  if (!Number.isFinite(previousPollMs) || previousPollMs <= 0 || nowMs < previousPollMs) {
    return nowMs;
  }
  return Math.max(0, previousPollMs - overlapMs);
}

export function calculateFilledSizeFromOrderStatus(
  requestedSz: number,
  lifecycle: string,
  originalSz?: string | number | null,
  remainingSz?: string | number | null
): number | null {
  if (!Number.isFinite(requestedSz) || requestedSz < 0) return null;
  if (lifecycle === 'open' || lifecycle === 'triggered') return null;
  if (lifecycle === 'filled') return requestedSz;

  const terminalCancel =
    lifecycle === 'canceled' ||
    lifecycle === 'rejected' ||
    lifecycle === 'internalCancel' ||
    lifecycle.endsWith('Canceled') ||
    lifecycle.endsWith('Rejected');
  if (!terminalCancel) return null;

  const original = Number(originalSz ?? requestedSz);
  const remaining = Number(remainingSz);
  if (
    !Number.isFinite(original) ||
    !Number.isFinite(remaining) ||
    original < 0 ||
    remaining < 0 ||
    remaining > original + 1e-8
  ) {
    return null;
  }
  return Math.max(0, Math.min(requestedSz, original - remaining));
}

export function shouldAdvanceRestPoll(pollOutcomes: boolean[]): boolean {
  return pollOutcomes.length > 0 && pollOutcomes.every(Boolean);
}

export function buildBarkNotifyUrl(baseUrl: string, title: string, body: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '')}/${encodeURIComponent(title)}/${encodeURIComponent(body)}`;
}
