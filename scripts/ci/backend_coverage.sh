#!/usr/bin/env bash
# 合并所有后端分片并运行覆盖率闸门。
set -euo pipefail

root=$(git rev-parse --show-toplevel)
reports="$root/ci-download"
cd "$root"
PYTHONPATH=scripts:scripts/gates uv run --project server python -m ci.verify_reports \
  backend "$reports" "$GITHUB_RUN_ATTEMPT" "$CI_PROFILE" .ci-test-timings.json

report_names=(lib timeseries collectwire llmcore auth collector realtime assistant hierarchy knowledge deployment)
for name in "${report_names[@]}"; do
  cp "$reports/backend-$GITHUB_RUN_ATTEMPT-rest-1/$name-coverage.xml" .
done

merge_suite() {
  local suite=$1
  local inputs=("$reports/backend-$GITHUB_RUN_ATTEMPT-$suite-"*/coverage.data)
  (
    cd "$root/server/services/$suite-server"
    export COVERAGE_FILE="$root/$suite-combined.data"
    uv run coverage combine "${inputs[@]}"
    uv run coverage xml -o "$root/$suite-coverage.xml"
  )
}

merge_suite platform
merge_suite opcua

for suite in lib timeseries collectwire llmcore; do
  uv run --project server python scripts/gates/check_coverage.py "$suite" "$suite-coverage.xml"
done
for suite in auth platform opcua collector realtime assistant knowledge hierarchy; do
  name="$suite-server"
  if [[ "$suite" == realtime ]]; then name=realtime-hub; fi
  if [[ "$suite" == assistant ]]; then name=ai-assistant; fi
  uv run --project server python scripts/gates/check_coverage.py "$name" "$suite-coverage.xml"
done

bash scripts/ci/diff_coverage.sh \
  lib-coverage.xml timeseries-coverage.xml collectwire-coverage.xml \
  llmcore-coverage.xml auth-coverage.xml platform-coverage.xml \
  opcua-coverage.xml collector-coverage.xml realtime-coverage.xml \
  assistant-coverage.xml knowledge-coverage.xml hierarchy-coverage.xml \
  deployment-coverage.xml
