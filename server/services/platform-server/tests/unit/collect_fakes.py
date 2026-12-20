"""提供采集配置测试用的进程内命令总线、广播与归档只读假件。"""

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from collectwire import (
    ACTION_BROWSE,
    ACTION_BROWSE_SUBTREE,
    ACTION_READ,
    ACTION_VALIDATE,
    ACTION_WRITE,
)
from lib.errors import DependencyUnavailable

__all__ = [
    "ACTION_BROWSE",
    "ACTION_BROWSE_SUBTREE",
    "ACTION_READ",
    "ACTION_VALIDATE",
    "ACTION_WRITE",
    "FakeChannelPublisher",
    "FakeCommandTransport",
    "FakeHistorySource",
    "unreachable_transport",
]


@dataclass
class FakeCommandTransport:
    """按动作名返回预置应答并记录请求的进程内命令总线假件。"""

    replies: dict[str, dict[str, Any]] = field(
        default_factory=dict[str, dict[str, Any]]
    )
    sent: list[dict[str, Any]] = field(default_factory=list[dict[str, Any]])
    budgets: list[float] = field(default_factory=list[float])
    failure: Exception | None = None

    async def call(
        self,
        envelope: Mapping[str, Any],
        *,
        request_id: str,
        timeout_s: float,
    ) -> dict[str, Any] | None:
        """记录请求信封并返回预置应答或超时空值。

        Args: envelope, request_id, timeout_s。
        """
        self.budgets.append(timeout_s)
        self.sent.append(json.loads(json.dumps(dict(envelope), default=str)))
        if self.failure is not None:
            raise self.failure
        prepared = self.replies.get(str(envelope.get("action")))
        if prepared is None:
            return None
        return {"request_id": request_id, **prepared}

    async def close(self) -> None:
        """清空预置应答并关闭假件。"""
        self.replies.clear()

    def envelopes_of(self, action: str) -> list[dict[str, Any]]:
        """按动作取发出去的信封。

        Args: action。
        """
        return [item for item in self.sent if item.get("action") == action]


def unreachable_transport() -> FakeCommandTransport:
    """一个把每次调用都判成依赖不可用的传输面。"""
    return FakeCommandTransport(
        failure=DependencyUnavailable("命令总线暂时不可用")
    )


@dataclass
class FakeChannelPublisher:
    """记录发布消息的进程内频道广播假件。"""

    published: list[tuple[str, dict[str, object]]] = field(
        default_factory=list[tuple[str, dict[str, object]]]
    )
    failure: Exception | None = None

    async def publish(self, channel: str, payload: dict[str, object]) -> int:
        """记录待广播消息或抛出预置异常。Args: channel, payload。"""
        if self.failure is not None:
            raise self.failure
        self.published.append((channel, payload))
        return 1


@dataclass
class FakeHistorySource:
    """返回预置结果并记录查询语句与参数的归档只读假件。"""

    rows: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )
    queries: list[tuple[str, dict[str, object]]] = field(
        default_factory=list[tuple[str, dict[str, object]]]
    )
    failure: Exception | None = None

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """记录查询并返回按数量截断的预置行。Args: sql, params。"""
        self.queries.append((sql, dict(params)))
        if self.failure is not None:
            raise self.failure
        row_limit = params.get("row_limit")
        limit = row_limit if isinstance(row_limit, int) else len(self.rows)
        return list(self.rows)[:limit]

    @property
    def last_sql(self) -> str:
        """最后一次跑的 SQL 文本。"""
        return self.queries[-1][0]

    @property
    def last_params(self) -> dict[str, object]:
        """最后一次跑的绑定参数。"""
        return self.queries[-1][1]
