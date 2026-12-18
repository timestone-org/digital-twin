#!/usr/bin/env bash
# 执行与本地 lint 相同范围的半套 ESLint 检查。
set -euo pipefail

resolve_concurrency() {
  if [[ -n ${ESLINT_CONCURRENCY:-} ]]; then
    printf '%s\n' "$ESLINT_CONCURRENCY"
    return
  fi
  local cpus max_workers=2
  cpus=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
  if [[ ! $cpus =~ ^[0-9]+$ ]] || (( cpus < 1 )); then cpus=1; fi
  # 每个带类型检查的 ESLint worker 独立持有完整 TS Program，默认上限 2 以适配 16 GiB 运行器。
  if (( cpus > max_workers )); then cpus=$max_workers; fi
  printf '%s\n' "$cpus"
}

workers=$(resolve_concurrency)
concurrency_args=()
if [[ $workers == auto || $workers =~ ^[2-9]$ || $workers =~ ^[1-9][0-9]+$ ]]; then
  concurrency_args=(--concurrency "$workers")
fi

if [[ -n ${CI_PAGES:-} ]]; then
  cd web
  case "$1" in
    1) area=src ;;
    2) area=tests ;;
    *) exit 2 ;;
  esac
  read -r -a pages <<< "$CI_PAGES"
  directories=()
  for page in "${pages[@]}"; do
    [[ $page =~ ^[A-Za-z][A-Za-z0-9]*$ ]] || exit 2
    path="app/$area/pages/$page"
    if [[ -d $path ]]; then directories+=("$path"); fi
  done
  # Profile 等页面的用例在 pages/ 根目录；混改页面与 e2e 时同步检查 e2e。
  if [[ $area == tests ]]; then
    directories+=('app/tests/pages/*.ts')
    if [[ -d e2e ]]; then directories+=(e2e); fi
  fi
  exec pnpm exec eslint ${concurrency_args[@]+"${concurrency_args[@]}"} --max-warnings=0 -- "${directories[@]}"
fi

selected=$(mktemp)
trap 'rm -f "$selected"' EXIT
cd web
git ls-files -z -- eslint.config.js prettier.config.js vitest.config.ts \
  app/umoAssets.shared.ts app/vite.config.ts app/vite-plugins app/src app/tests packages e2e \
  | PYTHONPATH=../scripts uv run --python 3.12 --no-project python -m ci.web_lint "$1" > "$selected"
files=()
while IFS= read -r -d '' file; do files+=("$file"); done < "$selected"
# 只关闭显式传入已忽略文件时的提示。规则告警仍使检查失败。
pnpm exec eslint ${concurrency_args[@]+"${concurrency_args[@]}"} --no-warn-ignored --max-warnings=0 -- "${files[@]}"
