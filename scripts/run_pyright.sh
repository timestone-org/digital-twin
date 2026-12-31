#!/usr/bin/env bash
# 运行服务端静态类型检查并校验检查范围。
set -euo pipefail

cd "$(dirname "$0")/.."

raw=$(mktemp) # 类型检查原始输出临时文件。
report=$(mktemp) # 类型检查报告临时文件。
trap 'rm -f "${raw}" "${report}"' EXIT

export PYRIGHT_PYTHON_GLOBAL_NODE=true # 使用全局 Node 运行时。

(cd server && uv run pyright --outputjson >"${raw}") || true
uv run --project server python scripts/gates/check_pyright.py "${raw}" "${report}"
uv run --project server python scripts/gates/check_typecheck_scope.py "${report}"
