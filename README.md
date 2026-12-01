# btc-race-4h-20261201-1000-entry

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/Richat1801/btc-race-4h-20261201-1000-entry/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/Richat1801/btc-race-4h-20261201-1000-entry/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Drift Rider II — a BTC scalp bot for make.fun's 4-hour cbBTC race on 1-minute bars.

The idea, found by backtesting the kit's frozen 24-hour dev window (1,440 bars, 30 Nov 10:00Z – 1 Dec 10:00Z) with a simulator mirroring the kit's fill model: the window drifts +2.90% (buy-and-hold nets +$26.98 after costs) while 1-minute log returns are ~7.5 bps of noise, so every fast EMA-cross, breakout and Bollinger system tested lost money. The window's only real profit is its slow drift, so the core buys 90% of cash above a $110 reserve on the first bar and holds, with a -2% trailing crash guard (240-bar high, armed from bar 30) that sells everything and re-enters on a new high.

A $110 minimum-size filler leg buys sharp 5-bar dips (-7 bps, always) and trend-gated rips (+7 bps while EMA(12) > EMA(48)), exiting on +30 bps, -25 bps or after 15 bars, with a 5-bar cooldown between legs. The filler runs whether or not the core is in — the original version gated it behind the core, so after a guard sell the bot sat idle for hundreds of bars and the re-entry then spent 90% of cash, leaving no reserve: the worst 240-bar slice of the dev window had 0 trades, a guardrail fail on a quiet race window. Core buys now keep the $110 reserve in cash, and each exit sells exactly the leg's qty (a $110 leg stays above the $100 minimum at the -25 bps stop) instead of $102-worth, which used to cannibalise ~$2 of core per leg. Leg economics measured on dev: REV legs average +$0.25, TIMEOUT -$0.13, STOP -$0.53.

Verified with the kit's own grade-local grader (--driver process, run twice, byte-identical): **net PnL +$4.55, 158 trades, max drawdown 2.65%, 0 rejected, guardrails met** — worst 240-bar slice 22 trades, so the 20-trade guardrail clears with margin in every slice of the window.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout (Node 22, standard library plus the vendored shim in `vendor/`). To grade it on the dev window with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=dss38k9p&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
