#!/usr/bin/env bash
# 页面及跨端契约选测。仅对本轮涉及的页面统计增量覆盖率。
set -euo pipefail
cd "$(dirname "$0")/../../web"
filters=()
coverage=()
if [[ -n ${CI_PAGES:-} ]]; then
  read -r -a pages <<< "$CI_PAGES"
  for page in "${pages[@]}"; do
    [[ $page =~ ^[A-Za-z][A-Za-z0-9]*$ ]] || exit 2
    filters+=("app/tests/pages/$page/")
    coverage+=("--coverage.include=app/src/pages/$page/**/*.{ts,vue}")
  done
  filters+=(app/tests/router/)
  # 页面目录外的挂载、按源文件读取的契约和跨页引用。
  pattern="pages/(${CI_PAGES// /|})/"
  references=$(git grep -l -E "$pattern" -- app/tests ':!app/tests/pages/*/*' || test "$?" = 1)
  while IFS= read -r file; do
    if [[ -n $file ]]; then filters+=("$file"); fi
  done <<< "$references"
  if [[ " $CI_PAGES " == *" Modeling "* ]]; then filters+=(app/tests/features/hvac/); fi
  if [[ " $CI_PAGES " == *" DashboardEditor "* ]]; then filters+=(app/tests/pages/PublicDashboard/); fi
fi
if [[ ${CI_WIRE:-} == true ]]; then
  filters+=(app/tests/contract/ .contract.spec.ts modelFamilies.test.ts modbusAddress.test.ts aiSurfaceModules.test.ts)
fi
(( ${#filters[@]} > 0 )) || exit 2
if [[ ${1:-} != --ci ]]; then
  exec pnpm exec vitest run "${filters[@]}"
fi

if [[ -n ${CI_PAGES:-} ]]; then
  export CI_VITEST_SHARD=1
  filters+=(--coverage "${coverage[@]}")
fi
pnpm exec vitest run "${filters[@]}" --reporter=dot --reporter=junit --outputFile.junit=ci-focused-junit.xml 2>&1 | tee ci-focused-pytest.log
cd ..
uv run --project server python scripts/gates/check_pytest_run.py web/ci-focused-junit.xml web/ci-focused-pytest.log
if [[ -n ${CI_PAGES:-} ]]; then
  uv run --project server python scripts/gates/check_lcov_paths.py web/coverage/lcov.info
  bash scripts/ci/diff_coverage.sh web/coverage/lcov.info
fi
