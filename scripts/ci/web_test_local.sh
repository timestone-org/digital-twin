#!/usr/bin/env bash
# 本地全量前端测试：与主干 web-test + web-coverage 保持同一覆盖率、棘轮与零跳过闸门。
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
report_dir=$(mktemp -d)
cleanup() {
  rm -rf "$report_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

(
  cd "$root/web"
  pnpm exec vitest run \
    --coverage \
    --reporter=dot \
    --reporter=junit \
    --outputFile.junit="$report_dir/junit.xml" \
    2>&1 | tee "$report_dir/vitest.log"
)

cd "$root"
uv run --project server python scripts/gates/check_pytest_run.py \
  "$report_dir/junit.xml" "$report_dir/vitest.log"
uv run --project server python scripts/gates/check_lcov_paths.py \
  web/coverage/lcov.info
uv run --project server python scripts/gates/check_coverage.py \
  web web/coverage/lcov.info
bash scripts/ci/diff_coverage.sh web/coverage/lcov.info
