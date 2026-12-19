#!/usr/bin/env bash
# AI 服务离线回归。只连接本次启动的 PostgreSQL 和 Redis。
set -euo pipefail
mode=${1:-full}
if [[ $# -gt 1 || ( "$mode" != full && "$mode" != --no-ai ) ]]; then
  echo "用法: bash scripts/ai-harness.sh [--no-ai]" >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel)
cd "$root"
uv sync --project server --all-packages --frozen
python="$root/server/.venv/bin/python"
reports=$(mktemp -d "${TMPDIR:-/tmp}/dt-ai-harness.XXXXXXXX")
printf '验收日志和 JUnit 报告保存在 %s\n' "$reports"
database=''
redis=''
stop_fixtures() {
  local status=$?
  if [[ -n "$redis" ]]; then docker stop "$redis" >/dev/null 2>&1 || true; fi
  if [[ -n "$database" ]]; then docker stop "$database" >/dev/null 2>&1 || true; fi
  return "$status"
}
trap stop_fixtures EXIT
trap 'exit 130' INT TERM
# 随机端口只发布到本机，不读项目的 Compose 环境，不使用已有卷。
pg_image=timescale/timescaledb:2.17.2-pg16
if [[ "$mode" == --no-ai ]]; then
  pg_image=$(awk '/^  postgres:$/ {db=1; next} db && $1=="image:" {print $2; exit}' docker/compose.without_ai.yml)
  [[ "$pg_image" == timescale/timescaledb:*@sha256:* ]]
fi
password=$("$python" -c 'import secrets; print(secrets.token_hex(24))')
database=$(docker run -d --rm -p 127.0.0.1::5432 \
  -e POSTGRES_USER=fixture -e POSTGRES_PASSWORD="$password" \
  -e POSTGRES_DB=ai_harness "$pg_image")
redis=$(docker run -d --rm -p 127.0.0.1::6379 redis:7.4-alpine)
pg_address=$(docker port "$database" 5432/tcp)
redis_address=$(docker port "$redis" 6379/tcp)
[[ "$pg_address" =~ ^127\.0\.0\.1:[0-9]+$ && "$redis_address" =~ ^127\.0\.0\.1:[0-9]+$ ]]
pg_port=${pg_address##*:}
redis_port=${redis_address##*:}
# 在空目录启动子进程，避免 Settings 加载开发机的 .env。
cd "$reports"
export PATH="$root/server/.venv/bin:$PATH"
run_fixture() {
  env -i "PATH=$PATH" "HOME=$HOME" "LANG=${LANG:-en_US.UTF-8}" \
    "PYTHONPATH=$root/scripts:$root/scripts/gates:$root/server" \
    "${fixture_env[@]}" "$@"
}
fixture_env=(
  PLATFORM_SQLSERVER_HOST=sql.invalid PLATFORM_SQLSERVER_DATABASE=test
  PLATFORM_SQLSERVER_USER=test PLATFORM_SQLSERVER_PASSWORD="$password"
  PLATFORM_COLLECT_CREDENTIAL_SECRET="$password"
  PLATFORM_POSTGRES_STATEMENT_TIMEOUT_MS=10000
)
owners=(PLATFORM COLLECT REALTIME AUTH)
stores=(PLATFORM)
units=(platform-server collector-server realtime-hub)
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
services="$root/server/services"
for unit in "${units[@]}"; do
  mkdir -p "$reports/$unit"
  ln -s "$services/$unit/migrations" "$reports/$unit/migrations"
  (
    cd "$reports/$unit"
    run_fixture "$python" -m alembic -c "$services/$unit/alembic.ini" upgrade head
  )
done
run_suite() {
  local name=$1
  shift
  run_fixture "$python" -m pytest -q -o addopts= --tb=short \
    --junitxml="$reports/$name.xml" "$@" 2>&1 | tee "$reports/$name.log"
  run_fixture "$python" "$root/scripts/gates/check_pytest_run.py" \
    "$reports/$name.xml" "$reports/$name.log"
}
platform="$services/platform-server/tests"
run_fixture "$python" "$services/platform-server/scripts/export_openapi.py" --check
point_tests=("$platform/integration/collect/test_point_no_ai.py"
  "$platform/integration/collect/test_point_semantic.py"
  "$platform/integration/collect/test_point_search_limits.py"
  "$platform/integration/collect/test_point_search_timeouts.py")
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
auth="$services/auth-server/tests/contract"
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
