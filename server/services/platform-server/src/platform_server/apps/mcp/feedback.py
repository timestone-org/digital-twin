"""MCP 失败的可读文本和机器可判定字段。"""

import json
from dataclasses import dataclass


@dataclass
class InputIssue(ValueError):
    field: str
    expected: str
    code: str = "invalid_argument"

    def __str__(self) -> str:
        return self.expected


def failure(
    code: str,
    message: str,
    *,
    fields: object = (),
    recovery: object = None,
    trace: object = None,
) -> dict[str, object]:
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
