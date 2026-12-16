import test from 'node:test';
import assert from 'node:assert/strict';
import {
  A_ADDR,
  B_ADDR,
  C_ADDR,
  E_ADDR,
  ENGINE_CONSTANTS,
  L15_ADDR,
  aggregateBatchFills,
  buildBarkNotifyUrl,
  checkAndRecordOpenWave,
  compute24hNetInflow,
  computeSafeLeaderRatio,
  determineAutoWeights,
  floorSize,
  getWithdrawalMilestoneState,
  isTradablePerpCoin,
  makeFillDedupKey,
  planFullCloseOnLeaderFlat,
  prioritizeBatchesForFlush,
  roundHlPrice,
  shouldAdvanceRestPoll,
  sortFillsChronologically,
} from './copyLogic';

test('determineAutoWeights implements 3-tier hysteresis for 2,000 U 4-Core Fleet (30% A + 25% B + 25% C + 20% E) and FOLLOW_XYZ=true', () => {
  assert.equal(ENGINE_CONSTANTS.FOLLOW_XYZ, true);

  const emptyState = {
    virtualPos: { [A_ADDR]: {}, [B_ADDR]: {}, [E_ADDR]: {}, [C_ADDR]: {} },
    pendingDelta: { [A_ADDR]: {}, [B_ADDR]: {}, [E_ADDR]: {}, [C_ADDR]: {} },
    prevTier: 1,
    prevOnlyReduce: { [A_ADDR]: false, [B_ADDR]: false, [E_ADDR]: false, [C_ADDR]: false },
  };

  // Below $50 with no virtualPos -> all 0
  const low = determineAutoWeights(32, emptyState);
  assert.equal(low.liveWeights[A_ADDR], 0);
  assert.equal(low.liveWeights[B_ADDR], 0);
  assert.equal(low.liveWeights[E_ADDR], 0);
  assert.equal(low.liveWeights[C_ADDR], 0);

  // $50 ~ $499 -> Tier 1 (100% A anchor)
  const tier1 = determineAutoWeights(300, emptyState);
  assert.equal(tier1.tier, 1);
  assert.equal(tier1.liveWeights[A_ADDR], 1.0);
  assert.equal(tier1.liveWeights[B_ADDR], 0);
  assert.equal(tier1.liveWeights[E_ADDR], 0);
  assert.equal(tier1.liveWeights[C_ADDR], 0);

  // $500 ~ $1199 -> Tier 2 (33% A + 34% B + 33% C)
  const tier2 = determineAutoWeights(700, emptyState);
  assert.equal(tier2.tier, 2);
  assert.equal(tier2.liveWeights[A_ADDR], 0.33);
  assert.equal(tier2.liveWeights[B_ADDR], 0.34);
  assert.equal(tier2.liveWeights[C_ADDR], 0.33);
  assert.equal(tier2.liveWeights[E_ADDR], 0);

  // >= $1200 (e.g. $2,000) -> Tier 3 (30% A + 25% B + 25% C + 20% E)
  const tier3 = determineAutoWeights(2000, emptyState);
  assert.equal(tier3.tier, 3);
  assert.equal(tier3.liveWeights[A_ADDR], 0.30);
  assert.equal(tier3.liveWeights[B_ADDR], 0.25);
  assert.equal(tier3.liveWeights[C_ADDR], 0.25);
  assert.equal(tier3.liveWeights[E_ADDR], 0.20);

  // Hysteresis: staying in Tier 3 at $1050 (>= EXIT_MULTI_EQUITY 1000)
  const stayTier3 = determineAutoWeights(1050, { ...emptyState, prevTier: 3 });
  assert.equal(stayTier3.tier, 3);
  assert.equal(stayTier3.liveWeights[E_ADDR], 0.20);

  // Dropping below $1000 from Tier 3 with virtualPos on E -> Tier 2 + E onlyReduce
  const dropToTier2WithPos = determineAutoWeights(980, {
    virtualPos: { [A_ADDR]: {}, [B_ADDR]: {}, [E_ADDR]: { 'xyz:NVDA': 0.1 }, [C_ADDR]: {} },
    pendingDelta: { [A_ADDR]: {}, [B_ADDR]: {}, [E_ADDR]: {}, [C_ADDR]: {} },
    prevTier: 3,
    prevOnlyReduce: { [A_ADDR]: false, [B_ADDR]: false, [E_ADDR]: false, [C_ADDR]: false },
  });
  assert.equal(dropToTier2WithPos.tier, 2);
  assert.equal(dropToTier2WithPos.onlyReduce[E_ADDR], true);
  assert.equal(dropToTier2WithPos.liveWeights[E_ADDR], 0.20);

  // Dropping below $1000 with ONLY pendingDelta on E -> E clears pendingDelta without onlyReduce lock
  const dropToTier2DustOnly = determineAutoWeights(980, {
    virtualPos: { [A_ADDR]: {}, [B_ADDR]: {}, [E_ADDR]: {}, [C_ADDR]: {} },
    pendingDelta: { [A_ADDR]: {}, [B_ADDR]: {}, [E_ADDR]: { 'xyz:NVDA': 0.0001 }, [C_ADDR]: {} },
    prevTier: 3,
    prevOnlyReduce: { [A_ADDR]: false, [B_ADDR]: false, [E_ADDR]: false, [C_ADDR]: false },
  });
  assert.equal(dropToTier2DustOnly.tier, 2);
  assert.equal(dropToTier2DustOnly.onlyReduce[E_ADDR], false);
  assert.equal(dropToTier2DustOnly.liveWeights[E_ADDR], 0);

  // Hysteresis: staying in Tier 2 at $470 (>= EXIT_DUAL_EQUITY 450)
  const stayTier2 = determineAutoWeights(470, { ...emptyState, prevTier: 2 });
  assert.equal(stayTier2.tier, 2);
});

