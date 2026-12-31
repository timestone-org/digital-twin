"""定义数据源配置、地址空间浏览、连通性测试与写值接口的数据契约。"""

import uuid
from typing import Any

from pydantic import Field, SecretStr, StrictBool, field_validator

from collectwire import (
    DEFAULT_BROWSE_LIMIT,
    MAX_BROWSE_LIMIT,
    MAX_BROWSE_TOKEN_LENGTH,
    MAX_SUBTREE_ITEMS,
    DataType,
)
from platform_server.apps.collect.models import MIN_INTERVAL_MS
from platform_server.apps.collect.protocols import (
    Protocol,
    ReadableProtocol,
    ReadMode,
)
from platform_server.apps.collect.schemas.common import (
    MAX_INT4,
    Address,
    Code,
    InputModel,
    Label,
    Note,
    OutputModel,
    UpdateModel,
    Utc,
)

MAX_OPTIONS = 32  # 连接参数条数上限


class ClientCertificateReplaceIn(InputModel):
    """更换前必须确认当前指纹及影响范围。"""

    expected_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    confirmed: StrictBool

    @field_validator("confirmed")
    @classmethod
    def require_confirmation(cls, is_confirmed: bool) -> bool:
        """校验已确认更换客户端证书。Args: is_confirmed。"""
        if not is_confirmed:
            raise ValueError("请先确认更换客户端证书")
        return is_confirmed


class ClientCertificateOut(OutputModel):
    """采集器共享的客户端公钥证书及其核验信息。"""

    subject: str
    issuer: str
    application_uri: str
    sha256: str
    not_valid_before: Utc
    not_valid_after: Utc
    certificate_der: str
    can_replace: bool = False


class SourceRuntimeOut(OutputModel):
    """数据源当前采集运行态。"""

    state: str
    point_count: int
    error_category: str | None
    error_detail: str | None
    leader_instance: str | None
    updated_at: Utc | None


class SourceOut(OutputModel):
    """数据源配置与运行态出参，不含连接口令明文或密文。"""

    id: uuid.UUID
    name: str
    code: str
    description: str | None
    protocol: ReadableProtocol
    endpoint: str
    username: str | None
    has_credential: bool
    options_json: dict[str, str]
    read_mode: ReadMode
    poll_interval_ms: int
    is_enabled: bool
    point_count: int
    live_point_limit: int
    runtime: SourceRuntimeOut
    created_at: Utc
    updated_at: Utc


class SourceCreateIn(InputModel):
    """新建数据源入参。"""

    name: Label
    code: Code
    description: Note | None = None
    protocol: Protocol
    endpoint: Address
    username: Label | None = None
    credential: SecretStr | None = None
    options_json: dict[str, str] = Field(
        default_factory=dict[str, str], max_length=MAX_OPTIONS
    )
    read_mode: ReadMode = "subscribe"
    poll_interval_ms: int = Field(default=1000, ge=MIN_INTERVAL_MS, le=MAX_INT4)
    is_enabled: bool = True


class SourceUpdateIn(UpdateModel):
    """更新数据源入参；缺省字段保持不变，编码不可修改。"""

    NON_NULLABLE = frozenset(  # 禁止置空的数据源字段
        {
            "name",
            "endpoint",
            "options_json",
            "read_mode",
            "poll_interval_ms",
            "is_enabled",
        }
    )

    name: Label | None = None
    description: Note | None = None
    endpoint: Address | None = None
    username: Label | None = None
    credential: SecretStr | None = None
    options_json: dict[str, str] | None = Field(
        default=None, max_length=MAX_OPTIONS
    )
    read_mode: ReadMode | None = None
    poll_interval_ms: int | None = Field(
        default=None, ge=MIN_INTERVAL_MS, le=MAX_INT4
    )
    is_enabled: bool | None = None


class BrowseItemOut(OutputModel):
    """地址空间条目；address 可直接用于点位配置。"""

    address: str
    name: str
    has_children: bool
    is_variable: bool
    data_type: DataType | None = None


class BrowseIn(InputModel):
    """浏览一页地址空间；续页令牌只适用于原文件夹及当前会话。"""

    parent: Address | None = None
    limit: int = Field(default=DEFAULT_BROWSE_LIMIT, ge=1, le=MAX_BROWSE_LIMIT)
    continuation_token: str | None = Field(
        default=None, min_length=1, max_length=MAX_BROWSE_TOKEN_LENGTH
    )


class SubtreeIn(InputModel):
    """子树浏览入参，指定起始父节点。"""

    parent: Address | None = None


class BrowseOut(OutputModel):
    """一页浏览结果；存在续页时由用户显式继续加载。"""

    items: list[BrowseItemOut] = Field(max_length=MAX_BROWSE_LIMIT)
    continuation_token: str | None = None
    has_more: bool = False


class SubtreeItemOut(BrowseItemOut):
    """子树浏览条目，包含其所属父节点标识。"""

    parent: str | None


class SubtreeOut(OutputModel):
    """子树浏览结果及截断状态。"""

    items: list[SubtreeItemOut] = Field(max_length=MAX_SUBTREE_ITEMS)
    is_truncated: bool


class ConnectivityOut(OutputModel):
    """数据源连通性测试结论。"""

    source_id: uuid.UUID
    is_reachable: bool
    detail: str | None


class WriteIn(InputModel):
    """向现场下发一个写值。"""

    value: Any = Field(description="写下去的值，类型由点位的 data_type 决定")


class WriteOut(OutputModel):
    """一次下发的结论。"""

    point_id: uuid.UUID
    node_key: str
    is_written: bool
