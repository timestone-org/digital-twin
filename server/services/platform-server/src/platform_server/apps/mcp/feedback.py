"""MCP 失败的可读文本和机器可判定字段。"""

import json
from dataclasses import dataclass


@dataclass
class InputIssue(ValueError):
    """表示可定位到具体字段的 MCP 输入校验异常。"""

    field: str
    expected: str
    code: str = "invalid_argument"

    def __str__(self) -> str:
        """返回面向调用方的期望说明文本。"""
        return self.expected


def failure(
    code: str,
    message: str,
    *,
    fields: object = (),
    recovery: object = None,
    trace: object = None,
) -> dict[str, object]:
    """构造统一的 MCP 失败响应载荷。

    Args: code, message, fields, recovery, trace。
    """
    detail = {
        "code": code,
        "message": message,
        "fields": fields,
        "recovery": recovery,
        "trace_id": trace,
    }
    return {
        "isError": True,
        "structuredContent": {"error": detail},
        "content": [
            {"type": "text", "text": json.dumps(detail, ensure_ascii=False)}
        ],
    }
