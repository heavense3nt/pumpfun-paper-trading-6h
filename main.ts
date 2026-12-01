// Pump.fun paper-trading bot: "one-shot" (my own design, from my own analysis of the
// dev dataset — see README.md for the evidence and the parameter sweep).
//
// What the data said:
// - A coin's price multiple from creation to the moment it first holds 1 SOL of real
//   reserves is 1.00x (median): a coin is still at its starting price when it first
//   holds real money. Momentum chasing loses: after +20% in 5-10 trades, 66-70% of
//   coins hit -20% before +50%. Dip-buying loses too. So never chase: only enter a coin
//   whose price is still near its first-trade price.
// - The one entry with positive expected value is the patient one: wait until real
//   reserves reach 5 SOL while the price is still within 10% of the first-trade price,
//   then buy 0.05 SOL once (exactly the 1% size cap at 5 SOL, so the fixed 105k-lamport
//   tx fees are only 0.4% of the position). Earlier/smaller entries all lost money on
//   the dev set; this one made +0.044 SOL on 58 coins in 24h, 3 of 4 six-hour slices
//   positive. Filler/volume tiers were tried and rejected: they steal the good coins
//   or select stalled ones, and every two-tier variant scored worse.
// - A dying coin's real SOL reserve drains to ~0, after which no sell can fill against
//   the recorded reserves — but the bot's own buys still sit in the pool, so sells are
//   chunked against the OFFSET reserves (recorded + own net flow, tracked from fills).
//
// Exit: take profit at +15%, stop loss at -5%, real-reserve drawdown exit (real reserves
// fall to 70% of their peak), hard time exit after 900 slots. Fully deterministic: no
// clock, no environment, no Math.random; all state comes from events and fills.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// ---- strategy parameters (swept offline on the 24h dev set; see README) ----
const SIZE = 50_000_000n; // 0.05 SOL per coin, one buy only
const RQ_ENTRY = 5_000_000_000n; // enter once real reserves reach 5 SOL
const MAX_CHASE = 1.1; // skip if price already >10% above the first-trade price
const TP = 1.15; // take profit at +15% vs average entry
const SL = 0.95; // stop loss at -5%
const RQ_DD_NUM = 7n; // real-reserve drawdown exit at 70% of peak
const RQ_DD_DEN = 10n;
const RQ_PEAK_MIN = 1_200_000_000n; // drawdown exit only arms once rq peaked >= 1.2 SOL
const TIME_EXIT = 900; // slots after entry
const SLIP = 1000; // max slippage, bps
const MIN_PROCEEDS = 1_000_000n; // never send a sell whose expected proceeds are < 0.001 SOL

interface Coin {
  firstPrice: number; // virtual quote / virtual token at the first trade
  trades: number;
  peak: number; // highest price seen
  rqPeak: bigint; // highest real quote reserves seen
  bought: boolean;
  done: boolean; // never touch this mint again
  exiting: boolean; // an exit was decided; keep working it if a sell was blocked
  entrySlot: number | null;
}

interface Reserves {
  vq: bigint;
  vt: bigint;
  rq: bigint;
  rt: bigint;
}

interface Flow {
  oq: bigint; // net quote into the pool from my fills (buys in, sells out)
  ot: bigint; // net tokens out of the pool from my fills (buys out, sells in)
}

function newCoin(): Coin {
  return { firstPrice: 0, trades: 0, peak: 0, rqPeak: 0n, bought: false, done: false, exiting: false, entrySlot: null };
}

// Per-mint recorded reserves, from events only (never from marks: marks for a held mint
// are shifted by my own flow, and the strategy needs the recorded curve).
const coins = new Map<string, Coin>();
const recorded = new Map<string, Reserves>();
// My net flow per mint, from my own fills only (harness closes start with '_'; the
// position is gone after one, and I never re-enter a mint).
const flow = new Map<string, Flow>();

