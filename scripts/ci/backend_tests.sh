#!/usr/bin/env bash
# 运行后端测试作业并产生覆盖率汇总的输入。
set -euo pipefail

root=$(git rev-parse --show-toplevel)
reports="$root/ci-backend"
mkdir -p "$reports"

check_result() {
  uv run --project "$root/server" python "$root/scripts/gates/check_pytest_run.py" "$1" "$2"
}

record_suite() {
  local directory=$1 module=$2 report=$3
  [[ " ${CI_SUITES:?} " == *" $report "* ]] || return 0
  shift 3
  (
    cd "$root/server/$directory"
    uv run --project "$root/server" pytest -q --cov="$module" --cov-branch "$@" \
      --cov-report="xml:$reports/$report-coverage.xml" \
      --junitxml="$reports/$report-junit.xml" 2>&1 | tee "$reports/$report-pytest.log"
  )
  check_result "$reports/$report-junit.xml" "$reports/$report-pytest.log"
}

record_assistant() {
  [[ " ${CI_SUITES:?} " == *" assistant "* ]] || return 0
  record_suite services/ai-server/assistant ai_assistant assistant --cov=ai_server
  (
    cd "$root/server/services/ai-server/assistant"
    uv run --project "$root/server" coverage xml --include='*/ai_assistant/*' \
      -o "$reports/assistant-coverage.xml"
    uv run --project "$root/server" coverage xml --include='*/ai_server/*' \
      -o "$reports/ai-runtime-coverage.xml"
  )
}

run_rest() {
  record_suite lib lib lib
  record_suite domain/timeseries timeseries timeseries
  record_suite domain/collectwire collectwire collectwire
  record_suite domain/llmcore llmcore llmcore
  record_suite services/auth-server auth_server auth
  record_suite services/collector-server collector_server collector
  record_suite services/realtime-hub realtime_hub realtime
  record_assistant
  record_suite services/hierarchy-server hierarchy_server hierarchy
  record_suite services/ai-server/knowledge knowledge_server knowledge

  [[ " ${CI_SUITES:?} " == *" deployment "* ]] || return 0
  cd "$root"
  PYTHONPATH=server:scripts:scripts/gates uv run --project server pytest \
    server/deploy/tests scripts/gates/tests -q -W error \
    --cov-config=server/pyproject.toml --cov=deploy.migrate \
    --cov=check_config_secrets --cov=_compose_config --cov-branch \
    --cov-report="xml:$reports/deployment-coverage.xml" \
    --junitxml="$reports/deployment-junit.xml" 2>&1 | tee "$reports/deployment-pytest.log"
  check_result "$reports/deployment-junit.xml" "$reports/deployment-pytest.log"
}

run_shard() {
  local suite=$1 module=$2
  local flags=(-q -p ci.pytest_shard --cov="$module" --cov-report= --cov-fail-under=0)
  # --test 不汇总分片，只需单次执行和 JUnit 自检。
  if [[ -n ${ACT:-} && ${CI_LOCAL_TEST:-} == 1 ]]; then
    [[ ${CI_SHARD_COUNT:?} == 1 ]] || exit 2
    flags=(-q)
  elif [[ "$suite" == opcua ]]; then
    # ADR-0008：真实握手使用 sysmon 行覆盖。
    export COVERAGE_CORE=sysmon
  else
    flags+=(--cov-branch)
  fi
  export PYTHONPATH="$root/scripts${PYTHONPATH:+:$PYTHONPATH}"
  export CI_SHARD_MANIFEST="$reports/manifest.json" COVERAGE_FILE="$reports/coverage.data"
  (
    cd "$root/server/services/$suite-server"
    uv run pytest "${flags[@]}" -o junit_family=xunit1 \
      --junitxml="$reports/junit.xml" 2>&1 | tee "$reports/pytest.log"
  )
  check_result "$reports/junit.xml" "$reports/pytest.log"
  if [[ -z ${ACT:-} || ${CI_LOCAL_TEST:-} != 1 ]]; then
    test -s "$reports/coverage.data"
  fi
}

case "$1" in
  rest) run_rest ;;
  platform) run_shard platform platform_server ;;
  opcua) run_shard opcua opcua_server ;;
  *) exit 2 ;;
esac
