#!/usr/bin/env bash
# 本地 CI 入口，支持选测计划、快闸、测试与容器化作业执行。

set -euo pipefail

cd "$(dirname "$0")/.."

EVENT="" # 事件负载临时文件路径。
ARTIFACTS="" # 作业产物临时目录。
FAST_DIR="" # 快闸输出临时目录。
# 停止运行中的检查任务并清理临时文件。
cleanup() {
  if [[ -n "$FAST_DIR" ]]; then
    local pid
    for pid in $(jobs -pr); do
      kill -TERM -- "-$pid" 2>/dev/null || true
    done
    wait
    rm -rf "$FAST_DIR"
  fi
  rm -f "${EVENT:-}"
  if [[ -n "$ARTIFACTS" ]]; then rm -rf "$ARTIFACTS"; fi
}
trap cleanup EXIT

# 使用推送事件负载触发指定容器化 CI 作业。
act_push() {
  if [[ -z "${EVENT}" ]]; then
    EVENT=$(mktemp)
    ARTIFACTS=$(mktemp -d)
    python3 scripts/gates/ci_scope.py event $force >"$EVENT"
  fi
  act push --env-file /dev/null --eventpath "${EVENT}" \
    --artifact-server-path "$ARTIFACTS" "$@"
}

# 本地快闸检查项列表。
checks=(
  lint:app-src
  check_service_deps
  lint:packages
  pyright
  typecheck
  prettier
  lint:app-tests
  web-build
  web-contracts
  pip-audit
  lint:config
  check_openapi_sync
  check_python_style
  check_python_naming
  check_comments
  check_tests
  check_structure_python
  check_python_runtime
  check_logging
  check_config_secrets
  check_secrets
  check_generated_types
  lint:e2e
  black
  pyright-scripts
  check_ts_style
  check_licenses
  check_structure_web
  check_web_deps
  check_ci_hygiene
  check_migrations
  pnpm-audit
  nodetools-audit
  check_web_styles
  check_docker_workspace
  check_api_contract
  check_wire_shapes
  check_logic_version
  ruff
)

# 采样主机核数、空闲核数与可用内存。
sample_resources() {
  node <<'NODE'
const os = require('node:os')
const idleMs = () => os.cpus().reduce((sum, cpu) => sum + cpu.times.idle, 0)
const before = idleMs()
const start = performance.now()
setTimeout(() => {
  const idle = (idleMs() - before) / (performance.now() - start)
  const memory = process.availableMemory?.() ?? os.freemem()
  console.log(os.availableParallelism(), Math.round(idle), Math.floor(memory / 2 ** 30))
}, 400)
NODE
}

# 计算本地快闸并行数与源码检查线程数。
auto_plan() {
  local sample cores idle memory budget workers
  if ! sample=$(sample_resources 2>/dev/null) || [[ ! $sample =~ ^[0-9]+\ [0-9]+\ [0-9]+$ ]]; then
    echo '无法读取系统资源，使用 2 路并行' >&2
    echo '2 1'
    return
  fi
  read -r cores idle memory <<< "$sample"
  printf '自动分配，CPU %d 核，采样空闲约 %d 核，可用内存 %d GiB\n' "$cores" "$idle" "$memory" >&2
  budget=$((cores - 1))
  if (( idle < budget )); then budget=$idle; fi
  if (( (memory - 2) / 3 < budget )); then budget=$(((memory - 2) / 3)); fi
  if (( budget < 1 )); then budget=1; fi

  workers=$((budget / 2))
  if (( workers < 1 )); then workers=1; fi
  if (( workers > 8 )); then workers=8; fi
  echo "$((budget - workers + 1)) $workers"
}

