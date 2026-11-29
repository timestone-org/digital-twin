#!/usr/bin/env bash
# 执行与本地 lint 相同范围的半套 ESLint 检查。
set -euo pipefail

selected=$(mktemp)
trap 'rm -f "$selected"' EXIT
cd web
git ls-files -z -- eslint.config.js prettier.config.js vitest.config.ts \
  app/umoAssets.shared.ts app/vite.config.ts app/vite-plugins app/src app/tests packages \
  | PYTHONPATH=../scripts uv run --python 3.12 --no-project python -m ci.web_lint "$1" > "$selected"
files=()
while IFS= read -r -d '' file; do files+=("$file"); done < "$selected"
# 只关闭显式传入已忽略文件时的提示。规则告警仍使检查失败。
pnpm exec eslint --no-warn-ignored --max-warnings=0 -- "${files[@]}"
