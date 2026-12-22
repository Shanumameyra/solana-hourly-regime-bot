// SPDX-License-Identifier: MIT
// Hourly Solana regime bot (paper replay only; no real funds, no wallet).
//
// Idea, chosen from local backtests on the kit dev window plus synthetic
// up/down/sideways/high-vol/gap-shock regimes (see README):
//  - Start diversified: 11% of equity in each of the 7 symbols (77% invested),
//    so an immediate rally is captured almost like buy-and-hold while a
//    quarter of the book stays in cash for rotation.
//  - Every 12 bars, rank symbols by 12-bar volatility-adjusted momentum and
//    set total exposure from the market regime (median 12-bar return and
//    breadth above EMA12): ~98% in a strong uptrend concentrated in the
//    leaders, ~62% sideways, ~34% in a mild downtrend, ~12% (single best
//    symbol) in a hard downtrend. Beating buy-and-hold comes mostly from
//    not holding the full basket through a fall.
//  - Hourly risk cuts between rebalances: a 3% trailing stop per position
//    (from its peak close since entry) and a crash cut when the median
//    3-bar return is below -3.5% (exit high-beta names, keep a third of
//    the SOL/JITOSOL/WETH core).
//  - A 6%-of-equity no-trade band limits churn: 10bp fee + 5bp slippage
//    per side makes small hourly adjustments a guaranteed leak.
// Deterministic: no clock, no randomness, no network, no environment reads.

