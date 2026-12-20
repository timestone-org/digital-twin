"""提供局部更新入参到显式变更字段集合的转换能力。"""

from typing import Any

from pydantic import BaseModel


def given_changes(payload: BaseModel) -> dict[str, Any]:
    """提取请求中显式提供的字段及取值。

    Args: payload。
    """
    return payload.model_dump(exclude_unset=True)
