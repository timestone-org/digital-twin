"""PATCH 入参 → 可直接赋值的变更集。"""

from typing import Any

from pydantic import BaseModel


def given_changes(payload: BaseModel) -> dict[str, Any]:
    """提取入参中显式提交的字段变更并保留显式 null。Args: payload。"""
    return payload.model_dump(exclude_unset=True)