# 审计服务端 Python 依赖漏洞（与 ci.yml 同步，临时豁免 PyPI 尚无修复包的零日）。
run_pip_audit() {
  PIP_AUDIT_REQUIREMENTS=$(mktemp)
  trap 'rm -f "${PIP_AUDIT_REQUIREMENTS:-}"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  uv export --project server --no-dev --no-emit-workspace \
    --format requirements.txt > "$PIP_AUDIT_REQUIREMENTS"
  uv run --project server --with pip-audit==2.9.0 \
    pip-audit --strict \
      --ignore-vuln GHSA-fhjh-xqqj-cjf5 \
      --ignore-vuln GHSA-rr9w-vmjp-9cg9 \
      --requirement "$PIP_AUDIT_REQUIREMENTS"
}

# 构建前端产物并校验包体积预算。
run_web_build() {
  (cd web && pnpm build:bundle)
  uv run --project server python scripts/gates/check_bundle_budget.py
}

# 执行单个本地快闸检查项。
run_check() {
  local python=(uv run --project server python)
  if [[ -n ${CI_PAGES:-} ]]; then
    case "$1" in
      lint:app-src) exec env ESLINT_CONCURRENCY="$2" bash scripts/ci/web_lint.sh 1 ;;
      lint:app-tests) exec env ESLINT_CONCURRENCY="$2" bash scripts/ci/web_lint.sh 2 ;;
    esac
  fi
  case "$1" in
    check_*) exec "${python[@]}" "scripts/gates/$1.py" ;;
    web-contracts) exec bash scripts/ci/web_contracts.sh ;;
    web-build) run_web_build ;;
    pip-audit) run_pip_audit ;;
    pnpm-audit) cd web && exec pnpm audit --audit-level=high ;;
    nodetools-audit)
      cd server/services/platform-server/nodetools
      exec npm audit --omit=dev --audit-level=high
      ;;
    lint:app-src)
      cd web
      if (( $2 > 1 )); then exec pnpm "$1" --concurrency "$2"; fi
      exec pnpm "$1"
      ;;
    lint:*) cd web && exec pnpm "$1" ;;
    prettier) cd web && exec pnpm format:check ;;
    typecheck) cd web && exec pnpm typecheck ;;
    black) exec "${python[@]}" -m black --check --config server/pyproject.toml server scripts ;;
    ruff) exec "${python[@]}" -m ruff check --config server/pyproject.toml server scripts ;;
    pyright) exec scripts/run_pyright.sh ;;
    pyright-scripts) exec uv run --project server pyright --project scripts ;;
    *) echo "未知检查项 $1" >&2; return 2 ;;
  esac
}

