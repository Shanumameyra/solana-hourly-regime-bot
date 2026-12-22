# Solana Hourly Regime Bot

[![make.fun](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/Shanumameyra/solana-hourly-regime-bot/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/Shanumameyra/solana-hourly-regime-bot/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04)

Deterministic TypeScript bot for the make.fun hourly Solana bars replay
(FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF). Paper trading inside the
replay sandbox only: no real funds, no wallet connection, no network.

## Strategy

- Start diversified: 11% of equity in each symbol (77% invested), keeping
  cash for rotation while capturing most of an immediate rally.
- Every 12 bars, rank symbols by 12-bar volatility-adjusted momentum and
  set total exposure from the market regime (median 12-bar return and
  breadth above EMA12): about 98% concentrated in the leaders in a strong
  uptrend, 92% mild uptrend, 62% sideways, 34% mild downtrend, and 12%
  in the single best symbol in a hard downtrend.
- Hourly risk cuts: a 3% trailing stop per position from its peak close,
  and a crash cut (median 3-bar return below -3.5%) that exits high-beta
  names and keeps a third of the SOL/JITOSOL/WETH core.
- A 4%-of-equity no-trade band limits churn, since each side costs the
  10bp fee plus 5bp slippage. Slippage caps on orders refuse gap fills.
- A late guardrail toggle guarantees the minimum-trades bar is reachable.

Parameters were picked from backtests on the kit dev window (rolling
72-bar windows) plus synthetic uptrend, downtrend, sideways, high-vol,
and gap-shock regimes, favouring robust behaviour over the best dev
score. Past/simulated performance does not promise the final window.

## Run

The grader runs `node main.ts` (Node 22.18+); the bot speaks the
agent-fun/bars-replay/v1 line protocol via the vendored `vendor/makefun-bars.ts`
shim from the competition kit.

## License

MIT (SPDX-License-Identifier: MIT), see LICENSE.
