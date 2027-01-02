# Project 10 — Equity research gate (2027-01-02)

**Status: research candidate only. Backtesting mechanics passed synthetic checks; no empirical backtest has yet been performed. No VPS or brokerage changes. No order submission code.**

## Repository isolation

This directory is an independent Python research subproject within the existing Project 9 repository. Run commands from this directory only. Existing Node.js code and deployments remain unchanged. The separate capital overlay is described in [CAPITAL_PROTECTION.md](CAPITAL_PROTECTION.md). Use ignored local .data/ for all private datasets and reports; never commit keys or licensed data. No service or brokerage execution exists.

## Evidence
- Moskowitz, Ooi & Pedersen (2012), *Time Series Momentum*, Journal of Financial Economics: positive own-return persistence over roughly 1–12 months for 58 futures and forward markets, including equity indexes. This is economic support for trend following, NOT a direct result for this equity ETF implementation. https://doi.org/10.1016/j.jfineco.2011.11.003
- Hurst, Ooi & Pedersen (2017), *A Century of Evidence on Trend-Following Investing*: long historical evidence across multiple asset classes, but not independent validation of the specific strategy. https://www.aqr.com/Insights/Research/Journal-Article/A-Century-of-Evidence-on-Trend-Following-Investing
- Clare et al. (2013), *Breaking into the blackbox: Trend following, stop losses and the frequency of trading — The case of the S&P500*: reports positive historical results for simple moving-average rules; monthly decision rules did better than higher frequency in their study. https://doi.org/10.1057/jam.2013.11
- Daniel & Moskowitz, *Momentum Crashes*: sharp rebounds after market declines can be dangerous for momentum exposures. This is primarily evidence on momentum portfolios, not a direct test of our ETF rules. https://www.nber.org/papers/w20439
- Alpaca historical SIP data, feed access, adjustments, and calendar/clock: https://docs.alpaca.markets/us/docs/market-data-faq ; https://docs.alpaca.markets/us/reference/stockbars ; https://alpaca.markets/sdks/python/trading.html
- Paper trading limitations (regulatory fees, dividends, market impact, borrow fees, and execution approximation): https://docs.alpaca.markets/us/v1.4.2/docs/paper-trading

## Frozen research hypothesis P10 v0.1
Daily completed bars, four fixed liquid broad equity ETFs (SPY, QQQ, IWM, DIA); ETF exposure is correlated, not four independent sources of risk. Evaluate the previous trading session's close, compare SPY to its 200-session simple moving average, and calculate each ETF's 126-session trailing total-return-adjusted price momentum.

| Market regime | Rule | Candidate exposure |
| --- | --- | --- |
| Bull | SPY > 101% of SMA200 | Long only ETFs with positive trailing momentum; target 20% of equity each, max 80% target gross |
| Bear | SPY < 99% of SMA200 | Short only ETFs with negative trailing momentum; target 10% each, max 40% target gross |
| Neutral | Within band | Cash |
| Benchmark | Same regime rule | Long/cash, no short exposure |

Act at NEXT session's open; do not trade at the signal close. Rebalance on any target-state change, not on each time tick. Holdings otherwise drift. The long/cash candidate is an ablation to isolate whether adding shorts contributes value. Passive controls: SPY buy-and-hold at 100% target exposure; fixed four-ETF buy-and-hold at 80% initial exposure and 20% cash. These are research assumptions, not selected production risk limits.

## Pre-registered evaluation
- Alpaca daily historical SIP, adjustment=all, 2016 through 2026. 2016 warmup. Windows: 2017–2020 development, 2021–2023 validation, 2024–2026 holdout, 2017–2026 descriptive total. No tuning on holdout, no rule changes made based on outcomes without declaring a new version and acquiring new future data. This is a retrospective holdout, not a truly blind test.
- Base friction: 5 bps estimated combined spread/slippage + 1 bp fee proxy = 6 bps per traded notional, 2% annualized simulated stock-borrow cost. Stress friction: 15 + 3 = 18 bps and 5% borrow. These are assumptions, not Alpaca quoted charges; calendar-day carry includes weekends.
- Report actual annualized net return, drawdown, zero-cash-rate Sharpe, volatility, turnover, exposure and order count. Require positive net holdout CAGR under both cost assumptions, no excessive drawdown (proposed ceiling 20%), risk-adjusted and absolute comparisons against controls, and material improvement from adding shorts versus long/cash in stressed drawdowns without worse whole-window risk-adjusted return. Reject or revise candidate if shorts do not add value. The metrics alone provide preliminary evidence rather than statistically guaranteed edge.
- Separately require rolling period/regime attribution, sensitivity tests without optimizing parameters, financial feasibility checks, longer history including 2008, verified borrowability history, and paper forward execution before any live consideration. This first script is a signal test, not a production-ready simulator or full capital-risk model.

## Run locally or on the VPS, without touching Project 9
Python 3.9+ standard library only, no pip installs. Place kit in its own directory; do not use Project 9's environment, keys or service. Never post keys in chat or commit files containing credentials.

Run mechanical tests:
```bash
python3 -B -m unittest -v
```

If you have an Alpaca **paper** account and its own API keys, enter them in a secure local shell without putting literal values in shell history (Bash example):
```bash
read -rsp "Project 10 paper key ID: " PROJECT10_ALPACA_KEY_ID; echo
read -rsp "Project 10 paper secret key: " PROJECT10_ALPACA_SECRET_KEY; echo
export PROJECT10_ALPACA_KEY_ID PROJECT10_ALPACA_SECRET_KEY
mkdir -p .data
python3 fetch_alpaca.py .data/equity_daily.csv
unset PROJECT10_ALPACA_KEY_ID PROJECT10_ALPACA_SECRET_KEY
python3 validate.py .data/equity_daily.csv --output .data/results.json
python3 protected_backtest.py .data/equity_daily.csv --output .data/protected_results.json
```
The downloader calls only historical bars and the read-only paper market calendar; it verifies every symbol has every calendar date and never prints keys. It may reject the request if data permissions or network access are unavailable. Use no live keys. Supply results.json plus the data provenance for review, not credentials. Alternatively input your own CSV with columns symbol,date,open,close and verified adjusted OHLC / exchange calendar coverage. The offline validator checks aligned dates but cannot independently verify arbitrary CSV calendars.

### Known limitations
This kit has no broker connection for execution, no orders, no deployment, no systemd service, no production kill switch. Modeled adjusted units are synthetic, and actual distributions, cash interest, taxes, hard-to-borrow/recall, slippage around the open, fractional share eligibility, broker margin, and runtime risk caps require separate modeling before any execution. An entry allocation cap is not a continuously enforced position cap. It does not simulate order fills or stop-loss execution. Short results are hypothetical because historical borrowability is not supplied. Costs are modeled proxies, not actual quotes. Historical data download could not be executed in this environment (DNS restricted); no net performance claims can be made.

### Verification performed locally
Five unit tests: prior-close-only input; negative trend and long/cash distinction; flat regime and insufficient lookback; transaction friction; borrow-cost sensitivity. Synthetic mechanics only.
