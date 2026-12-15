import test from 'node:test';
import assert from 'node:assert/strict';
import {
  A_ADDR,
  B_ADDR,
  C_ADDR,
  L15_ADDR,
  aggregateBatchFills,
  buildBarkNotifyUrl,
  compute24hNetInflow,
  computeSafeLeaderRatio,
  determineAutoWeights,
  floorSize,
  roundHlPrice,
  shouldAdvanceRestPoll,
  sortFillsChronologically,
} from './copyLogic';

test('determineAutoWeights implements 3-tier hysteresis for Pure Crypto Trio (A/B/C)', () => {
  const emptyState = {
    virtualPos: { [A_ADDR]: {}, [B_ADDR]: {}, [C_ADDR]: {} },
    pendingDelta: { [A_ADDR]: {}, [B_ADDR]: {}, [C_ADDR]: {} },
    prevTier: 1,
    prevOnlyReduce: { [A_ADDR]: false, [B_ADDR]: false, [C_ADDR]: false },
  };

  // Below $50 with no virtualPos -> all 0
  const low = determineAutoWeights(32, emptyState);
  assert.equal(low.liveWeights[A_ADDR], 0);
  assert.equal(low.liveWeights[B_ADDR], 0);
  assert.equal(low.liveWeights[C_ADDR], 0);

  // $50 ~ $549 -> Tier 1 (100% A)
  const tier1 = determineAutoWeights(300, emptyState);
  assert.equal(tier1.tier, 1);
  assert.equal(tier1.liveWeights[A_ADDR], 1.0);
  assert.equal(tier1.liveWeights[B_ADDR], 0);
  assert.equal(tier1.liveWeights[C_ADDR], 0);

  // $550 ~ $849 -> Tier 2 (55% A + 45% B)
  const tier2 = determineAutoWeights(600, emptyState);
  assert.equal(tier2.tier, 2);
  assert.equal(tier2.liveWeights[A_ADDR], 0.55);
  assert.equal(tier2.liveWeights[B_ADDR], 0.45);
  assert.equal(tier2.liveWeights[C_ADDR], 0);

  // >= $850 -> Tier 3 (35% A + 35% B + 30% C)
  const tier3 = determineAutoWeights(1000, emptyState);
  assert.equal(tier3.tier, 3);
  assert.equal(tier3.liveWeights[A_ADDR], 0.35);
  assert.equal(tier3.liveWeights[B_ADDR], 0.35);
  assert.equal(tier3.liveWeights[C_ADDR], 0.3);

  // Hysteresis: staying in Tier 3 at $760 (>= EXIT_TRI_EQUITY 750)
  const stayTier3 = determineAutoWeights(760, { ...emptyState, prevTier: 3 });
  assert.equal(stayTier3.tier, 3);
  assert.equal(stayTier3.liveWeights[C_ADDR], 0.3);

  // Dropping below $750 from Tier 3 with virtualPos on C -> Tier 2 + C onlyReduce
  const dropToTier2WithPos = determineAutoWeights(740, {
    virtualPos: { [A_ADDR]: {}, [B_ADDR]: {}, [C_ADDR]: { BTC: 0.01 } },
    pendingDelta: { [A_ADDR]: {}, [B_ADDR]: {}, [C_ADDR]: {} },
    prevTier: 3,
    prevOnlyReduce: { [A_ADDR]: false, [B_ADDR]: false, [C_ADDR]: false },
  });
  assert.equal(dropToTier2WithPos.tier, 2);
  assert.equal(dropToTier2WithPos.onlyReduce[C_ADDR], true);
  assert.equal(dropToTier2WithPos.liveWeights[C_ADDR], 0.3);

  // Dropping below $750 with ONLY pendingDelta (no virtualPos) on C -> C clears pendingDelta without onlyReduce lock
  const dropToTier2DustOnly = determineAutoWeights(740, {
    virtualPos: { [A_ADDR]: {}, [B_ADDR]: {}, [C_ADDR]: {} },
    pendingDelta: { [A_ADDR]: {}, [B_ADDR]: {}, [C_ADDR]: { BTC: 0.0001 } },
    prevTier: 3,
    prevOnlyReduce: { [A_ADDR]: false, [B_ADDR]: false, [C_ADDR]: false },
  });
  assert.equal(dropToTier2DustOnly.tier, 2);
  assert.equal(dropToTier2DustOnly.onlyReduce[C_ADDR], false);
  assert.equal(dropToTier2DustOnly.liveWeights[C_ADDR], 0);
  assert.equal(dropToTier2DustOnly.changed, true);

  // Hysteresis: staying in Tier 2 at $460 (>= EXIT_DUAL_EQUITY 450)
  const stayTier2 = determineAutoWeights(460, { ...emptyState, prevTier: 2 });
  assert.equal(stayTier2.tier, 2);
});

test('computeSafeLeaderRatio caps denominator drop at initEquity / 1.5', () => {
  const ratioNormal = computeSafeLeaderRatio(1000, 0.35, 140000, 126898);
  assert.ok(Math.abs(ratioNormal - 350 / 140000) < 1e-12);

  // Leader withdraws heavily down to $40k -> floored at 126898 / 1.5 = 84598.666...
  const ratioFloored = computeSafeLeaderRatio(1000, 0.35, 40000, 126898);
  assert.ok(Math.abs(ratioFloored - 350 / (126898 / 1.5)) < 1e-12);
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
