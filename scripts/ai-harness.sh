#!/usr/bin/env bash
# 运行 AI 服务离线回归校验，覆盖全量与无 AI 两种模式。
set -euo pipefail
mode=${1:-full} # 运行模式：full 或 --no-ai。
if [[ $# -gt 1 || ( "$mode" != full && "$mode" != --no-ai ) ]]; then
  echo "用法: bash scripts/ai-harness.sh [--no-ai]" >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel) # 仓库根目录。
cd "$root"
uv sync --project server --all-packages --frozen
python="$root/server/.venv/bin/python" # 服务端 Python 解释器路径。
reports=$(mktemp -d "${TMPDIR:-/tmp}/dt-ai-harness.XXXXXXXX") # 日志与测试报告临时目录。
printf '验收日志和 JUnit 报告保存在 %s\n' "$reports"
database='' # 临时数据库容器 ID。
redis='' # 临时缓存容器 ID。
# 停止并清理本次启动的临时数据库与缓存容器。
stop_fixtures() {
  local status=$?
  if [[ -n "$redis" ]]; then docker stop "$redis" >/dev/null 2>&1 || true; fi
  if [[ -n "$database" ]]; then docker stop "$database" >/dev/null 2>&1 || true; fi
  return "$status"
}
trap stop_fixtures EXIT
trap 'exit 130' INT TERM
pg_image=timescale/timescaledb:2.17.2-pg16 # 数据库容器镜像。
if [[ "$mode" == --no-ai ]]; then
  pg_image=$(awk '/^  postgres:$/ {db=1; next} db && $1=="image:" {print $2; exit}' docker/compose.without_ai.yml)
  [[ "$pg_image" == timescale/timescaledb:*@sha256:* ]]
fi
password=$("$python" -c 'import secrets; print(secrets.token_hex(24))') # 临时环境随机凭证。
database=$(docker run -d --rm -p 127.0.0.1::5432 \
  -e POSTGRES_USER=fixture -e POSTGRES_PASSWORD="$password" \
  -e POSTGRES_DB=ai_harness "$pg_image")
redis=$(docker run -d --rm -p 127.0.0.1::6379 redis:7.4-alpine)
pg_address=$(docker port "$database" 5432/tcp) # 数据库映射地址。
redis_address=$(docker port "$redis" 6379/tcp) # 缓存映射地址。
[[ "$pg_address" =~ ^127\.0\.0\.1:[0-9]+$ && "$redis_address" =~ ^127\.0\.0\.1:[0-9]+$ ]]
pg_port=${pg_address##*:} # 数据库本机端口。
redis_port=${redis_address##*:} # 缓存本机端口。
cd "$reports"
export PATH="$root/server/.venv/bin:$PATH"
# 在隔离环境中执行指定命令。
run_fixture() {
  env -i "PATH=$PATH" "HOME=$HOME" "LANG=${LANG:-en_US.UTF-8}" \
    "PYTHONPATH=$root/scripts:$root/scripts/gates:$root/server" \
    "${fixture_env[@]}" "$@"
}
# 回归环境共享变量。
fixture_env=(
  PLATFORM_SQLSERVER_HOST=sql.invalid PLATFORM_SQLSERVER_DATABASE=test
  PLATFORM_SQLSERVER_USER=test PLATFORM_SQLSERVER_PASSWORD="$password"
  PLATFORM_COLLECT_CREDENTIAL_SECRET="$password"
  PLATFORM_POSTGRES_STATEMENT_TIMEOUT_MS=10000
)
owners=(PLATFORM COLLECT REALTIME AUTH) # 需配置数据库与缓存的服务前缀。
stores=(PLATFORM) # 需配置对象存储的服务前缀。
units=(platform-server collector-server realtime-hub) # 需执行迁移的服务单元。
if [[ "$mode" == --no-ai ]]; then
  fixture_env+=(PLATFORM_AI_BASE_URL=null)
else
  owners+=(ASSISTANT KNOWLEDGE)
  stores+=(KNOWLEDGE)
  units+=(ai-server/assistant ai-server/knowledge)
fi
for name in "${owners[@]}"; do
  fixture_env+=(
    "${name}_POSTGRES_HOST=127.0.0.1" "${name}_POSTGRES_PORT=$pg_port"
    "${name}_POSTGRES_USER=fixture" "${name}_POSTGRES_PASSWORD=$password"
    "${name}_POSTGRES_DB=ai_harness" "${name}_REDIS_HOST=127.0.0.1"
    "${name}_REDIS_PORT=$redis_port" "${name}_EDGE_SIGNING_SECRET=$password"
    "${name}_EDGE_SERVICE_KEY=$password"
  )
done
for name in "${stores[@]}"; do
  fixture_env+=(
    "${name}_OBJECTSTORE_ENDPOINT=http://store.invalid:9000"
    "${name}_OBJECTSTORE_BUCKET=fixture" "${name}_OBJECTSTORE_ACCESS_KEY=fixture"
    "${name}_OBJECTSTORE_SECRET_KEY=$password"
  )
done
fixture_env+=("REALTIME_JWT_SECRET=$password" "AUTH_JWT_SECRET=$password" "AUTH_SEED_ADMIN_PASSWORD=TestSuite1!$password")
run_fixture "$python" "$root/scripts/wait_for_deps.py" \
  "postgresql+asyncpg://fixture:$password@127.0.0.1:$pg_port/ai_harness" \
  "redis://127.0.0.1:$redis_port/0"
services="$root/server/services" # 服务端服务目录根路径。
for unit in "${units[@]}"; do
  mkdir -p "$reports/$unit"
  ln -s "$services/$unit/migrations" "$reports/$unit/migrations"
  (
    cd "$reports/$unit"
    run_fixture "$python" -m alembic -c "$services/$unit/alembic.ini" upgrade head
  )
done
# 执行指定测试套件并校验运行结果。
run_suite() {
  local name=$1
  shift
  run_fixture "$python" -m pytest -q -o addopts= --tb=short \
    --junitxml="$reports/$name.xml" "$@" 2>&1 | tee "$reports/$name.log"
  run_fixture "$python" "$root/scripts/gates/check_pytest_run.py" \
    "$reports/$name.xml" "$reports/$name.log"
}
platform="$services/platform-server/tests" # 平台服务测试目录。
run_fixture "$python" "$services/platform-server/scripts/export_openapi.py" --check
# 无 AI 模式下的点位测试集合。
point_tests=("$platform/integration/collect/test_point_no_ai.py"
  "$platform/integration/collect/test_point_semantic.py"
  "$platform/integration/collect/test_point_search_limits.py"
  "$platform/integration/collect/test_point_search_timeouts.py")
# 校验无 AI 模式下未创建 AI 相关 schema 与扩展。
assert_no_ai_schema() {
  local dependencies
  dependencies=$(docker exec "$database" psql -U fixture -d ai_harness -At -v ON_ERROR_STOP=1 -c \
    "SELECT (SELECT count(*) FROM pg_namespace WHERE nspname IN ('assistant','knowledge'))
      + (SELECT count(*) FROM pg_extension WHERE extname IN ('vector','pg_trgm'))")
  [[ "$dependencies" == 0 ]]
  echo "无 AI 数据库验证通过，未创建助手或知识库 schema、vector 或 pg_trgm 扩展"
}
if [[ "$mode" == --no-ai ]]; then
  assert_no_ai_schema
else
  for unit in assistant knowledge; do
    run_fixture "$python" "$services/ai-server/$unit/scripts/export_openapi.py" --check
    run_suite "$unit" "$services/ai-server/$unit/tests"
  done
  run_suite llmcore "$root/server/domain/llmcore/tests"
  point_tests=("$platform/integration/collect"/test_point*.py)
fi
run_suite platform "$platform/unit/test_ai_client.py" "$platform/unit/test_point_index_worker.py" \
  "$platform/unit/test_worker_wiring.py" "$platform/integration/test_ai_gateway.py" "${point_tests[@]}"
if [[ "$mode" == --no-ai ]]; then assert_no_ai_schema; fi
auth="$services/auth-server/tests/contract" # 认证服务契约测试目录。
run_suite auth "$auth/test_edge_gateway.py" "$auth/test_knowledge_route_matrix.py" \
  "$auth/test_llm_route_matrix.py" "$auth/test_modeling_workflow_routes.py"
run_suite deploy "$root/server/deploy/tests" "$root/scripts/gates/tests/test_no_ai_compose.py" \
  "$root/scripts/gates/tests/test_ci_scope.py"
cd "$root/web"
if [[ "$mode" == --no-ai ]]; then
  VITE_AI_ENABLED=false pnpm exec vitest run app/tests/components/binding/PointPickerNoAi.spec.ts \
    app/tests/config/aiDeployment.spec.ts --maxWorkers=2 2>&1 | tee "$reports/web-no-ai.log"
fi
pnpm exec vitest run app/tests/config app/tests/components/binding app/tests/composables/usePointPicker \
  app/tests/api/collectSearch app/tests/contract app/tests/features/ai app/tests/features/speech \
  app/tests/api/assistant app/tests/pages/Knowledge app/tests/pages/System/Models \
  app/tests/pages/Modeling app/tests/pages/DashboardEditor/scripts/aiSurfaceModules \
  --maxWorkers=4 2>&1 | tee "$reports/web.log"