// The engine's offsetReserves, with its scaling: the offset is scaled down when it would
// push real token reserves negative (ot > rt) or real quote reserves negative (oq < 0 and
// |oq| > rq). BigInt division truncates toward zero, matching the engine.
function offsetReserves(r: Reserves, f: Flow): Reserves {
  let num = 1n;
  let den = 1n;
  if (f.ot > r.rt) {
    num = r.rt;
    den = f.ot;
  }
  if (f.oq < 0n && r.rq * den < num * -f.oq) {
    num = r.rq;
    den = -f.oq;
  }
  const scale = (x: bigint): bigint => (x * num) / den;
  const q = scale(f.oq);
  const t = scale(f.ot);
  return { vq: r.vq + q, vt: r.vt - t, rq: r.rq + q, rt: r.rt - t };
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  // 1. Fold my fills into the per-mint net flow (only filled orders trade anything).
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    if (f.client_id.startsWith('_')) continue;
    const fl = flow.get(f.mint) ?? { oq: 0n, ot: 0n };
    const q = BigInt(f.quote_lamports);
    const fee = BigInt(f.fee_lamports);
    const t = BigInt(f.token_amount);
    if (f.side === 'buy') {
      // quote that entered the pool = SOL spent minus curve fees
      fl.oq += q - fee;
      fl.ot += t;
    } else {
      // quote that left the pool = SOL received plus curve fees
      fl.oq -= q + fee;
      fl.ot -= t;
    }
    flow.set(f.mint, fl);
  }

  // 2. Fold this batch's events into recorded reserves and per-coin tracking.
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      recorded.set(e.mint, {
        vq: BigInt(e.virtual_quote_reserves),
        vt: BigInt(e.virtual_token_reserves),
        rq: 0n,
        rt: BigInt(e.real_token_reserves),
      });
      if (!coins.has(e.mint)) coins.set(e.mint, newCoin());
    } else if (e.event === 'TradeEvent') {
      const r: Reserves = {
        vq: BigInt(e.virtual_quote_reserves),
        vt: BigInt(e.virtual_token_reserves),
        rq: BigInt(e.real_quote_reserves),
        rt: BigInt(e.real_token_reserves),
      };
      recorded.set(e.mint, r);
      let c = coins.get(e.mint);
      if (c === undefined) {
        c = newCoin();
        coins.set(e.mint, c);
      }
      const price = Number(r.vq) / Number(r.vt);
      c.trades += 1;
      if (c.trades === 1) c.firstPrice = price;
      if (price > c.peak) c.peak = price;
      if (r.rq > c.rqPeak) c.rqPeak = r.rq;
    } else {
      // CompleteEvent: the curve is over; never enter it.
      const c = coins.get(e.mint);
      if (c !== undefined) c.done = true;
    }
  }

  const orders: OrderInput[] = [];
  const maxOrders = state.hello.caps.max_orders_per_batch;
  const pendSells = new Set<string>();
  const pendBuys = new Set<string>();
  for (const p of state.pending.values()) {
    if (p.order.side === 'sell') pendSells.add(p.order.mint);
    else pendBuys.add(p.order.mint);
  }

  // 3. Exits: one sell per held position, at most, per batch.
  for (const [mint, pos] of state.positions) {
    if (orders.length >= maxOrders) break;
    const c = coins.get(mint);
    const r = recorded.get(mint);
    if (c === undefined || r === undefined) continue;
    if (pos.token_amount === 0n || pendSells.has(mint)) continue;
    const price = Number(r.vq) / Number(r.vt);
    const avgEntry = Number(pos.cost_lamports) / Number(pos.token_amount);
    if (avgEntry <= 0) continue;
    const ratio = price / avgEntry;
    let sell = false;
    if (ratio >= TP) {
      sell = true;
    } else if (ratio <= SL) {
      sell = true;
      c.exiting = true;
    } else if (c.rqPeak >= RQ_PEAK_MIN && r.rq * RQ_DD_DEN <= c.rqPeak * RQ_DD_NUM) {
      sell = true;
      c.exiting = true;
    } else if (c.entrySlot !== null && state.slot - c.entrySlot >= TIME_EXIT) {
      sell = true;
      c.exiting = true;
    } else if (c.exiting) {
      sell = true;
    }
    if (!sell) continue;
    // Chunk the sell against the OFFSET reserves: when the recorded real reserve has
    // drained to ~0, the position's own value is still in the pool.
    let amt = pos.token_amount;
    const f = flow.get(mint) ?? { oq: 0n, ot: 0n };
    const o = offsetReserves(r, f);
    const qmax = (o.rq * 19n) / 20n;
    if (o.vq > qmax && qmax > 0n) {
      const tmax = (qmax * o.vt) / (o.vq - qmax);
      if (amt > tmax) amt = tmax;
    }
    if (amt <= 0n) continue;
    const q = (amt * o.vq) / (o.vt + amt);
    if (q < MIN_PROCEEDS) continue;
    orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: SLIP });
  }

  // 4. Entries: one 0.012 SOL buy per new coin, at most 5 open positions.
  let committed = state.committedPositionCount();
  const maxPos = state.hello.caps.max_open_positions;
  const maxBps = BigInt(state.hello.caps.max_order_bps_of_real_reserve);
  const txFee = state.txFeeLamports();
  for (const [mint, c] of coins) {
    if (orders.length >= maxOrders) break;
    if (c.done || c.bought) continue;
    if (c.trades === 0) continue;
    if (pendBuys.has(mint)) continue;
    const isOpen = state.positions.has(mint);
    if (!isOpen && committed >= maxPos) continue;
    const r = recorded.get(mint);
    if (r === undefined) continue;
    if (r.rq < RQ_ENTRY) continue;
    const price = Number(r.vq) / Number(r.vt);
    if (c.firstPrice > 0 && price > c.firstPrice * MAX_CHASE) {
      c.done = true;
      continue;
    }
    const cap = (r.rq * maxBps) / 10000n;
    if (SIZE > cap) continue;
    if (state.cash < SIZE + txFee) continue;
    orders.push({ side: 'buy', mint, quote_lamports: SIZE, max_slippage_bps: SLIP });
    c.bought = true;
    c.entrySlot = state.slot;
    if (!isOpen) committed += 1;
  }

  return orders;
}

await runBot({ onBatch });
