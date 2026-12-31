"""提供部分更新入参到变更字典的转换工具。"""

from typing import Any

from pydantic import BaseModel


def given_changes(payload: BaseModel) -> dict[str, Any]:
    """提取入参中显式提供的字段并保留空值。

    Args: payload。
    """
    return payload.model_dump(exclude_unset=True)
