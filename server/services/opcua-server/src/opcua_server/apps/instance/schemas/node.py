"""定义节点管理相关的请求与响应模型。"""

import uuid
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from lib.web import Page
from opcua_server.apps.instance.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

NodeClass = Literal["object", "variable", "property", "method"]
IdentifierKind = Literal["numeric", "string"]
DataType = Literal[
    "boolean",
    "sbyte",
    "byte",
    "int16",
    "uint16",
    "int32",
    "uint32",
    "int64",
    "uint64",
    "float",
    "double",
    "string",
    "datetime",
    "guid",
    "byte_string",
]

Identifier = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)
]
BrowseName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128)
]
NodeDescription = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=255)
]

VALUE_RANK_MIN = -3  # 维度等级最小值
INT32_MAX = 2**31 - 1  # 32 位有符号整数上限
ARRAY_DIMENSIONS_MAX_LENGTH = 32  # 数组维度最大长度
ACCESS_LEVEL_MIN = 0  # 访问级别最小值
ACCESS_LEVEL_MAX = 255  # 访问级别最大值
ArrayDimension = Annotated[int, Field(ge=0, le=INT32_MAX)]


class NodeOut(OutputModel):
    """表示节点定义响应。"""

    id: uuid.UUID
    instance_id: uuid.UUID
    parent_id: uuid.UUID | None = None
    browse_name: str
    node_class: str
    identifier: str
    identifier_kind: str
    node_id: str
    data_type: str | None = None
    value_rank: int
    array_dimensions: list[int] | None = None
    access_level: int
    initial_value: object | None = None
    description: str | None = None
    created_at: Utc
    updated_at: Utc


class NodePageOut(Page[NodeOut]):
    """表示节点分页列表与当前版本号。"""

    revision: str


class NodeValueOut(OutputModel):
    """表示节点的当前值与在线状态。"""

    identifier: str
    node_id: str
    value: object | None = None
    data_type: str | None = None
    is_live: bool


class NodeCreateIn(InputModel):
    """表示创建节点的请求参数。"""

    identifier: Identifier
    identifier_kind: IdentifierKind = "string"
    browse_name: BrowseName
    node_class: NodeClass = "variable"
    parent_id: uuid.UUID | None = None
    data_type: DataType | None = None
    value_rank: int = Field(default=-1, ge=VALUE_RANK_MIN, le=INT32_MAX)
    array_dimensions: list[ArrayDimension] | None = Field(
        default=None, max_length=ARRAY_DIMENSIONS_MAX_LENGTH
    )
    access_level: int = Field(
        default=1, ge=ACCESS_LEVEL_MIN, le=ACCESS_LEVEL_MAX
    )
    initial_value: object | None = None
    description: NodeDescription | None = None


class NodeUpdateIn(InputModel):
    """表示更新节点定义的请求参数。"""

    browse_name: BrowseName | None = None
    data_type: DataType | None = None
    access_level: int | None = Field(
        default=None, ge=ACCESS_LEVEL_MIN, le=ACCESS_LEVEL_MAX
    )
    initial_value: object | None = None
    description: NodeDescription | None = None


class NodeWriteIn(InputModel):
    """表示写入节点值的请求参数。"""

    value: object


class NodeWriteOut(OutputModel):
    """表示节点写值操作的结果响应。"""

    identifier: str
    node_id: str
    value: object | None = None


class NodeMutationOut(OutputModel):
    """表示节点变更结果及待生效字段。"""

    node: NodeOut
    pending_fields: list[str] = Field(default_factory=list[str])
