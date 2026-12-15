#!/usr/bin/env bash
# 执行与本地 lint 相同范围的半套 ESLint 检查。
set -euo pipefail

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
  # Profile 等页面的用例在 pages/ 根目录。
  if [[ $area == tests ]]; then directories+=('app/tests/pages/*.ts'); fi
  exec pnpm exec eslint --max-warnings=0 -- "${directories[@]}"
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
pnpm exec eslint --no-warn-ignored --max-warnings=0 -- "${files[@]}"
