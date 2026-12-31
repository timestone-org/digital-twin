"""验证报告接口来源字段上限与编辑器表单约束一致。"""

import re
from pathlib import Path

from platform_server.apps.report.schemas.api_source import MAX_COLUMNS

ROOT = Path(__file__).resolve().parents[5]  # 仓库根目录
# 编辑器接口来源表单脚本
FORM = ROOT / "web/app/src/pages/Reports/Editor/scripts/apiSourceForm.ts"


def test_column_limit_matches_editor_form():
    """验证映射字段数量上限与前端编辑器表单常量一致。"""
    found = re.search(
        r"MAX_API_COLUMNS\s*=\s*(\d+)", FORM.read_text(encoding="utf-8")
    )
    assert found
    assert int(found.group(1)) == MAX_COLUMNS
