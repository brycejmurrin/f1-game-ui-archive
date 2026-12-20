#!/usr/bin/env bash
# install-chromium.sh — install Playwright's Chromium and its system deps, robust to third-party apt repos.
#
#   (cd f1-game && bash "$GITHUB_WORKSPACE/scripts/ops/install-chromium.sh")
#
# Run from the f1-game checkout (after npm ci): it runs f1-game's pinned `npx playwright install
# --with-deps chromium`. That runs `apt-get update`, and one failing source fails the whole update
# (exit 100). Run 50692087451 lost a snapshot to packages.microsoft.com answering 403 for InRelease.
# Playwright's deps all come from the Ubuntu archive, so on a CI runner this first moves every other
# list in /etc/apt/sources.list.d aside (to /etc/apt/sources.list.d.disabled/; ubuntu.sources and
# ubuntu*.list stay), then retries the install once after a short pause.
# Off CI (no GITHUB_ACTIONS, or no passwordless sudo) it leaves apt alone.
set -uo pipefail

LISTS=/etc/apt/sources.list.d
PARKED=/etc/apt/sources.list.d.disabled
RETRY_SLEEP="${INSTALL_CHROMIUM_RETRY_SLEEP:-30}"

if [ "${GITHUB_ACTIONS:-}" = "true" ] && [ -d "$LISTS" ] && sudo -n true 2>/dev/null; then
  for f in "$LISTS"/*.list "$LISTS"/*.sources; do
    [ -e "$f" ] || continue
    case "$(basename "$f")" in ubuntu.sources | ubuntu*.list) continue ;; esac
    sudo mkdir -p "$PARKED" && sudo mv "$f" "$PARKED/" && echo "apt: disabled third-party source $(basename "$f")"
  done
fi

for attempt in 1 2; do
  npx playwright install --with-deps chromium && exit 0
  rc=$?
  [ "$attempt" = 2 ] && { echo "::error::playwright install failed twice (exit $rc)"; exit "$rc"; }
  echo "::warning::playwright install failed (exit $rc); retrying once in ${RETRY_SLEEP}s"
  sleep "$RETRY_SLEEP"
done
