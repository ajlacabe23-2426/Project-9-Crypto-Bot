#!/usr/bin/env bash
# Opt-in, unprivileged Ubuntu cron. No ports, account access or exchange keys.
set -euo pipefail
umask 077
export LC_ALL=C
fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ "$EUID" != 0 ]] || fail "Use your unprivileged research account."
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
cd "$root"
state="$HOME/.project9-crypto-paper"
[[ "$root" =~ ^/[a-zA-Z0-9_./-]+$ && "$HOME" =~ ^/[a-zA-Z0-9_./-]+$ ]] || fail "Use a simple absolute path."
[[ ! -L "$state" ]] || fail "Refusing a state symlink."
mkdir -p "$state"
[[ -O "$state" && "$(stat -c %a "$state")" == 700 ]] || fail "Check private directory ownership and permissions."
exec 9>"$state/observer.lock"
flock -w 35 9 || fail "Another paper check is running."
action="${1:-status}"
case "$action" in
  tick) [[ $# == 2 ]] || fail "Missing scheduled revision." ;;
  start|status|stop|once) [[ $# -le 1 ]] || fail "Unexpected arguments." ;;
  *) fail "Usage: bash deploy/digitalocean/paper.sh start|status|once|stop" ;;
esac

marker='# project9-crypto-paper-v1'
read_jobs() {
  command -v crontab >/dev/null || fail "User crontab unavailable."
  if ! crontab -l > "$temp/jobs" 2>"$temp/error"; then
    grep -qxF "no crontab for $(id -un)" "$temp/error" || fail "Cannot read crontab. Left unchanged."
    : > "$temp/jobs"
  fi
  if grep -F "$marker" "$temp/jobs" | grep -Ev '^7 \* \* \* \* PATH=[a-zA-Z0-9_./:-]+ /bin/bash /[a-zA-Z0-9_./-]+/deploy/digitalocean/paper.sh tick [0-9a-f]{40} # project9-crypto-paper-v1$' >/dev/null; then
    fail "Unexpected use of the paper marker. Review crontab before editing."
  fi
  [[ "$(grep -Fc "$marker" "$temp/jobs" || true)" -le 1 ]] || fail "Duplicate schedules need review."
}
if [[ "$action" == start || "$action" == stop ]]; then
  [[ "$action" != stop ]] || touch "$state/paused"
  temp="$(mktemp -d "$state/cron.XXXXXXXX")"
  trap 'rm -f "$temp/jobs" "$temp/error" "$temp/next"; rmdir "$temp"' EXIT
  read_jobs
  if [[ "$action" == stop ]]; then
    if grep -Fq "$marker" "$temp/jobs"; then
      awk -v marker="$marker" 'index($0,marker)==0' "$temp/jobs" > "$temp/next"
      crontab "$temp/next"
      read_jobs
      if grep -Fq "$marker" "$temp/jobs"; then fail "Paused but cron removal failed."; fi
    fi
    echo "Paper observer stopped. Journal preserved."
    exit 0
  fi
fi
if [[ "$action" == tick ]]; then
  [[ ! -e "$state/paused" ]] || exit 0
  exec > "$state/latest-check.log" 2>&1
  date -u +%FT%TZ
fi
sha="$(git rev-parse --verify HEAD)"
if [[ "$action" == tick && "$2" != "$sha" ]]; then fail "Scheduled revision changed."; fi
if [[ "$action" != status ]]; then
  changes="$(git status --porcelain)"
  [[ -z "$changes" ]] || fail "Use a clean, dedicated checkout."
fi
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) fail "Unsupported architecture." ;;
esac
node="$HOME/.local/opt/node-v24.22.3-linux-$arch/bin/node"
if [[ ! -x "$node" ]]; then node="$(command -v node)" || fail "Project Node runtime missing."; fi
run() {
  env -i HOME="$HOME" PATH=/usr/bin:/bin "$node" scripts/observe-crypto-paper.mjs "$1" "$sha"
}
case "$action" in
  status)
    if [[ -e "$state/paused" ]]; then echo "Paused."; fi
    if command -v crontab >/dev/null; then
      crontab -l 2>/dev/null | grep -F "$marker" || echo "No visible paper schedule."
    fi
    if [[ -f "$state/latest-check.log" ]]; then head -n 2 "$state/latest-check.log"; fi
    run status ;;
  tick) run tick ;;
  once|start)
    if [[ "$action" == start ]]; then
      systemctl is-active --quiet cron || fail "Ubuntu cron is not active."
      [[ "$node" =~ ^/[a-zA-Z0-9_./-]+$ ]] || fail "Use a simple Node path."
      job="7 * * * * PATH=$(dirname "$node"):/usr/bin:/bin /bin/bash $root/deploy/digitalocean/paper.sh tick $sha $marker"
      if grep -Fq "$marker" "$temp/jobs"; then
        grep -Fxq "$job" "$temp/jobs" || fail "A different revision is scheduled. Review it first."
      fi
    fi
    if [[ -e "$state/initialized" ]]; then
      run tick
    else
      run init
      touch "$state/initialized"
    fi
    if [[ "$action" == start ]]; then
      read_jobs
      if ! grep -Fq "$marker" "$temp/jobs"; then
        cp "$temp/jobs" "$temp/next"
        printf '\n%s\n' "$job" >> "$temp/next"
        crontab "$temp/next"
        read_jobs
      fi
      grep -Fxq "$job" "$temp/jobs" || fail "Schedule could not be verified."
      rm -f "$state/paused"
      echo "Paper only. User cron entry verified for minute 07 each hour."
    fi ;;
esac
