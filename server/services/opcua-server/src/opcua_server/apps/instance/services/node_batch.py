"""提供 OPC UA 节点的批量解析与批量写值服务。"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from lib.db import Database
from lib.errors import AppError
from lib.logging import get_logger
from opcua_server.apps.instance.crud import instance_crud, node_crud
from opcua_server.apps.instance.errors import (
    InstanceNotFound,
    InstanceNotRunning,
)
from opcua_server.apps.instance.runtime.datatypes import json_safe_value
from opcua_server.apps.instance.runtime.instance import RunningInstance
from opcua_server.apps.instance.runtime.supervisor import InstanceSupervisor
from opcua_server.apps.instance.schemas import (
    NodeBatchWriteOut,
    NodeResolvedOut,
    NodeResolveOut,
    NodeWriteItemIn,
    NodeWriteResultOut,
)
from opcua_server.apps.instance.services.presenter import (
    ACCESS_LEVEL_WRITE,
    node_id_of,
)

_logger = get_logger("opcua.node_batch")

_MISSING = "节点不存在于该实例"  # 节点缺失时的单项错误文案


@dataclass(frozen=True)
class _NodeFacts:
    """描述批量操作所需的节点摘要信息。"""

    identifier: str
    node_id: str
    data_type: str | None
    is_writable: bool


class NodeBatchService:
    """提供面向内部调用方的节点批量解析与批量写值能力。"""

    def __init__(
        self, *, database: Database, supervisor: InstanceSupervisor
    ) -> None:
        """初始化节点批量服务。Args: database, supervisor。"""
        self._database = database
        self._supervisor = supervisor

    async def resolve(
        self, instance_id: uuid.UUID, ids: Sequence[uuid.UUID]
    ) -> NodeResolveOut:
        """按入参顺序批量解析节点定义信息。Args: instance_id, ids。"""
        found = await self._load(instance_id, ids)
        return NodeResolveOut(
            instance_id=instance_id,
            is_running=self._supervisor.find(instance_id) is not None,
            items=[_resolved(node_id, found.get(node_id)) for node_id in ids],
        )

    async def write_many(
        self, instance_id: uuid.UUID, items: Sequence[NodeWriteItemIn]
    ) -> NodeBatchWriteOut:
        """向运行中的实例批量写入节点实时值。Args: instance_id, items。"""
        found = await self._load(instance_id, [item.id for item in items])
        running = self._supervisor.find(instance_id)
        if running is None:
            raise InstanceNotRunning("实例未运行，无法写值")
        results = [
            await _write_one(running, item, found.get(item.id))
            for item in items
        ]
        written = sum(1 for result in results if result.is_written)
        if written != len(results):
            _logger.warning(
                "node_batch_write_partial",
                "批量写值有失败项",
                instance_id=str(instance_id),
                total=len(results),
                written=written,
            )
        return NodeBatchWriteOut(
            instance_id=instance_id, written_count=written, items=results
        )

    async def _load(
        self, instance_id: uuid.UUID, ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, _NodeFacts]:
        """校验实例存在并加载目标节点摘要。Args: instance_id, ids。"""
        async with self._database.session() as session:
            if await instance_crud.get(session, instance_id) is None:
                raise InstanceNotFound("实例不存在")
            rows = await node_crud.list_by_ids(
                session, instance_id=instance_id, ids=set(ids)
            )
            return {
                row.id: _NodeFacts(
                    identifier=row.identifier,
                    node_id=node_id_of(row),
                    data_type=row.data_type,
                    is_writable=bool(row.access_level & ACCESS_LEVEL_WRITE),
                )
                for row in rows
            }


def _resolved(node_id: uuid.UUID, facts: _NodeFacts | None) -> NodeResolvedOut:
    """构造单个节点的解析结果对象。Args: node_id, facts。"""
    if facts is None:
        return NodeResolvedOut(id=node_id, is_found=False)
    return NodeResolvedOut(
        id=node_id,
        is_found=True,
        identifier=facts.identifier,
        node_id=facts.node_id,
        data_type=facts.data_type,
        is_writable=facts.is_writable,
    )


async def _write_one(
    running: RunningInstance,
    item: NodeWriteItemIn,
    facts: _NodeFacts | None,
) -> NodeWriteResultOut:
    """向运行实例写入单个节点值并返回单项结果。

    Args: running, item, facts。
    """
    if facts is None:
        return NodeWriteResultOut(id=item.id, is_written=False, error=_MISSING)
    try:
        written = await running.write_value(facts.identifier, item.value)
    except AppError as error:
        return NodeWriteResultOut(
            id=item.id,
            is_written=False,
            identifier=facts.identifier,
            node_id=facts.node_id,
            error=str(error),
        )
    return NodeWriteResultOut(
        id=item.id,
        is_written=True,
        identifier=facts.identifier,
        node_id=facts.node_id,
        value=json_safe_value(written),
    )
