"""预测下发面的对外模型。口径见 docs/AC_PUBLISH_DESIGN.md §8。"""

import uuid

from pydantic import Field

from platform_server.apps.hvac.publications import (
    PublicationKind,
    publication_kind,
)
from platform_server.apps.hvac.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

MAX_SET_BINDINGS = 64  # 单个模型允许绑定的组合点位上限


class SetBindingIn(InputModel):
    """定义单个服务组合与数字点位的绑定关系。"""

    set_key: str = Field(min_length=1, max_length=256)
    node_id: uuid.UUID


class PublicationPutIn(InputModel):
    """定义全量保存的发布配置。"""

    opcua_instance_id: uuid.UUID
    recommendation_node_id: uuid.UUID | None = None
    shutdown_loss_node_id: uuid.UUID | None = None
    set_bindings: list[SetBindingIn] = Field(
        default_factory=list[SetBindingIn], max_length=MAX_SET_BINDINGS
    )
    is_enabled: bool = False


class SetBindingOut(OutputModel):
    """表示单个组合点位绑定及其当前服务状态。"""

    set_key: str
    node_id: uuid.UUID
    identifier: str
    is_serving: bool


class PublicationOut(OutputModel):
    """表示模型的发布配置与最近一次发布状态。"""

    model_id: uuid.UUID
    opcua_instance_id: uuid.UUID
    recommendation_node_id: uuid.UUID | None
    recommendation_identifier: str | None
    shutdown_loss_node_id: uuid.UUID | None
    shutdown_loss_identifier: str | None
    is_enabled: bool
    is_fully_bound: bool
    unbound_set_keys: list[str]
    set_bindings: list[SetBindingOut]
    last_published_at: Utc | None
    last_status: str | None
    last_error: str | None


class PublishItemOut(OutputModel):
    """表示单次下发中单个点位的写入结果。"""

    set_key: str | None
    kind: PublicationKind = Field(
        default_factory=lambda data: publication_kind(data["set_key"])
    )
    identifier: str | None
    value: str | float | None
    is_written: bool
    error: str | None


class PublishOut(OutputModel):
    """表示单次预测下发结果及各点位写入状态。"""

    model_id: uuid.UUID
    status: str
    published_at: Utc
    written_count: int
    items: list[PublishItemOut]
    error: str | None
