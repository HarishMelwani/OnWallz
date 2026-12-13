#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

aztec compile --workspace
cp target/onwallz_contract-OnWallz.json frontend/src/artifacts/onwallz.json
node frontend/scripts/check-artifact.mjs --write
echo "artifact synced"