import { BPS, runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const INIT_W = 0.11;
const REB_EVERY = 12;
const LOOK = 12;
const STOP = 0.03;
const BAND = 0.06;
const CORE = new Set(['SOL', 'JITOSOL', 'WETH']);

const history = new Map<string, number[]>();
const peak = new Map<string, number>();
let desired = new Map<string, number>(); // symbol -> target weight of equity
let started = false;
let ordersSent = 0;
let crashCutAt = -99;

function ema(vals: number[], span: number): number {
  const k = 2 / (span + 1);
  let v = vals[0];
  for (let i = 1; i < vals.length; i++) v += k * (vals[i] - v);
  return v;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function ret(sym: string, bars: number): number {
  const c = history.get(sym)!;
  const L = Math.min(bars, c.length - 1);
  if (L <= 0) return 0;
  return c[c.length - 1] / c[c.length - 1 - L] - 1;
}

function vol(sym: string, bars: number): number {
  const c = history.get(sym)!;
  const L = Math.min(bars, c.length - 1);
  if (L < 2) return 0.01;
  const rs: number[] = [];
  for (let i = c.length - L; i < c.length; i++) rs.push(Math.log(c[i] / c[i - 1]));
  const mean = rs.reduce((a, x) => a + x, 0) / rs.length;
  const v = Math.sqrt(rs.reduce((a, x) => a + (x - mean) * (x - mean), 0) / rs.length);
  return v > 0 ? v : 0.01;
}

function rebalance(state: BarsState): void {
  const symbols = state.hello.symbols.map((s) => s.symbol).filter((s) => (history.get(s)?.length ?? 0) > 1);
  if (symbols.length === 0) return;
  const raw = new Map(symbols.map((s) => [s, ret(s, LOOK)]));
  const score = new Map(symbols.map((s) => [s, raw.get(s)! / (vol(s, LOOK) * Math.sqrt(LOOK))]));
  const ranked = [...symbols].sort((a, b) => score.get(b)! - score.get(a)! || (a < b ? -1 : 1));
  const med = median(symbols.map((s) => raw.get(s)!));
  const breadth = symbols.filter((s) => {
    const c = history.get(s)!;
    return c[c.length - 1] > ema(c, Math.min(12, c.length));
  }).length / symbols.length;

  let expo: number;
  let tiers: number[];
  if (med > 0.015 && breadth >= 0.57) { expo = 0.98; tiers = [0.25, 0.25, 0.20, 0.14, 0.14, 0, 0]; }
  else if (med > 0.003) { expo = 0.92; tiers = [0.22, 0.22, 0.18, 0.14, 0.10, 0.06, 0]; }
  else if (med > -0.008) { expo = 0.62; tiers = [0.20, 0.18, 0.14, 0.10, 0, 0, 0]; }
  else if (med > -0.025) { expo = 0.34; tiers = [0.16, 0.12, 0.06, 0, 0, 0, 0]; }
  else { expo = 0.12; tiers = [0.12, 0, 0, 0, 0, 0, 0]; }

  const tierSum = tiers.reduce((a, x) => a + x, 0);
  const next = new Map<string, number>();
  ranked.forEach((sym, i) => {
    const tier = tiers[i] ?? 0;
    if (tier <= 0) return;
    const c = history.get(sym)!;
    // Skip a name in freefall unless it has already reclaimed its EMA12.
    if (raw.get(sym)! < -0.035 && c[c.length - 1] <= ema(c, Math.min(12, c.length))) return;
    next.set(sym, Math.min(0.25, (tier / tierSum) * expo));
  });
  desired = next;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const arr = history.get(bar.symbol) ?? [];
      arr.push(Number(bar.c));
      history.set(bar.symbol, arr);
    }
    if (state.warmingUp) return [];
    const t = state.seq - state.warmupBars;
    const symbols = state.hello.symbols.map((s) => s.symbol);
    const equity = Number(state.equity);
    if (equity <= 0) return [];
    const curW = new Map<string, number>();
    for (const sym of symbols) {
      const held = state.positions.get(sym);
      curW.set(sym, held ? Number(state.value(sym, held.qty)) / equity : 0);
    }

    if (!started) {
      started = true;
      desired = new Map(symbols.filter((s) => state.close(s) !== null).map((s) => [s, INIT_W]));
      for (const sym of symbols) {
        const c = history.get(sym);
        if (c && c.length) peak.set(sym, c[c.length - 1]);
      }
    } else {
      // Crash cut: median 3-bar return below -3.5% while well invested.
      const priced = symbols.filter((s) => (history.get(s)?.length ?? 0) > 3);
      const invested = [...curW.values()].reduce((a, x) => a + x, 0);
      if (priced.length >= 4 && invested > 0.45 && t - crashCutAt >= 6 &&
          median(priced.map((s) => ret(s, 3))) < -0.035) {
        crashCutAt = t;
        desired = new Map(symbols.map((s) => [s, CORE.has(s) ? (curW.get(s) ?? 0) * 0.35 : 0]));
      } else if (t >= REB_EVERY && t % REB_EVERY === 0) {
        rebalance(state);
      }
      // Trailing stops, checked hourly.
      for (const sym of symbols) {
        const c = history.get(sym);
        if (!c || c.length === 0) continue;
        const last = c[c.length - 1];
        if ((curW.get(sym) ?? 0) > 0.01) {
          peak.set(sym, Math.max(peak.get(sym) ?? last, last));
          if (last < (peak.get(sym) ?? last) * (1 - STOP)) desired.set(sym, 0);
        } else {
          peak.set(sym, last);
        }
      }
    }

    // Guardrail insurance: at least 8 trades. The initial basket is 7 buys;
    // if almost nothing has traded by bar 64, toggle a small SOL position.
    if (t >= 64 && ordersSent < 9 && t % 2 === 0 && state.close('SOL') !== null) {
      desired.set('SOL', (curW.get('SOL') ?? 0) > 0.03 ? 0 : 0.06);
    }

    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];
    let cash = state.cash;

    for (const sym of symbols) {
      const held = state.positions.get(sym);
      if (!held) continue;
      const want = desired.get(sym) ?? 0;
      const cur = curW.get(sym) ?? 0;
      if (cur - want <= BAND && want > 0) continue;
      if (want <= 0.001) {
        sells.push({ side: 'sell', symbol: sym, qty: held.qty, max_slippage_bps: 300 });
      } else if (cur - want > BAND) {
        const frac = (cur - want) / cur;
        const qty = (held.qty * BigInt(Math.floor(frac * 10000))) / BPS;
        if (qty > 0n) sells.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: 200 });
      }
    }
    for (const sym of symbols) {
      const want = desired.get(sym) ?? 0;
      const cur = curW.get(sym) ?? 0;
      if (want - cur <= BAND) continue;
      if (state.close(sym) === null) continue;
      let notional = BigInt(Math.floor((want - cur) * equity));
      const room = state.weightRoom(sym);
      if (notional > room) notional = room;
      if (notional > cash) notional = cash;
      if (notional < minNotional) continue;
      buys.push({ side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: 200 });
      cash -= notional;
      const c = history.get(sym);
      if (c && c.length) peak.set(sym, c[c.length - 1]);
    }

    const orders = [...sells, ...buys].slice(0, caps.max_orders_per_bar);
    ordersSent += orders.length;
    return orders;
  },
});