test('getWithdrawalMilestoneState tracks 2000U -> 3000U ($1000 out) -> 4000U ($1000 out) stages', () => {
  assert.equal(getWithdrawalMilestoneState(null).stage, 'unconfigured');
  assert.equal(getWithdrawalMilestoneState(2000).stage, 'building');
  assert.equal(getWithdrawalMilestoneState(2000).recommendedWithdrawUsd, 0);

  const s1 = getWithdrawalMilestoneState(3000);
  assert.equal(s1.stage, 'stage1_ready');
  assert.equal(s1.recommendedWithdrawUsd, 1000);

  const s2 = getWithdrawalMilestoneState(4000);
  assert.equal(s2.stage, 'stage2_ready');
  assert.equal(s2.recommendedWithdrawUsd, 1000);
});

test('computeSafeLeaderRatio caps denominator drop at initEquity / 1.5', () => {
  const ratioNormal = computeSafeLeaderRatio(1500, 0.4, 836678, 836678);
  assert.ok(Math.abs(ratioNormal - 600 / 836678) < 1e-12);

  // Leader withdraws heavily down to $40k -> floored at 122137 / 1.5
  const ratioFloored = computeSafeLeaderRatio(1500, 0.2, 40000, 122137);
  assert.ok(Math.abs(ratioFloored - 300 / (122137 / 1.5)) < 1e-12);
});

test('compute24hNetInflow tracks deposits, withdrawals, and external transfers', () => {
  const inflow = compute24hNetInflow(
    [
      { delta: { type: 'deposit', usdc: '5000' } },
      { delta: { type: 'withdraw', usdc: '1000' } },
      { delta: { type: 'send', token: 'USDC', user: '0xabc', destination: L15_ADDR, amount: '2000' } },
      { delta: { type: 'internalTransfer', token: 'USDC', user: L15_ADDR, destination: '0xdef', usdc: '500' } },
    ],
    L15_ADDR
  );
  assert.equal(inflow, 5500);
});

test('v6.3 Fix #3: sortFillsChronologically prevents out-of-order WS+REST fills', () => {
  const unsorted = [
    { time: 1002, tid: 20, coin: 'ETH', px: 3000, sz: 1, side: 'A', dir: 'Close Long' },
    { time: 1001, tid: 12, coin: 'ETH', px: 2990, sz: 0.5, side: 'B', dir: 'Open Long' },
    { time: 1001, tid: 10, coin: 'ETH', px: 2985, sz: 0.5, side: 'B', dir: 'Open Long' },
  ];
  const sorted = sortFillsChronologically(unsorted);
  assert.deepEqual(
    sorted.map((f) => f.tid),
    [10, 12, 20]
  );
});