# 并行执行已选中的本地快闸检查并汇总结果。
run_fast() {
  local limit=${CI_LOCAL_JOBS-auto} workers=1 start=$SECONDS
  if [[ $# == 2 && ( $1 == --jobs || $1 == -j ) ]]; then
    limit=$2
  elif [[ $# != 0 ]]; then
    limit=''
  fi
  if [[ $limit == auto ]]; then
    read -r limit workers < <(auto_plan)
  elif [[ ! $limit =~ ^[1-9][0-9]*$ ]]; then
    echo '用法：scripts/ci-local.sh --fast [--jobs|-j auto或正整数]' >&2
    return 2
  elif (( ${#limit} > 1 || limit >= 4 )); then
    workers=2
  fi
  local total=${#checks[@]} next=0 finished=0 failed=0
  if (( ${#limit} > ${#total} || limit > total )); then limit=$total; fi
  local -x PYRIGHT_PYTHON_GLOBAL_NODE=true
  local -a pids started
  local index pid name
  FAST_DIR=$(mktemp -d)
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  printf '本地快闸共 %d 项，最多 %d 项并行，源码 ESLint %d 线程\n' "$total" "$limit" "$workers"
  while (( finished < total )); do
    while (( next < total && next - finished < limit )); do
      name=${checks[next]}
      started[next]=$SECONDS
      printf '启动 %s\n' "$name"
      set -m
      run_check "$name" "$workers" >"$FAST_DIR/$name" 2>&1 &
      pids[next]=$!
      set +m
      next=$((next + 1))
    done

    for index in "${!pids[@]}"; do
      pid=${pids[index]}
      if kill -0 "$pid" 2>/dev/null; then continue; fi
      name=${checks[index]}
      finished=$((finished + 1))
      printf '[%2d/%d] %-28s %3ds ' "$finished" "$total" "$name" "$((SECONDS - started[index]))"
      if wait "$pid"; then
        echo '✅'
      else
        echo '❌'
        sed 's/^/    /' "$FAST_DIR/$name"
        failed=$((failed + 1))
      fi
      unset 'pids[index]'
    done
    if (( finished < total && (next == total || next - finished == limit) )); then
      sleep 0.05
    fi
  done
  printf '共 %d 项，失败 %d 项，总耗时 %ds\n' "$total" "$failed" "$((SECONDS - start))"
  (( failed == 0 ))
}

# 加载当前改动对应的选测范围与覆盖率基线。
load_scope() {
  local output key value
  output=$(python3 scripts/gates/ci_scope.py local $force)
  printf '%s\n' "$output"
  while IFS='=' read -r key value; do
    case "$key" in
      jobs) planned=$value ;;
      suites) export CI_SUITES=$value ;;
      pages) export CI_PAGES=$value ;;
      wire) export CI_WIRE=$value ;;
    esac
  done <<< "$output"
  : "${planned:?无法读取选测计划}"
  if [[ -z ${BASELINE:-} ]]; then
    BASELINE=$(python3 scripts/gates/ci_scope.py baseline)
    export BASELINE
  fi
}

# 按选测范围筛选待执行的快闸检查项。
select_checks() {
  local name job
  local -a selected=()
  for name in "${checks[@]}"; do
    case "$name" in
      lint:config|lint:packages)
        if [[ -n $CI_PAGES ]]; then continue; fi
        job=web-lint
        ;;
      lint:*) job=web-lint ;;
      web-contracts)
        if [[ ${CI_WIRE:-} == true || $planned == *web-static* || $planned == *web-lint* || $planned == *web-focused* || $planned == *web-test* || $planned == *contracts* ]]; then
          selected+=("$name")
        fi
        continue
        ;;
      prettier|typecheck|web-build|check_generated_types) job=web-static ;;
      check_openapi_sync) job=contracts ;;
      check_licenses|pip-audit|pnpm-audit|nodetools-audit) job=supply-chain ;;
      check_secrets|check_ci_hygiene|check_logic_version|\
      check_structure_*|check_web_*|check_ts_style|\
      check_python_*|check_comments|check_logging|\
      check_config_secrets|check_migrations|check_docker_workspace|\
      check_api_contract|check_wire_shapes|check_tests)
        job=''
        ;;
      *) job=server-static ;;
    esac
    if [[ $planned == *"$job"* ]]; then selected+=("$name"); fi
  done
  checks=("${selected[@]}")
}

force='' # 是否强制全量选测的参数。
case "${1:-}" in
  --plan) load_scope ;;
  --fast)
    shift
    if [[ ${1:-} == --full ]]; then force=--full; shift; fi
    load_scope
    select_checks
    run_fast "$@"
    ;;
  --test)
    shift
    if [[ ${1:-} == --full ]]; then force=--full; shift; fi
    load_scope
    if [[ $planned == *web-focused* ]]; then bash scripts/ci/web_focused.sh --ci; fi
    if [[ $planned == *web-test* ]]; then bash scripts/ci/web_test_local.sh; fi
    if [[ $planned == *server-test* ]]; then act_push --env CI_LOCAL_TEST=1 -j server-coverage; fi
    if [[ $planned == *contracts* ]]; then act_push -j contracts; fi
    ;;
  --affected) act_push ;;
  --all)
    shift
    force=--full
    act_push "$@"
    ;;
  '')
    load_scope
    for job in secrets hygiene structure server-static web-static web-lint; do
      if [[ $job != secrets && $job != hygiene && $job != structure && $planned != *"$job"* ]]; then continue; fi
      echo "── act: ${job} ──"
      act_push -j "${job}"
    done
    ;;
  *)
    act_push "$@"
    ;;
esac
