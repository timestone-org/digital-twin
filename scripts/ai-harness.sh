#!/usr/bin/env bash
# AI 服务离线回归。只连接本次启动的 PostgreSQL 和 Redis。
set -euo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root"
uv sync --project server --all-packages --frozen
python="$root/server/.venv/bin/python"
reports=$(mktemp -d "${TMPDIR:-/tmp}/dt-ai-harness.XXXXXXXX")
printf '验收日志和 JUnit 报告保存在 %s\n' "$reports"
database=''
redis=''
stop_fixtures() {
  if [[ -n "$redis" ]]; then docker stop "$redis" >/dev/null; fi
  if [[ -n "$database" ]]; then docker stop "$database" >/dev/null; fi
}
trap stop_fixtures EXIT
trap 'exit 130' INT TERM
# 随机端口只发布到本机，不读项目的 Compose 环境，不使用已有卷。
password=$("$python" -c 'import secrets; print(secrets.token_hex(24))')
database=$(docker run -d --rm -p 127.0.0.1::5432 \
  -e POSTGRES_USER=fixture -e POSTGRES_PASSWORD="$password" \
  -e POSTGRES_DB=ai_harness timescale/timescaledb:2.17.2-pg16)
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
for name in PLATFORM ASSISTANT KNOWLEDGE COLLECT REALTIME AUTH; do
  fixture_env+=(
    "${name}_POSTGRES_HOST=127.0.0.1" "${name}_POSTGRES_PORT=$pg_port"
    "${name}_POSTGRES_USER=fixture" "${name}_POSTGRES_PASSWORD=$password"
    "${name}_POSTGRES_DB=ai_harness" "${name}_REDIS_HOST=127.0.0.1"
    "${name}_REDIS_PORT=$redis_port" "${name}_EDGE_SIGNING_SECRET=$password"
    "${name}_EDGE_SERVICE_KEY=$password"
  )
done
for name in PLATFORM KNOWLEDGE; do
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
for unit in platform-server collector-server realtime-hub ai-server/assistant ai-server/knowledge; do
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
for unit in assistant knowledge; do
  run_fixture "$python" "$services/ai-server/$unit/scripts/export_openapi.py" --check
  run_suite "$unit" "$services/ai-server/$unit/tests"
done
run_fixture "$python" "$services/platform-server/scripts/export_openapi.py" --check
run_suite llmcore "$root/server/domain/llmcore/tests"
platform="$services/platform-server/tests"
run_suite platform "$platform/unit/test_ai_client.py" "$platform/unit/test_point_index_worker.py" \
  "$platform/integration/test_ai_gateway.py" "$platform/integration/collect"/test_point*.py
auth="$services/auth-server/tests/contract"
run_suite auth "$auth/test_edge_gateway.py" "$auth/test_knowledge_route_matrix.py" \
  "$auth/test_llm_route_matrix.py" "$auth/test_modeling_workflow_routes.py"
run_suite deploy "$root/server/deploy/tests" "$root/scripts/gates/tests/test_no_ai_compose.py" \
  "$root/scripts/gates/tests/test_ci_scope.py"
cd "$root/web"
pnpm exec vitest run app/tests/contract app/tests/features/ai app/tests/features/speech \
  app/tests/api/assistant app/tests/pages/Knowledge app/tests/pages/System/Models \
  app/tests/pages/Modeling app/tests/pages/DashboardEditor/scripts/aiSurfaceModules \
  --maxWorkers=4 2>&1 | tee "$reports/web.log"