test('v6.3 Fix #2 & v8.0 VWAP: aggregateBatchFills clears stale pendingDelta and computes vwapPx', () => {
  const res = aggregateBatchFills({
    fills: [
      { time: 2000, tid: 1, coin: 'BTC', px: 90000, sz: 100, side: 'A', dir: 'Close Long' },
      { time: 2001, tid: 2, coin: 'BTC', px: 90300, sz: 100, side: 'A', dir: 'Close Long' },
    ],
    ratio: 0.01,
    curV: 1.0,
    pend: 0.2,
    blocked: true,
  });
  assert.equal(res.pendWasCleaned, true);
  assert.equal(res.cleanedPend, 0);
  // Close delta must cap at -curV (-1.0), NOT -(curV + pend) (-1.2)
  assert.equal(res.batchCloseDelta, -1.0);
  assert.equal(res.totalNewDelta, -1.0);
  assert.equal(res.vwapPx, 90150);
  assert.equal(res.lastPx, 90300);
});

test('aggregateBatchFills handles Long > Short reversal accurately', () => {
  const res = aggregateBatchFills({
    fills: [
      {
        time: 3000,
        tid: 5,
        coin: 'SOL',
        px: 200,
        sz: 100,
        side: 'A',
        dir: 'Long > Short',
        startPosition: 40,
      },
    ],
    ratio: 0.05,
    curV: 2.0,
    pend: 0,
    blocked: false,
  });
  // startPosition 40 * 0.05 = 2.0 close; remaining 60 * 0.05 = 3.0 short open
  assert.equal(res.hasClose, true);
  assert.equal(res.batchCloseDelta, -2.0);
  assert.equal(res.batchOpenDelta, -3.0);
  assert.equal(res.totalNewDelta, -5.0);
  assert.equal(res.vwapPx, 200);
});

test('aggregateBatchFills prevents blocked open fill from inflating close avail (no short flip)', () => {
  const res = aggregateBatchFills({
    fills: [
      { time: 4000, tid: 1, coin: 'ETH', px: 3000, sz: 100, side: 'B', dir: 'Open Long' },
      { time: 4001, tid: 2, coin: 'ETH', px: 3010, sz: 140, side: 'A', dir: 'Close Long' },
    ],
    ratio: 0.05,
    curV: 1.0,
    pend: 0,
    blocked: true,
  });
  // Must ONLY close existing curV (+1.0), NOT close +5.0 from ignored Open Long!
  assert.equal(res.hasClose, true);
  assert.equal(res.batchOpenDelta, 0);
  assert.equal(res.batchCloseDelta, -1.0);
  assert.equal(res.totalNewDelta, -1.0);
  assert.equal(res.skippedPureOpenWhenBlocked, false);
});

test('aggregateBatchFills handles Liquidation / ADL non-standard dir labels via startPosition + side', () => {
  const res = aggregateBatchFills({
    fills: [
      {
        time: 5000,
        tid: 7,
        coin: 'BTC',
        px: 88000,
        sz: 20,
        side: 'A',
        dir: 'Liquidated Cross Long',
        startPosition: 20,
      },
    ],
    ratio: 0.01,
    curV: 0.2,
    pend: 0,
    blocked: true,
  });
  assert.equal(res.hasClose, true);
  assert.equal(res.batchCloseDelta, -0.2);
  assert.equal(res.batchOpenDelta, 0);
});

test('makeFillDedupKey isolates identical tids across different leaders and isTradablePerpCoin filters spot/xyz', () => {
  assert.notEqual(makeFillDedupKey(E_ADDR, 12345), makeFillDedupKey(B_ADDR, 12345));
  assert.equal(isTradablePerpCoin('BTC', false), true);
  assert.equal(isTradablePerpCoin('HYPE/USDC', false), false);
  assert.equal(isTradablePerpCoin('@107', true), false);
  assert.equal(isTradablePerpCoin('xyz:NVDA', false), false);
  assert.equal(isTradablePerpCoin('xyz:NVDA', true), true);
});

test('prioritizeBatchesForFlush orders close-only batches before opens', () => {
  const batches: [string, any[]][] = [
    ['L1::ETH', [{ time: 1, tid: 1, coin: 'ETH', px: 3000, sz: 1, side: 'B', dir: 'Open Long' }]],
    ['L2::SOL', [{ time: 2, tid: 2, coin: 'SOL', px: 200, sz: 1, side: 'A', dir: 'Close Long' }]],
  ];
  const sorted = prioritizeBatchesForFlush(batches);
  assert.equal(sorted[0][0], 'L2::SOL');
  assert.equal(sorted[1][0], 'L1::ETH');
});

