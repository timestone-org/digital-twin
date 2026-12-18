#!/usr/bin/env bash
# 本地跑 CI。默认用 act 在容器里跑真流水线；带 --fast 只跑不需要容器的闸门。
#
# ⚠ GitHub 上的主流水线按 main 的 push 选测，分支与 PR 上都不跑。日常
# 提交前跑 `--fast` 并用 `--test` 定向测试；`--all` 只在高风险变更、CI 自身改动或明确
# 要求时选跑。推送 main 后监控正式 CI 到终态。规矩见 docs/agents/ci-gates.md §4。
#
# ⚠ 流水线跑在 GitHub 托管运行器上（runs-on: ubuntu-24.04），.actrc 里把这个
# 标签映射到同一档的本地镜像。
# act 与真实运行器有两处实质差异：一是服务容器的健康检查——GitHub 会等
# health-cmd 通过再跑步骤，act 不会，流水线里因此有一步 wait_for_deps.py 显式
# 等待；二是 act 没有真的缓存后端，`enable-cache` / `cache: pnpm` 那几层在本地
# 既不命中也不保存，只有推上去才验得到。
#
#   scripts/ci-local.sh --plan          打印本次选测范围
#   scripts/ci-local.sh --test          本机 Vitest 与 act 后端选测
#   scripts/ci-local.sh --affected      act 跑本次改动涉及的完整验证
#   scripts/ci-local.sh --fast          自动分配本地快闸并行数（不起容器）
#   scripts/ci-local.sh --fast -j 2     最多同时运行两项
#   scripts/ci-local.sh                 act 逐个跑第 1–2 段的作业
#   scripts/ci-local.sh -j server-test  act 跑指定作业
#   scripts/ci-local.sh --all           可选：用 act 跑整条流水线

set -euo pipefail

cd "$(dirname "$0")/.."

# ⚠ 流水线的触发条件是 `push: branches: [main]`，act 按事件负载里的 ref 判——
# 不喂负载就得指望当前分支正好是 main。ref 写死 main，功能分支上照样能跑全。
# before 写与 origin/main 的合并基：增量覆盖那步以它为基线，于是这里判的
# 「这条分支相对 main 改了什么」与合并后在 GitHub 上判的是同一段 diff。
EVENT=""
ARTIFACTS=""
FAST_DIR=""
cleanup() {
  if [[ -n "$FAST_DIR" ]]; then
    # 每项检查有独立进程组，取消时一并停止 pnpm、uv 启动的子进程。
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

act_push() {
  if [[ -z "${EVENT}" ]]; then
    EVENT=$(mktemp)
    ARTIFACTS=$(mktemp -d)
    python3 scripts/gates/ci_scope.py event $force >"$EVENT"
  fi
  act push --env-file /dev/null --eventpath "${EVENT}" \
    --artifact-server-path "$ARTIFACTS" "$@"
}

# 先启动耗时较长的检查，避免最后只剩一项在跑。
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

# 用两次累计 CPU 时间之差估算空闲核数，避免一分钟负载受上一轮 CI 影响。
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

auto_plan() {
  local sample cores idle memory budget workers
  if ! sample=$(sample_resources 2>/dev/null) || [[ ! $sample =~ ^[0-9]+\ [0-9]+\ [0-9]+$ ]]; then
    echo '无法读取系统资源，使用 2 路并行' >&2
    echo '2 1'
    return
  fi
  read -r cores idle memory <<< "$sample"
  printf '自动分配，CPU %d 核，采样空闲约 %d 核，可用内存 %d GiB\n' "$cores" "$idle" "$memory" >&2
  # 至少留一个核、2 GiB 内存，每路按 3 GiB 估算。
  budget=$((cores - 1))
  if (( idle < budget )); then budget=$idle; fi
  if (( (memory - 2) / 3 < budget )); then budget=$(((memory - 2) / 3)); fi
  if (( budget < 1 )); then budget=1; fi

  # 源码 ESLint 是最慢的一项，分一半预算给它。它本身已占一个检查位。
  workers=$((budget / 2))
  if (( workers < 1 )); then workers=1; fi
  if (( workers > 8 )); then workers=8; fi
  echo "$((budget - workers + 1)) $workers"
}

run_pip_audit() {
  # ⚠ 不使用函数 local 变量：Bash 5.2 在函数返回后执行 EXIT trap，local 已出作用域。
  PIP_AUDIT_REQUIREMENTS=$(mktemp)
  trap 'rm -f "${PIP_AUDIT_REQUIREMENTS:-}"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  uv export --project server --no-dev --no-emit-workspace \
    --format requirements.txt > "$PIP_AUDIT_REQUIREMENTS"
  uv run --project server --with pip-audit==2.9.0 \
    pip-audit --strict --requirement "$PIP_AUDIT_REQUIREMENTS"
}

run_web_build() {
  (cd web && pnpm build:bundle)
  uv run --project server python scripts/gates/check_bundle_budget.py
}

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
      # 仅在启动时启用作业控制，让后台命令各自拥有进程组。
      set -m
      run_check "$name" "$workers" >"$FAST_DIR/$name" 2>&1 &
      pids[next]=$!
      set +m
      next=$((next + 1))
    done

    # macOS 自带 Bash 3.2 没有 wait -n。只对已结束的任务调用 wait 取退出码。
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

# 计划只传递模块名和固定作业名，不执行来自路径的命令。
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

force=''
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
    # act 的 -j 只能传一个作业名。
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
