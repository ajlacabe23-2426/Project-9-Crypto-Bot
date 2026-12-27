# Project 9 · Private paper dashboard

This single-operator viewer reads the existing seven-market paper experiment. It runs independently of the timer and has no provider, broker, order, write, recovery or strategy controls. Production remains NO_GO.

## Open privately

Use a trusted device and a trusted server. From a Mac terminal, substitute the SSH host for the droplet. Check its identity before accepting the connection. Keep the session open. A phone needs an SSH client with equivalent loopback forwarding and a browser on the same device. Do not open an inbound firewall port.

```sh
ssh -tt -o ExitOnForwardFailure=yes -L 127.0.0.1:9179:127.0.0.1:9179 botadmin@YOUR_DROPLET
```

On the remote Bash prompt as the private data owner, replace the placeholder with the reviewed 40-character PR head. Use a fresh checkout separate from all scheduled code and state. The commands create only an isolated checkout and temporary test fixtures. Adapt the Node path to your approved installation.

```bash
(
  set -euo pipefail
  umask 077
  EXPECTED=REPLACE_WITH_REVIEWED_SHA
  [[ "$EXPECTED" =~ ^[0-9a-f]{40}$ ]]
  export PATH="$HOME/.local/opt/node-v24.22.3-linux-x64/bin:$PATH"
  work=$(mktemp -d "$HOME/project9-view-XXXXXXXX")
  git clone --single-branch --branch feat/crypto-paper-dashboard-v1 \
    https://github.com/ajlacabe23-2426/Project-9-Crypto-Bot.git "$work"
  cd "$work"
  test "$(git rev-parse HEAD)" = "$EXPECTED"
  node --test tests/crypto-dashboard-v1.test.mjs
  shopt -s nullglob
  cycle=("$HOME"/project9-prospective-????????)
  data=("$HOME"/project9-market-data-????????)
  [[ ${#cycle[@]} == 1 && ${#data[@]} == 1 ]]
  [[ -f "${cycle[0]}/config.json" && -d "${data[0]}" ]]
  exec node scripts/serve-crypto-dashboard-v1.mjs \
    --cycle-dir "${cycle[0]}" --snapshot-dir "${data[0]}"
)
```

Open the full link printed in the private terminal on the forwarded device. The viewer requires owned, canonical private directories and an interactive terminal. Keep the session link private. Avoid recording the terminal, sharing your clipboard or capturing the URL in screenshots. Anyone with access to that link and port can read this session. Its random bearer key lives for one server process. The page removes the fragment and keeps the key in memory. Use the refresh button within the app. A browser reload requires the original link. Use a private browser window, a dedicated local port and no reverse proxy. Close the tab before ending the tunnel.

## Read the screen

- **Overview** shows net simulated equity, daily change, cash, marked exposure, maximum daily drawdown and recent events. The range changes the chart only. The BTC line starts with the same simulated capital at the first evaluation open and tracks closes before costs. Use arrow keys on the chart or touch a point.
- **Positions** shows liquidation marks, open P&L after modeled costs, pending signals and the current rules. Exposure can move after entry.
- **Journal** filters closed trades and activity by market. All dates use UTC. A signal can be rejected. No trade is required for a successful daily cycle.
- **Bell** opens the latest 50 events in this server process. Enable optional local browser alerts per tab. A supported browser and permission are required. The browser can suppress or delay notifications. No email, SMS or background push. Closing the server loses the inbox. The ledger remains intact.

The server inspects every minute. The browser polls every minute and on return to the tab. The refresh button rereads the latest inspection. Persistent locks alert after two observations. State changes, recovery, a drawdown halt, new completed days and observed entries, exits and rejections appear in the inbox. Starting the viewer on an existing portfolio does not replay past alerts. Connection loss and restoration can generate local browser notices. A stopped process cannot monitor itself.

## Acceptance and rollback

Run the tests above under patched Node. The optional Chromium check needs a working browser on PATH. Verify that the bare address shows a locked screen. Open the private link, check the expected UTC date and compare the totals to the local operations report. Before the first completed day expect a waiting screen. During the schedule window data may be pending. After 00:30 UTC an overdue close requires review. A lock, stale data, failed cycle or mismatched replay hides balances at inspection. A suspended tab can show an old screen until it reconnects. Check the time of inspection.

Verify the chart, journal, keyboard navigation, filters and alert permission on the intended device. Confirm the service journal and checkpoint separately after the timer fires. Preserve all locks and snapshots on errors. Do not backfill a missed prospective session. To roll back, close the tab, press Ctrl+C in the viewing terminal, then exit SSH. No timer or ledger changes are needed. Paper results do not establish profitability.