test('planFullCloseOnLeaderFlat prevents ghost virtualPos on zero on-chain and prevents opposite-sign corruption', () => {
  // Case 1: on-chain is already 0, even for sub-$10.5 dust -> must skip trade & clean ledger immediately
  const flatOnchain = planFullCloseOnLeaderFlat({
    dryRun: false,
    curV: 0.00005,
    flooredCurV: 0.00005,
    onchainSz: 0,
    totalV: 0.00005,
    lastPx: 90000, // $4.50 < $10.5
    minOrderUsd: 10.5,
    szDecimals: 5,
  });
  assert.equal(flatOnchain.action, 'skip_already_flat_onchain');

  // Case 2: Leader A +0.02 Long, Leader B -0.03 Short -> onchain is -0.01 (OPPOSITE sign to curV)
  const oppSign = planFullCloseOnLeaderFlat({
    dryRun: false,
    curV: 0.02,
    flooredCurV: 0.02,
    onchainSz: -0.01,
    totalV: -0.01,
    lastPx: 90000,
    minOrderUsd: 10.5,
    szDecimals: 5,
  });
  assert.equal(oppSign.isFullOnchainDust, false);
  assert.equal(oppSign.canReduce, false);
  assert.equal(oppSign.closeSz, 0.02);

  // Case 3: User partially closed onchain to 0.005 while virtualPos is 0.02 -> cap closeSz to 0.005
  const partialOnchain = planFullCloseOnLeaderFlat({
    dryRun: false,
    curV: 0.02,
    flooredCurV: 0.02,
    onchainSz: 0.005,
    totalV: 0.02,
    lastPx: 90000,
    minOrderUsd: 10.5,
    szDecimals: 5,
  });
  assert.equal(partialOnchain.action, 'execute');
  assert.equal(partialOnchain.closeSz, 0.005);
  assert.equal(partialOnchain.canReduce, true);
});

test('checkAndRecordOpenWave allows full 15 waves and trips only on 16th without mutating lastCoinWave', () => {
  let timestamps: number[] = [];
  let lastCoinWave: Record<string, number> = {};
  for (let i = 1; i <= 15; i++) {
    const res = checkAndRecordOpenWave({
      coin: `COIN${i}`,
      nowSec: 10000 + i,
      openTimestamps: timestamps,
      lastCoinWave,
      maxOpensPerHour: 15,
    });
    assert.equal(res.allowed, true);
    timestamps = res.openTimestamps;
    lastCoinWave = res.lastCoinWave;
  }
  assert.equal(timestamps.length, 15);

  // Same coin within 180s should NOT count as a new wave -> still allowed
  const sameWave = checkAndRecordOpenWave({
    coin: 'COIN15',
    nowSec: 10050,
    openTimestamps: timestamps,
    lastCoinWave,
    maxOpensPerHour: 15,
  });
  assert.equal(sameWave.allowed, true);

  // 16th distinct wave -> must block AND leave COIN16 out of lastCoinWave
  const sixteenth = checkAndRecordOpenWave({
    coin: 'COIN16',
    nowSec: 10060,
    openTimestamps: timestamps,
    lastCoinWave,
    maxOpensPerHour: 15,
  });
  assert.equal(sixteenth.allowed, false);
  assert.equal(sixteenth.lastCoinWave['COIN16'], undefined);
});

test('v6.3 Fix #1: shouldAdvanceRestPoll advances only when all leaders succeed', () => {
  assert.equal(shouldAdvanceRestPoll([true, true, true]), true);
  assert.equal(shouldAdvanceRestPoll([true, false, true]), false);
  assert.equal(shouldAdvanceRestPoll([false, false, false]), false);
  assert.equal(shouldAdvanceRestPoll([]), false);
});

test('v6.3 Fix #4: buildBarkNotifyUrl encodes slashes with encodeURIComponent', () => {
  const url = buildBarkNotifyUrl('https://api.day.app/MyKey/', 'HL跟单提醒', 'Spot/Perp 3/20 测试');
  assert.equal(
    url,
    'https://api.day.app/MyKey/HL%E8%B7%9F%E5%8D%95%E6%8F%90%E9%86%92/Spot%2FPerp%203%2F20%20%E6%B5%8B%E8%AF%95'
  );
  assert.equal(url.includes('Spot/Perp'), false);
});

test('floorSize and roundHlPrice follow Hyperliquid precision rules', () => {
  assert.equal(floorSize(0.123456, 3), 0.123);
  assert.equal(floorSize(-1.999, 2), 1.99);
  assert.equal(roundHlPrice(95123.456, 5), 95123);
  assert.equal(roundHlPrice(12.34567, 2), 12.346);
});
