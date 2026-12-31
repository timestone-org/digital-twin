#!/usr/bin/env bash
# 汇总后端覆盖率报告并执行覆盖率与增量覆盖率闸门。
set -euo pipefail

root=$(git rev-parse --show-toplevel) # 仓库根目录。
reports="$root/ci-download" # 后端测试报告下载目录。
cd "$root"
PYTHONPATH=scripts:scripts/gates uv run --project server python -m ci.verify_reports \
  backend "$reports" "$GITHUB_RUN_ATTEMPT" "$CI_PROFILE" .ci-test-timings

# 合并指定分片套件的覆盖率数据并生成报告。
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

# 复制并校验唯一匹配的轻量后端覆盖率报告。
copy_rest_report() {
  local report=$1
  local matches=()
  local candidate
  for candidate in "$reports"/backend-"$GITHUB_RUN_ATTEMPT"-rest-*/"$report"; do
    if [[ -f "$candidate" ]]; then matches+=("$candidate"); fi
  done
  if [[ ${#matches[@]} != 1 || ! -s ${matches[0]} ]]; then
    echo "缺少或重复的轻量后端覆盖率报告：$report" >&2
    exit 1
  fi
  cp "${matches[0]}" .
}

read -r -a suites <<< "${CI_SUITES:?}" # 待校验的后端测试套件列表。
reports_to_check=() # 待纳入增量覆盖率校验的报告列表。
for suite in "${suites[@]}"; do
  report="$suite-coverage.xml"
  case "$suite" in
    platform|opcua) merge_suite "$suite" ;;
    *) copy_rest_report "$report" ;;
  esac
  if [[ "$suite" == assistant ]]; then
    copy_rest_report ai-runtime-coverage.xml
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
