#!/bin/sh
# Runs edge and hub from this checkout without installing anything. Stop with Ctrl+C.
# Usage: scripts/run-local.sh [SOURCE] [LISTEN]
#   scripts/run-local.sh                                          simulator, this computer only
#   scripts/run-local.sh soapy:driver=rtlsdr 0.0.0.0:8080         real receiver, reachable in your network
set -eu
cd "$(dirname "$0")/.."
mkdir -p data
[ -f data/secret ] || (umask 077; openssl rand -hex 24 > data/secret)
SDRDECK_EDGE_SECRET=$(cat data/secret); export SDRDECK_EDGE_SECRET
export SDRDECK_SOURCE="${1:-sim}" SDRDECK_LISTEN="${2:-127.0.0.1:8080}"
export SDRDECK_CENTER="${SDRDECK_CENTER:-98000000}" SDRDECK_RATE="${SDRDECK_RATE:-2000000}"
target/release/sdrdeck-edge & edge=$!
trap 'kill $edge 2>/dev/null || true' EXIT INT TERM
target/release/sdrdeck-hub
