#!/usr/bin/env bash
# 执行前端全量测试，并校验零跳过、覆盖率与增量覆盖率闸门。
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd) # 仓库根目录。
report_dir=$(mktemp -d) # 测试报告临时目录。
# 清理测试报告临时目录。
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
