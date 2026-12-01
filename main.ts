// Drift Rider II — a BTC scalp bot for btc-race-4h-20261201-1000.
//
// Idea, found by backtesting the kit's frozen 24h dev window (1,440 one-minute
// cbBTC bars, 30 Nov 10:00Z – 1 Dec 10:00Z) with a simulator mirroring the
// kit's exact fill model (fill at the next bar's open, 4 bps fee + 2 bps
// slippage + constant-product impact against the bar's open depth):
//   - The window drifts +2.90% (buy-and-hold nets +$26.98 after costs) while
//     1-minute log returns are ~7.5 bps of noise, so every fast EMA-cross,
//     breakout and Bollinger system tested lost money; the window's only real
//     profit is its slow drift.
//   - So the core is a drift rider: buy 90% of cash on the first scored bar
//     and hold, with a -2% trailing crash guard (max close over the last 240
//     bars, armed from bar 30) that sells everything and re-enters on a new
//     trailing high. Core-only, the guard costs ~$9 of whipsaw versus
//     buy-and-hold on this window but caps the downside in a falling race.
//   - The race needs >= 20 trades per 240 bars, so a $100 minimum-size
//     "filler" leg trades short 5-bar moves: buy dips of -7 bps always, and
//     rips of +7 bps only while EMA(12) is above EMA(48). It exits on +10 bps,
//     -15 bps, or after 15 bars held — tight exits are what generate the
//     trade count: 40 legs on the dev window, 44–83 trades in every 240-bar
//     slice, and 31+ trades in every overlapping 240-bar window (41 windows,
//     worst 31, median 57), so the 20-trade guardrail clears with margin in
//     any regime the dev window contains. The leg is a small net loser
//     (-$2.80 over 40 legs on dev, mostly round-trip costs); that is the
//     price of the guardrail, and the core's drift capture pays for it.
//   - Backtest (this simulator): net PnL +$10.33, 84 trades, max drawdown
//     2.77%. To be confirmed with the kit's own grader before submission.
//
// One subtlety the backtests caught: a filler sell of exactly $100-worth at
// its entry close is refused whenever the leg lost value (below the $100
// minimum notional), stranding the leg and its cash. So an exit sells the
// larger of the leg's filled quantity and $102-worth at the latest close,
// capped at what is held — it always clears. Fills are tracked from the
// batch fill reports, so a refused buy never opens a phantom leg.
//
// Determinism: float64 on raw closes only, no clock, no environment, no
// randomness. Two runs on the same bars give the same orders.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** $100 in quote units (USDC, 6 decimals): the minimum notional and the filler size. */
const FILLER_NOTIONAL = 100_000_000n;
/** $102 in quote units: the filler exit sells at least this much, so a leg that lost value still clears the minimum. */
const EXIT_MIN_WORTH = 102_000_000n;
/** 90% of cash goes into the core position; the rest stays as the filler reserve. */
const CORE_NUM = 9n;
const CORE_DEN = 10n;
/** Crash guard: sell all when the close falls under 98% of the trailing high. */
const TRAIL_NUM = 98n;
const TRAIL_DEN = 100n;
const TRAIL_BARS = 240;
const GUARD_FROM_BAR = 30;
/** Filler entry: 5-bar return beyond +-7 bps (dip always, rip only in an uptrend). */
const MOVE_BPS = 0.0007;
/** Filler exit: +10 bps, -15 bps, or 15 bars held. */
const REV_BPS = 0.001;
const STOP_BPS = 0.0015;
const HOLD_MAX = 15;
/** Bars to wait after a filler exit before the next filler entry. */
const COOLDOWN_BARS = 1;
const MAX_SLIPPAGE_BPS = 100;

/** Raw qty (qty_scale 8) worth `quoteUnits` at raw price `priceRaw` (price_scale 5). */
function qtyForWorth(quoteUnits: bigint, priceRaw: bigint): bigint {
  // value = qty * price * 10^quote_scale / 10^(qty_scale + price_scale)
  return (quoteUnits * 10n ** 13n) / (priceRaw * 1_000_000n);
}

interface Ema {
  span: number;
  value: number | null;
}

function emaStep(e: Ema, close: number): void {
  if (e.value === null) {
    e.value = close;
    return;
  }
  e.value += (2 / (e.span + 1)) * (close - e.value);
}

// --- strategy state (all derived from bars seen and fills reported, nothing else) ---
const closes: number[] = [];
const emaFast: Ema = { span: 12, value: null };
const emaSlow: Ema = { span: 48, value: null };
let scoredBars = 0;
let coreIn = false;
let coreBuyPending: string | null = null;
let coreBuySent = false;
let fillIn = false;
let fillEntry = 0;
let fillHeld = 0;
let fillLastExit = -1_000_000;
let fillQty = 0n;
let fillBuyPending: string | null = null;
let orderSeq = 1;

