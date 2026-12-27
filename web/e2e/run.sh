#!/bin/bash
# Tries the pages in a real browser, against a hub with the simulated receiver.
# Usage: web/e2e/run.sh DIRECTORY_WITH_THE_PROGRAMS   (after "npm run build")
# Chromium: npx playwright install chromium
set -u
cd "$(dirname "$0")/../.."
bin=$(realpath "$1"); dir=$(mktemp -d)
export SDRDECK_EDGE_SECRET=test-secret-0123456789
SDRDECK_SOURCE=sim SDRDECK_CENTER=98000000 SDRDECK_RATE=2000000 "$bin/sdrdeck-edge" --listen 127.0.0.1:17373 >"$dir/edge.log" 2>&1 & edge=$!
# Another receiver in the network; the program for local ones is started by the hub.
SDRDECK_SOURCE=sim "$bin/sdrdeck-edge" --listen 127.0.0.1:17374 >"$dir/extra.log" 2>&1 & extra=$!
export SDRDECK_EDGE_PROGRAM="$bin/sdrdeck-edge"
SDRDECK_EDGE=127.0.0.1:17373 SDRDECK_LISTEN=127.0.0.1:18080 SDRDECK_PUBLIC_LISTEN=127.0.0.1:18081 SDRDECK_BEAST_LISTEN=127.0.0.1:31005 \
  SDRDECK_DATA="$dir/data" SDRDECK_WEB=web/dist SDRDECK_PLUGINS=plugins "$bin/sdrdeck-hub" >"$dir/hub.log" 2>&1 & hub=$!
trap 'kill $edge $extra $hub 2>/dev/null' EXIT
code=
for _ in $(seq 60); do
  code=$(grep -oE 'setup code [0-9]{6}' "$dir/hub.log" | grep -oE '[0-9]{6}') && break
  sleep .5
done
[ -n "$code" ] || { cat "$dir/hub.log"; echo "the hub did not start"; exit 1; }
BASE=http://127.0.0.1:18080 PUBLIC=http://127.0.0.1:18081 CODE=$code timeout 480 node web/e2e/pages.mjs
result=$?
[ $result = 0 ] || tail -n 20 "$dir/hub.log" "$dir/edge.log"
exit $result
