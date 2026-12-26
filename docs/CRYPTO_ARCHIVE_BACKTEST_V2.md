# Offline archival portfolio backtest V2

Research-only additive module; no broker/exchange credentials, provider calls, live
orders, scheduler or paper journal integration. Production remains NO_GO. The
existing public-feed historical study, fixed breakout classifier and per-unit
return contract are unchanged. No claim of predictive edge or authentic data.

## Usage

Use a clean reviewed checkout and the project's supported patched Node runtime.
Supply a local permitted Kraken daily OHLCVT CSV (XBTUSD_1440.csv,
BTCUSD_1440.csv or ETHUSD_1440.csv). The operator must verify pair, source,
archive integrity, rights and that every requested UTC daily candle has closed.
The completed-through date is an operator assertion, not a provider attestation.
A filename alone does not authenticate the pair. CSV must be headerless, ordered,
with Unix seconds, open, high, low, close, volume, trades. Scientific notation is accepted for finite nonnegative volume only (nonzero underflow is rejected). Missing days in the
selected range cause rejection; missing older days outside it do not. No data
download, interpolation or overwrite occurs.

```sh
node --test tests/crypto-backtest-v2.test.mjs
node scripts/backtest-crypto-v2.mjs --input /path/XBTUSD_1440.csv \
  --pair BTC/USD --from 2020-01-01 --through 2026-09-30 \
  --completed-through 2026-09-30 --confirm-permitted
```

The first 49 selected observations warm up the existing 20-high/50-SMA
classifier; by default the first evaluation day is the fiftieth bar. Optionally
specify --evaluation-from YYYY-MM-DD with at least 49 preceding bars in the
selected archive range. An evaluation starts flat with new capital and cannot
carry positions from previous phases. --through is inclusive and excludes
signals whose planned exit is later than that date.

Optional flags: --capital (default 10000), --allocation (0 < fraction <= 1,
default 1), --holding (1–30 days, default 5), --fee-bps and --slippage-bps
(0–250 each, default 10). One long position per independent asset. A signal at
the completed close queues the next open entry; sizing happens only at that open.
Close liquidation occurs on the scheduled fifth subsequent close by default.
An exit close may also generate a new signal for a later open. No leverage,
shorting, stops, liquidity assumptions or actual fills. The locked classifier is
not replaced with optimized variants.

Daily equity is cash plus estimated liquidation proceeds including adverse exit
costs; it is sampled once per evaluated UTC day, even when flat. Drawdown uses
the initial balance and daily marks, not intraday extrema. Sharpe uses sample
daily volatility, Sortino uses root mean square negative daily returns, both
annualize with 365 days and zero risk-free rate. Undefined ratios are null.
CAGR uses the number of evaluated daily returns. Dollar profit factor uses
realized net simulated dollars; exposure counts days with a position held
during that day, including exit days. Comparison is buy-and-hold with identical
costs and evaluation date range. No cash interest. This is not a combined
portfolio, walk-forward optimizer or prospective trial.

The CLI emits JSON to stdout with exact archive and canonical candle SHA-256,
configuration, equity marks, events and trade journal. Persist a private report
with a clean checkout's full commit SHA, never in the public repository.
Use a fresh filename and restrictive umask; do not overwrite prior evidence.
The program intentionally does not write files or access network services.

## Verification scope

Focused synthetic regression tests check event order, fixed-rule parity,
fees, allocation, losses while open, daily risk, non-overlap, censored tail,
prefix invariance, deterministic replay, archive validation, a 2465-bar
fixture, cost stress, benchmark and CLI refusal of non-research flags.
Run npm run check for the inherited repository suite and inspect CI at the
exact candidate revision. Real archive results and paper observer behavior
require separate VPS verification; do not promote to live trading.
