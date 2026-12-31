"""房间生效模型时间线的快照解析与序列化纯函数。"""

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import cast

from platform_server.apps.hvac.models import (
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
)

type ModelHistoryRow = RoomStartupModelHistory | RoomShutdownModelHistory


@dataclass(frozen=True)
class TimelineSnapshot:
    """时间线上的单条解析结果：某个时刻房间生效的配置与范围映射。"""

    effective_at: datetime
    model_id: uuid.UUID | None
    bindings: dict[tuple[str, ...], uuid.UUID]

    def version_for(self, running_set: tuple[str, ...]) -> uuid.UUID | None:
        """优先精确组合或单机绑定，其次房间级绑定。Args: running_set。"""
        normalized = tuple(sorted(running_set))
        return self.bindings.get(normalized) or self.bindings.get(())


def snapshot_bindings(
    bindings: dict[tuple[str, ...], uuid.UUID],
) -> list[dict[str, object]]:
    """把作用范围到版本 ID 的映射规范化成可比对 JSON 列表。Args: bindings。"""
    items: list[dict[str, object]] = []
    for scope in sorted(bindings, key=lambda item: (len(item), item)):
        serial: str | None = scope[0] if len(scope) == 1 else None
        running_set: list[str] | None = list(scope) if len(scope) > 1 else None
        items.append(
            {
                "serial": serial,
                "running_set": running_set,
                "model_version_id": str(bindings[scope]),
            }
        )
    return items


def parse_snapshot(row: ModelHistoryRow) -> TimelineSnapshot:
    """反序列化时间线行的绑定映射。Args: row。"""
    parsed: dict[tuple[str, ...], uuid.UUID] = {}
    for entry in row.bindings_json:
        raw_version = entry.get("model_version_id")
        if not isinstance(raw_version, str):
            continue
        try:
            version_id = uuid.UUID(raw_version)
        except ValueError:
            continue
        parsed[_scope_from_entry(entry)] = version_id
    return TimelineSnapshot(
        effective_at=row.effective_at,
        model_id=row.model_id,
        bindings=parsed,
    )


def _scope_from_entry(entry: dict[str, object]) -> tuple[str, ...]:
    raw_group = entry.get("running_set")
    if isinstance(raw_group, list) and raw_group:
        serials = [
            item
            for item in cast(list[object], raw_group)
            if isinstance(item, str)
        ]
        if serials:
            return tuple(sorted(serials))
    raw_serial = entry.get("serial")
    if isinstance(raw_serial, str) and raw_serial:
        return (raw_serial,)
    return ()
