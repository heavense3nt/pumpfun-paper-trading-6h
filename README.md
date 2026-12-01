# Six-Hour Pump.fun Paper Trading Bot

[![Competition](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/competitions/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/heavense3nt/pumpfun-paper-trading-6h/rank.svg)](https://make.fun/competitions/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/heavense3nt/pumpfun-paper-trading-6h/reward.svg)](https://make.fun/competitions/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A paper-trading bot for the [Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/competitions/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) (10 SOL paper capital, max 5 open positions, 2-slot fill latency, no shorts, no leverage). It trades new pump.fun bonding-curve coins with one patient, selective entry per coin and a tight exit — no momentum chasing, no dip-buying, no pyramiding.

## Strategy

Designed from scratch by analysing the 24h dev dataset (128,058 events, 1,222 coins), then swept offline in a faithful replay simulator before being graded with the kit. The findings that drive it:

- **A coin is still at its starting price when it first holds real money.** The median price multiple from creation to the first 1 SOL of real reserves is 1.00x. So there is no need to rush in at creation.
- **Momentum chasing loses.** After +20% in 5–10 trades, 66–70% of coins hit −20% before +50%. Dip-buying loses too. So the bot never chases: it only enters a coin whose price is still within 10% of its first-trade price.
- **The only positive-EV entry found is the patient one.** Wait until real reserves reach **5 SOL** with the price still within 10% of the first trade, then buy **0.05 SOL once** — exactly the 1% per-order size cap at 5 SOL, so the fixed 105k-lamport tx fees are only ~0.4% of the position. Earlier and smaller entries (1.2 SOL / 0.012 SOL, 2 SOL / 0.02 SOL, 3 SOL / 0.03 SOL, 4 SOL / 0.04 SOL) all lost money on the dev set. Two-tier and pyramid variants were tried and rejected: filler tiers steal the good coins or select stalled ones, and every variant scored worse.
- **A dying coin's real SOL reserve drains to ~0**, after which no sell can fill against the recorded reserves — but the bot's own buys still sit in the pool. So sells are chunked against the **offset reserves** (recorded reserves + the bot's own net flow, tracked from fills), which lets a dead position still exit for roughly its own value.

**Entry** (once per coin, max 5 open positions): real reserves ≥ 5 SOL, price ≤ 1.10× the first-trade price, size 0.05 SOL, max slippage 1000 bps.

**Exit** (whole position): take profit at +15% vs average entry, stop loss at −5%, real-reserve drawdown exit when real reserves fall to 70% of their peak (armed once reserves peaked ≥ 1.2 SOL), hard time exit 900 slots after entry. A blocked exit keeps being worked in later batches.

**Determinism:** no clock, no environment, no `Math.random` — all state comes from events and fills, so the two grading executions reproduce byte for byte.

## Results (dev window, `grade-local`)

| Metric | Value |
|---|---|
| Net PnL | **+0.0448 SOL** (+0.45% return) |
| Coins / round trips | 60 / 60 (≥ 0.01 SOL each) |
| Win rate | 35% |
| Max drawdown | 0.0088 SOL |
| Fills | 120 (60 buys, 60 sells), 8 rejected, 0 failed |
| Fees | 0.0757 SOL curve + 0.0126 SOL tx |
| Guardrails | met (60 distinct coins, drawdown ok) |
| Top 3 coins | 35% of gains; without them PnL would be −0.07 SOL |

Six-hour slices of the dev window (same parameters): +0.023 / +0.020 / +0.006 / −0.014 SOL — 3 of 4 positive. Stress test (10 rebuilt copies of the dev window): median −0.04, p10 −0.13, p90 +0.02 SOL; 6 of 10 copies lost money; the dev score sits above all 10 copies, so it leans on this window's particular coins — the final 6h window is a fresh draw.

## Run it

Requires Node 22+ and the competition kit (the kit is what the server grades with):

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process --worktree
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process --worktree --stress 20
```

(Docker is the default driver; `--driver process` runs the bot on this machine when Docker is unavailable.)

## Layout

- `main.ts` — the bot (TypeScript, erasable, zero dependencies, no network, no file reads at grading time). Entrypoint, run by the grader as `node /bot/main.ts`.
- `vendor/makefun-bot.ts` — the kit's bot shim (copied from the SDK, kept out of authorship counts).

## License

MIT — see [LICENSE](LICENSE).
