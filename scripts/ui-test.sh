#!/usr/bin/env bash
# Runs the watch UI test on a watchOS simulator against the helper's demo mode (fake data, no real
# agents). Run it on a Mac with Xcode and Node 22+, after `cd helper && npm install`.
# Screenshots land in watch/build/ui-shots/. Set T3_WATCH_SIM to a simulator ID to choose one.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${T3_WATCH_PORT:-8788}"
LOG="$(mktemp -t t3watch-demo.XXXXXX)"

SIM="${T3_WATCH_SIM:-$(xcrun simctl list devices available | sed -nE 's/^ *Apple Watch.*\(([0-9A-F-]{36})\).*/\1/p' | head -1)}"
[ -n "$SIM" ] || { echo "No watchOS simulator found. Add one in Xcode > Settings > Components."; exit 1; }

(cd "$ROOT/helper" && T3_WATCH_PORT=$PORT exec npx tsx src/demo.ts) >"$LOG" 2>&1 &
DEMO=$!
trap 'kill "$DEMO" 2>/dev/null' EXIT
CODE=
for _ in $(seq 1 15); do
  CODE=$(sed -nE 's/^Pairing code: ([0-9]{6})$/\1/p' "$LOG")
  [ -n "$CODE" ] && break
  sleep 1
done
[ -n "$CODE" ] || { echo "demo helper did not start"; cat "$LOG"; exit 1; }

cd "$ROOT/watch" || exit 1
rm -rf build/ui.xcresult build/ui-shots
TEST_RUNNER_PAIR_CODE=$CODE xcodebuild test \
  -project T3Watch.xcodeproj -scheme T3Watch \
  -destination "platform=watchOS Simulator,id=$SIM" \
  -derivedDataPath build/sim -resultBundlePath build/ui.xcresult \
  -collect-test-diagnostics never \
  CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= "T3_HELPER_BASE_URL=http://127.0.0.1:$PORT" \
  2>&1 | grep -E 'error:|Test Case|TEST (SUCCEEDED|FAILED)|\*\* ' | cut -c1-400
STATUS=${PIPESTATUS[0]}
xcrun xcresulttool export attachments --path build/ui.xcresult --output-path build/ui-shots >/dev/null 2>&1
echo "screenshots: $ROOT/watch/build/ui-shots"
exit "$STATUS"
