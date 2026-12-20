"""提供模型版本训练环境与数据来源指纹生成能力。"""

import sys
from typing import Any

import numpy
import sklearn

FINGERPRINT_FORMAT_VERSION = "1.0"  # 训练指纹格式版本


def fingerprint(
    row_count: int | None, table_codes: list[str]
) -> dict[str, Any]:
    """生成模型版本的训练数据与运行环境指纹。Args: row_count, table_codes。"""
    return {
        "format_version": FINGERPRINT_FORMAT_VERSION,
        "python": sys.version.split()[0],
        "numpy": numpy.__version__,
        "sklearn": sklearn.__version__,
        "rows": row_count,
        "table_codes": sorted(table_codes),
    }
