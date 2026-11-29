#!/usr/bin/env bash
# 保持 push 与手动补验使用同一增量覆盖规则。
set -euo pipefail

if [[ -z "${BASELINE:-}" || "$BASELINE" =~ ^0{40}$ ]]; then
  echo '::notice::没有可比的基线提交，本轮不判增量覆盖'
  exit 0
fi
if ! [[ "$BASELINE" =~ ^[0-9a-f]{40}$ ]]; then
  echo '::error::覆盖率基线必须是完整的 commit SHA'
  exit 1
fi
git cat-file -e "${BASELINE}^{commit}" 2>/dev/null || git fetch --no-tags origin "$BASELINE"
uv run --project server diff-cover "$@" --compare-branch "$BASELINE" --fail-under=85
