#!/usr/bin/env bash
# Puts the ATS export bot on this Mac: copies it to ~/ats-bot and starts it at 12 PM and 8 PM, Monday to Friday.
#   bash ats-bot/setup.sh             install or update (keeps the sign-in)
#   bash ats-bot/setup.sh uninstall   remove the schedule, the bot and its saved sign-in
set -euo pipefail
LABEL=com.retjghub.ats-export-bot; DIR="$HOME/ats-bot"; PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SRC="$(cd "$(dirname "$0")" && pwd)"; LAUNCHCTL="${ATS_BOT_LAUNCHCTL:-launchctl}"; NPM="${ATS_BOT_NPM:-npm}"

if [ "${1:-}" = uninstall ]; then
  "$LAUNCHCTL" bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"; rm -rf "$DIR"
  echo "Removed the schedule, the bot and its saved sign-in."; exit 0
fi

[ "$SRC" != "$DIR" ] || { echo "Run setup.sh from the Hub repo, not from $DIR." >&2; exit 1; }
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node is not installed. Get it from https://nodejs.org, then run this again." >&2; exit 1; }
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 20 ] || { echo "Node 20 or newer is needed; this Mac has $("$NODE" -v)." >&2; exit 1; }
[ -d "/Applications/Google Chrome.app" ] || { echo "Google Chrome is not in Applications." >&2; exit 1; }
# launchd starts jobs by this Mac's own clock, and the bot refuses to run outside its Eastern slots.
[ "$(date +%z)" = "$(TZ=America/New_York date +%z)" ] || { echo "This Mac is not on Eastern time. Change it in System Settings > General > Date & Time." >&2; exit 1; }

mkdir -p "$DIR/logs" "$HOME/Library/LaunchAgents"; chmod 700 "$DIR"
cp "$SRC/bot.mjs" "$SRC/package.json" "$DIR/"
(cd "$DIR" && "$NPM" install --omit=dev --no-audit --no-fund --silent)

starts=""
for day in 1 2 3 4 5; do for hour in 12 20; do
  starts="$starts    <dict><key>Weekday</key><integer>$day</integer><key>Hour</key><integer>$hour</integer><key>Minute</key><integer>0</integer></dict>
"
done; done
cat > "$PLIST" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string><string>-i</string><string>$NODE</string><string>$DIR/bot.mjs</string><string>run</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>StartCalendarInterval</key><array>
$starts  </array>
  <key>StandardOutPath</key><string>$DIR/logs/launchd.log</string>
  <key>StandardErrorPath</key><string>$DIR/logs/launchd.log</string>
</dict></plist>
XML
"$LAUNCHCTL" bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
"$LAUNCHCTL" bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed in $DIR. It will run at 12 PM and 8 PM, Monday to Friday."
echo "Next: node ~/ats-bot/bot.mjs signin   (sign in to SkuStack in the window that opens)"
echo "Then: node ~/ats-bot/bot.mjs practice"