function pushBar(bar: Bar): void {
  const c = Number(bar.c);
  closes.push(c);
  emaStep(emaFast, c);
  emaStep(emaSlow, c);
}

/** Max close over the bars before the latest one (up to TRAIL_BARS), or null if too few. */
function trailingHigh(): number | null {
  if (closes.length <= GUARD_FROM_BAR) return null;
  const start = Math.max(0, closes.length - TRAIL_BARS - 1);
  let hi = -Infinity;
  for (let i = start; i < closes.length - 1; i++) {
    if (closes[i]! > hi) hi = closes[i]!;
  }
  return hi;
}

await runBars({
  onBatch(state: BarsState, batch) {
    // Settle the previous batch's orders from their fill reports first: a
    // refused buy never opens a leg, and an exit needs the leg's filled qty.
    for (const fill of batch.fills) {
      if (coreBuyPending !== null && fill.client_id === coreBuyPending) {
        if (fill.status === 'filled') {
          coreIn = true;
        } else {
          coreIn = false;
          coreBuySent = false;
        }
        coreBuyPending = null;
      }
      if (fillBuyPending !== null && fill.client_id === fillBuyPending) {
        if (fill.status === 'filled') {
          fillQty = BigInt(fill.qty);
        } else {
          fillIn = false;
          fillQty = 0n;
        }
        fillBuyPending = null;
      }
    }
    for (const bar of batch.bars) {
      if (bar.symbol === SYMBOL) pushBar(bar);
    }
    if (state.warmingUp) return [];
    scoredBars += 1;
    if (closes.length === 0) return [];

    const held = state.positions.get(SYMBOL);
    const heldQty = held === undefined ? 0n : held.qty;
    const closeRaw = BigInt(Math.trunc(closes[closes.length - 1]!));
    const orders: (BuyInput | SellInput)[] = [];

    // Core: buy 90% of cash on the first scored bar.
    if (!coreBuySent) {
      coreBuySent = true;
      const notional = (state.cash * CORE_NUM) / CORE_DEN;
      if (notional >= FILLER_NOTIONAL) {
        const id = `core-${orderSeq++}`;
        coreBuyPending = id;
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
      } else {
        coreBuySent = false;
      }
      return orders;
    }
    if (coreBuyPending !== null) return orders; // wait for the core buy to settle

    // Crash guard: sell everything on a -2% break under the trailing high.
    const hi = trailingHigh();
    if (coreIn && hi !== null) {
      const guard = (BigInt(Math.trunc(hi)) * TRAIL_NUM) / TRAIL_DEN;
      if (closeRaw < guard) {
        coreIn = false;
        fillIn = false;
        fillQty = 0n;
        if (heldQty > 0n) {
          orders.push({ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
        return orders;
      }
    }

    // Re-enter on a new trailing high.
    if (!coreIn && hi !== null) {
      if (closes[closes.length - 1]! >= hi && state.cash >= FILLER_NOTIONAL) {
        const notional = (state.cash * CORE_NUM) / CORE_DEN;
        if (notional >= FILLER_NOTIONAL) {
          const id = `core-${orderSeq++}`;
          coreBuyPending = id;
          coreBuySent = true;
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        }
        return orders;
      }
      return orders;
    }

    if (!coreIn) return orders;

    // Filler leg, $100 at a time, from the cash reserve.
    if (!fillIn) {
      if (fillBuyPending === null && closes.length >= 6 && scoredBars - fillLastExit >= COOLDOWN_BARS) {
        const now = closes[closes.length - 1]!;
        const fiveAgo = closes[closes.length - 6]!;
        const r5 = now / fiveAgo - 1;
        const trendUp = emaFast.value !== null && emaSlow.value !== null && emaFast.value > emaSlow.value;
        if (r5 <= -MOVE_BPS || (trendUp && r5 >= MOVE_BPS)) {
          if (state.cash >= FILLER_NOTIONAL) {
            fillIn = true;
            fillEntry = now;
            fillHeld = 0;
            fillQty = 0n;
            const id = `fill-${orderSeq++}`;
            fillBuyPending = id;
            orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: FILLER_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
          }
        }
      }
    } else if (fillBuyPending === null) {
      fillHeld += 1;
      const now = closes[closes.length - 1]!;
      const ret = now / fillEntry - 1;
      if (ret >= REV_BPS || ret <= -STOP_BPS || fillHeld >= HOLD_MAX) {
        fillIn = false;
        fillLastExit = scoredBars;
        // Sell the larger of the leg's filled qty and $102-worth at the latest
        // close, so the exit always clears the $100 minimum notional.
        let sellQty = qtyForWorth(EXIT_MIN_WORTH, closeRaw);
        if (fillQty > sellQty) sellQty = fillQty;
        if (sellQty > heldQty) sellQty = heldQty;
        fillQty = 0n;
        if (sellQty > 0n) {
          orders.push({ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
    }
    return orders;
  },
});
