#!/usr/bin/env bash
# 按指定分片或页面范围执行前端 ESLint 校验。
set -euo pipefail

# 解析本次 ESLint 检查使用的并行数。
resolve_concurrency() {
  if [[ -n ${ESLINT_CONCURRENCY:-} ]]; then
    printf '%s\n' "$ESLINT_CONCURRENCY"
    return
  fi
  local cpus max_workers=2
  cpus=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
  if [[ ! $cpus =~ ^[0-9]+$ ]] || (( cpus < 1 )); then cpus=1; fi
  if (( cpus > max_workers )); then cpus=$max_workers; fi
  printf '%s\n' "$cpus"
}

workers=$(resolve_concurrency) # ESLint 并行度。
concurrency_args=() # 传给 ESLint 的并行选项。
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
  if [[ $area == tests ]]; then
    directories+=('app/tests/pages/*.ts')
    if [[ -d e2e ]]; then directories+=(e2e); fi
  fi
  exec pnpm exec eslint ${concurrency_args[@]+"${concurrency_args[@]}"} --max-warnings=0 -- "${directories[@]}"
fi

selected=$(mktemp) # 分片文件列表临时文件。
trap 'rm -f "$selected"' EXIT
cd web
git ls-files -z -- eslint.config.js prettier.config.js vitest.config.ts \
  app/umoAssets.shared.ts app/vite.config.ts app/vite-plugins app/src app/tests packages e2e \
  | PYTHONPATH=../scripts uv run --python 3.12 --no-project python -m ci.web_lint "$1" > "$selected"
files=() # 当前分片待检查的文件列表。
while IFS= read -r -d '' file; do files+=("$file"); done < "$selected"
pnpm exec eslint ${concurrency_args[@]+"${concurrency_args[@]}"} --no-warn-ignored --max-warnings=0 -- "${files[@]}"
