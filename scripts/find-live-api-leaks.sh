#!/usr/bin/env bash
# Which browser checks would reach the live API? Runs each scripts/browser-*.mjs (or the ones named) with
# api.retjghub.com resolved to a LOCAL listener, and prints how many connections each made to it. Anything but 0 is a
# check whose page sends something past its mock: a fetch handed to the real network, an <img>, a beacon.
# Nothing reaches production: Chrome is told the host is 127.0.0.1:8443, where scripts/lib/api-trap.mjs counts and
# drops every connection. A passing check can still leak (two did, 108 connections each, 2026-12-17), so a check's own
# result says nothing about this. Fix a leak with scripts/lib/no-live-api.mjs.
#
#   bash scripts/build.sh
#   PLAYWRIGHT_CHROMIUM=<chrome> bash scripts/find-live-api-leaks.sh [browser-x.mjs …]
#   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
#
# Checks run one at a time (they share fixed ports). Exit status 1 if any check leaked.
set -uo pipefail
cd "$(dirname "$0")/.."
REAL="${PLAYWRIGHT_CHROMIUM:?set PLAYWRIGHT_CHROMIUM to a Chrome or Chromium binary}"
TMP=$(mktemp -d)
printf '#!/bin/bash\nexec "%s" --host-resolver-rules="MAP api.retjghub.com 127.0.0.1:8443" "$@"\n' "$REAL" > "$TMP/chrome"
chmod +x "$TMP/chrome"
node scripts/lib/api-trap.mjs "$TMP/count" & TRAP=$!
disown $TRAP
trap 'kill $TRAP 2>/dev/null; rm -rf "$TMP"' EXIT
sleep 1
files=("$@"); [ ${#files[@]} -eq 0 ] && files=(scripts/browser-*.mjs)
leaks=0
for f in "${files[@]}"; do
  [[ $f == scripts/* ]] || f="scripts/$f"
  before=$(cat "$TMP/count")
  PLAYWRIGHT_CHROMIUM="$TMP/chrome" node "$f" > "$TMP/log" 2>&1 < /dev/null; code=$?
  n=$(( $(cat "$TMP/count") - before ))
  [ "$n" -gt 0 ] && leaks=$((leaks + 1))
  own=$(grep -E 'passed|FAILED|failed' "$TMP/log" | tail -1 | cut -c1-40)
  printf '%-44s live-API connections %-4s exit %-3s %s\n' "$(basename "$f")" "$n" "$code" "$own"
done
echo "$leaks leaking check(s)"
[ "$leaks" -eq 0 ]
