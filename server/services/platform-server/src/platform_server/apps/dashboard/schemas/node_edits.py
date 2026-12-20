"""定义候选预览与局部保存共用的节点补丁模型。"""

from typing import Self
from uuid import UUID

from pydantic import Field, JsonValue, model_validator

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    OutputModel,
    reject_non_finite_json,
)

_MIN_INT4 = -2_147_483_648  # 32 位有符号整数下限
_MAX_INT4 = 2_147_483_647  # 32 位有符号整数上限


class Geometry(InputModel):
    """定义节点的局部几何属性补丁。"""

    x_px: int | None = Field(default=None, alias="x", ge=-100000, le=100000)
    y_px: int | None = Field(default=None, alias="y", ge=-100000, le=100000)
    width_px: int | None = Field(default=None, alias="w", ge=1, le=100000)
    height_px: int | None = Field(default=None, alias="h", ge=1, le=100000)
    z_index: int | None = Field(default=None, ge=_MIN_INT4, le=_MAX_INT4)
    is_visible: bool | None = None


class NodeEdit(InputModel):
    """定义单个节点的配置与几何局部修改项。"""

    node_id: UUID
    set_config: dict[str, JsonValue] = Field(
        default_factory=dict, max_length=128
    )
    patch_config: dict[str, JsonValue] = Field(
        default_factory=dict,
        max_length=128,
        description=(
            "按点分及数组下标路径局部修补嵌套配置"
            "（如 items[0].trueColor、unit.tone、__cardStyle.bg），"
            "不替换整数组或其他未改动键。"
        ),
    )
    geometry: Geometry = Field(default_factory=Geometry)

    @model_validator(mode="after")
    def check_nonempty(self) -> Self:
        """校验节点修改至少包含一项有效变更且数值有限。"""
        if (
            not self.set_config
            and not self.patch_config
            and not self.geometry.model_dump(exclude_none=True)
        ):
            raise ValueError("节点修改至少需要一项配置或几何属性")
        reject_non_finite_json(self.set_config)
        reject_non_finite_json(self.patch_config)
        return self


class EditBatch(InputModel):
    """定义带版本校验的节点批量局部修改请求。"""

    expected_version: int = Field(ge=1, le=_MAX_INT4)
    edits: list[NodeEdit] = Field(min_length=1, max_length=200)

    @model_validator(mode="after")
    def check_unique(self) -> Self:
        """校验批量修改中每个节点仅出现一次。"""
        if len({item.node_id for item in self.edits}) != len(self.edits):
            raise ValueError("同一节点的修改需合并成一项")
        return self


class EditReceiptOut(OutputModel):
    """定义节点批量局部修改的回执出参。"""

    command_id: UUID
    dashboard_id: UUID
    base_version: int
    saved_version: int
    node_ids: list[UUID]
    digest: str
    is_replay: bool
