"""定义内部接口的节点批量解析与批量写值模型。"""

import uuid

from pydantic import Field

from opcua_server.apps.instance.schemas.common import InputModel, OutputModel

MAX_BATCH = 200  # 单次批量操作条数上限


class NodeResolveIn(InputModel):
    """表示批量解析节点定义的请求参数。"""

    instance_id: uuid.UUID
    ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_BATCH)


class NodeResolvedOut(OutputModel):
    """表示单个节点的解析结果。"""

    id: uuid.UUID
    is_found: bool
    identifier: str | None = None
    node_id: str | None = None
    data_type: str | None = None
    is_writable: bool = False


class NodeResolveOut(OutputModel):
    """表示批量解析节点的响应结果。"""

    instance_id: uuid.UUID
    is_running: bool
    items: list[NodeResolvedOut]


class NodeWriteItemIn(InputModel):
    """表示批量写值请求中的单项参数。"""

    id: uuid.UUID
    value: object


class NodeBatchWriteIn(InputModel):
    """表示批量写入节点值的请求参数。"""

    instance_id: uuid.UUID
    items: list[NodeWriteItemIn] = Field(min_length=1, max_length=MAX_BATCH)


class NodeWriteResultOut(OutputModel):
    """表示单项节点写值的结果。"""

    id: uuid.UUID
    is_written: bool
    identifier: str | None = None
    node_id: str | None = None
    value: object | None = None
    error: str | None = None


class NodeBatchWriteOut(OutputModel):
    """表示批量写入节点值的响应结果。"""

    instance_id: uuid.UUID
    written_count: int
    items: list[NodeWriteResultOut]
