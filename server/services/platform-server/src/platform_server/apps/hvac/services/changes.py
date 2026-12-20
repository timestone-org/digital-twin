"""PATCH 请求入参到可赋值变更字段映射的转换工具。"""

from typing import Any

from pydantic import BaseModel


def given_changes(payload: BaseModel) -> dict[str, Any]:
    """提取请求中显式提供且非空的字段映射。Args: payload。"""
    return {
        key: value
        for key, value in payload.model_dump(exclude_unset=True).items()
        if value is not None
    }
