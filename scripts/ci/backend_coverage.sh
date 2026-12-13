#!/usr/bin/env bash
# 合并所有后端分片并运行覆盖率闸门。
set -euo pipefail

root=$(git rev-parse --show-toplevel)
reports="$root/ci-download"
cd "$root"
PYTHONPATH=scripts:scripts/gates uv run --project server python -m ci.verify_reports \
  backend "$reports" "$GITHUB_RUN_ATTEMPT" "$CI_PROFILE" .ci-test-timings.json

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

read -r -a suites <<< "${CI_SUITES:?}"
reports_to_check=()
for suite in "${suites[@]}"; do
  report="$suite-coverage.xml"
  case "$suite" in
    platform|opcua) merge_suite "$suite" ;;
    *) cp "$reports/backend-$GITHUB_RUN_ATTEMPT-rest-1/$report" . ;;
  esac
  if [[ "$suite" == assistant ]]; then
    cp "$reports/backend-$GITHUB_RUN_ATTEMPT-rest-1/ai-runtime-coverage.xml" .
    uv run --project server python scripts/gates/check_coverage.py ai-server ai-runtime-coverage.xml
    reports_to_check+=("ai-runtime-coverage.xml")
  fi
  test -s "$report"
  reports_to_check+=("$report")
  case "$suite" in
    deployment) continue ;;
    lib|timeseries|collectwire|llmcore) name="$suite" ;;
    realtime) name=realtime-hub ;;
    assistant|knowledge) name="ai-server/$suite" ;;
    *) name="$suite-server" ;;
  esac
  uv run --project server python scripts/gates/check_coverage.py "$name" "$report"
done

bash scripts/ci/diff_coverage.sh "${reports_to_check[@]}"
