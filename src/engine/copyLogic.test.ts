import test from 'node:test';
import assert from 'node:assert/strict';
import {
  L15_ADDR,
  L7_ADDR,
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

test('determineAutoWeights operates in permanent 100% single leader mode for #15', () => {
  const emptyState = {
    virtualPos: { [L15_ADDR]: {} },
    pendingDelta: { [L15_ADDR]: {} },
    prevWasDual: false,
    prevOnlyReduce: { [L15_ADDR]: false },
  };

  // Below $50 -> standby
  const low = determineAutoWeights(32, emptyState);
  assert.equal(low.liveWeights[L15_ADDR], 0);

  // Any amount >= $50 -> 100% #15
  const normal = determineAutoWeights(550, emptyState);
  assert.equal(normal.liveWeights[L15_ADDR], 1.0);
  assert.equal(normal.wasDual, false);
});

test('computeSafeLeaderRatio caps denominator drop at initEquity / 1.5', () => {
  const ratioNormal = computeSafeLeaderRatio(1000, 0.7, 140000, 121502);
  assert.ok(Math.abs(ratioNormal - 700 / 140000) < 1e-12);

  // Leader withdraws heavily down to $40k -> floored at 121502 / 1.5 = 81001.333...
  const ratioFloored = computeSafeLeaderRatio(1000, 0.7, 40000, 121502);
  assert.ok(Math.abs(ratioFloored - 700 / (121502 / 1.5)) < 1e-12);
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

test('v6.3 Fix #2: aggregateBatchFills clears stale same-direction pendingDelta BEFORE computing close delta when blocked', () => {
  // Blocked (#7 only-reduce or paused), curV = +1.0, stale same-dir pend = +0.2, leader closes full position (-2.0 scaled)
  const res = aggregateBatchFills({
    fills: [
      { time: 2000, tid: 1, coin: 'BTC', px: 90000, sz: 200, side: 'A', dir: 'Close Long' },
    ],
    ratio: 0.01,
    curV: 1.0,
    pend: 0.2,
    blocked: true,
  });
  assert.equal(res.pendWasCleaned, true);
  assert.equal(res.cleanedPend, 0);
  // Close delta must cap at -curV (-1.0), NOT -(curV + pend) (-1.2)!
  assert.equal(res.batchCloseDelta, -1.0);
  assert.equal(res.totalNewDelta, -1.0);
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
});

test('v6.3 Fix #1: shouldAdvanceRestPoll advances only when all leaders succeed', () => {
  assert.equal(shouldAdvanceRestPoll([true, true]), true);
  assert.equal(shouldAdvanceRestPoll([true, false]), false);
  assert.equal(shouldAdvanceRestPoll([false, false]), false);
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
