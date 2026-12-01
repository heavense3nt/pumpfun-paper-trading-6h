# Six-Hour Pump.fun Paper Trading Bot

[![Competition](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/competitions/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/heavense3nt/pumpfun-paper-trading-6h/rank.svg)](https://make.fun/competitions/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/heavense3nt/pumpfun-paper-trading-6h/reward.svg)](https://make.fun/competitions/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A paper-trading bot for the [Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/competitions/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) (10 SOL paper capital, max 5 open positions, 2-slot fill latency, no shorts, no leverage). It trades new pump.fun bonding-curve coins with one patient, selective entry per coin and a tight exit — no momentum chasing, no dip-buying, no pyramiding.

## Strategy

Designed from scratch by analysing the 24h dev dataset (128,058 events, 1,222 coins), then swept offline in a faithful replay simulator before being graded with the kit. The findings that drive it:

- **A coin is still at its starting price when it first holds real money.** The median price multiple from creation to the first 1 SOL of real reserves is 1.00x. So there is no need to rush in at creation.
- **Momentum chasing loses.** After +20% in 5–10 trades, 66–70% of coins hit −20% before +50%. Dip-buying loses too. So the bot never chases: it only enters a coin whose price is still within 10% of its first-trade price.
- **The only positive-EV entry found is the patient one.** Wait until real reserves reach **5 SOL** with the price still within 10% of the first trade, then buy **0.05 SOL once** — exactly the 1% per-order size cap at 5 SOL, so the fixed 105k-lamport tx fees are only ~0.4% of the position. Earlier and smaller entries (1.2 SOL / 0.012 SOL, 2 SOL / 0.02 SOL, 3 SOL / 0.03 SOL, 4 SOL / 0.04 SOL) all lost money on the dev set when held with Tier A exits. Two-tier and pyramid variants with Tier A exits on the filler were tried and rejected: filler tiers steal the good coins or select stalled ones, and every variant scored worse.
- **The coin-count fix (v2): a scalp Tier B at 2 SOL.** 58 coins in 24h is only 8–29 per six-hour slice, below the 20-coin guardrail in the quiet slices. The fix is a second, smaller entry: at **2 SOL** of real reserves with the price still within 7% of the first trade, buy **0.02 SOL once** (exactly the 1% cap at 2 SOL) — but exit as a scalp: take profit +5%, stop loss −1%, 150-slot time exit. At 1.2 SOL the filler pool is bigger but each coin costs ~0.0005 SOL even scalped, and delayed fillers (75–300 slots, meant to protect Tier A) starve the quiet slices; at 2 SOL with no delay the scalp roughly breaks even and the count rises to 26–66 per six-hour slice. Tier A take profit was also tightened 15% → 12% (worth +0.007 SOL on the dev set).
- **A dying coin's real SOL reserve drains to ~0**, after which no sell can fill against the recorded reserves — but the bot's own buys still sit in the pool. So sells are chunked against the **offset reserves** (recorded reserves + the bot's own net flow, tracked from fills), which lets a dead position still exit for roughly its own value.

**Entry Tier A** (once per coin, max 5 open positions): real reserves ≥ 5 SOL, price ≤ 1.10× the first-trade price, size 0.05 SOL, max slippage 1000 bps.

**Entry Tier B** (once per coin, same position cap, never a coin already bought as Tier A): real reserves ≥ 2 SOL, price ≤ 1.07× the first-trade price, size 0.02 SOL, max slippage 1000 bps. A coin pumped past the Tier A chase line is never bought at all.

**Exit Tier A** (whole position): take profit at +12% vs average entry, stop loss at −5%, real-reserve drawdown exit when real reserves fall to 70% of their peak (armed once reserves peaked ≥ 1.2 SOL), hard time exit 900 slots after entry. **Exit Tier B**: take profit at +5%, stop loss at −1%, same drawdown exit, hard time exit 150 slots after entry. A blocked exit keeps being worked in later batches.

**Determinism:** no clock, no environment, no `Math.random` — all state comes from events and fills, so the two grading executions reproduce byte for byte.

## Results (dev window, `grade-local`) — v2 (Tier A + scalp Tier B)

| Metric | Value |
|---|---|
| Net PnL | **+0.0160 SOL** (+0.16% return) |
| Coins / round trips | 164 / 164 (≥ 0.01 SOL each) |
| Win rate | 22% |
| Max drawdown | 0.0096 SOL |
| Fills | 328 (164 buys, 164 sells), 22 rejected, 7 failed |
| Fees | 0.1269 SOL curve + 0.0352 SOL tx |
| Guardrails | met (164 distinct coins, drawdown ok) |
| Top 3 coins | 31% of gains; without them PnL would be −0.10 SOL |
| Determinism | L1 regrade reproduced byte for byte (`result_sha256 fac09f47cadfd2e548522ec6292f06d1e4edf14dbd82cc420b5e2de51790d73b`) |

Six-hour slices of the dev window (offline simulator, same parameters): +0.016 / −0.009 / +0.001 / +0.003 SOL with 26 / 38 / 66 / 39 coins — every slice above the 20-coin guardrail. v1 for comparison: +0.0448 SOL on 60 coins, but slices of only 8 / 13 / 29 / 10 coins — three of four below 20. Stress test (10 rebuilt copies of the dev window, v1 only): median −0.04, p10 −0.13, p90 +0.02 SOL; 6 of 10 copies lost money; the dev score sits above all 10 copies, so it leans on this window's particular coins — the final 6h window is a fresh draw. The v2 stress test was not re-run.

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
