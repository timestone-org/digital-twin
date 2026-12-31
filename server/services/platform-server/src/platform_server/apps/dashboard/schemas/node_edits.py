"""定义候选预览与局部保存共用的节点补丁模型。"""

from typing import Literal, Self
from uuid import UUID

from pydantic import Field, JsonValue, model_validator

from platform_server.apps.dashboard.schemas.common import (
    InputModel,
    OutputModel,
    reject_non_finite_json,
)

_MIN_INT4 = -2_147_483_648  # 32 位有符号整数下限
_MAX_INT4 = 2_147_483_647  # 32 位有符号整数上限

Twin2dTarget = Literal[
    "style",
    "style_prim",
    "style_variant",
    "node",
    "node_prim",
    "edge",
    "canvas",
]
_TARGET_REQUIRED_IDS: dict[str, tuple[str, ...]] = {  # 各 2D 目标必填标识
    "style": ("style_id",),
    "style_prim": ("style_id", "prim_id"),
    "style_variant": ("style_id", "variant_id"),
    "node": ("node_id",),
    "node_prim": ("node_id", "prim_id"),
    "edge": ("edge_id",),
    "canvas": (),
}
_ALL_TWIN2D_ID_FIELDS = (  # 2D 局部编辑全部标识字段名
    "style_id",
    "node_id",
    "prim_id",
    "variant_id",
    "edge_id",
)


class Twin2dEditOp(InputModel):
    """按稳定标识局部修改 2D 孪生样式、设备、图元、变体、连线或画布。"""

    target: Twin2dTarget
    style_id: str | None = Field(default=None, min_length=1, max_length=128)
    node_id: str | None = Field(default=None, min_length=1, max_length=128)
    prim_id: str | None = Field(default=None, min_length=1, max_length=128)
    variant_id: str | None = Field(default=None, min_length=1, max_length=128)
    edge_id: str | None = Field(default=None, min_length=1, max_length=128)
    patch: dict[str, JsonValue] = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def check_target_ids(self) -> Self:
        """校验目标类型与所需稳定标识组合及有限数值。"""
        required = set(_TARGET_REQUIRED_IDS[self.target])
        for field_name in _ALL_TWIN2D_ID_FIELDS:
            value = getattr(self, field_name)
            if field_name in required and not (
                isinstance(value, str) and value.strip()
            ):
                raise ValueError(f"target={self.target} 必须提供 {field_name}")
            if field_name not in required and value is not None:
                raise ValueError(f"target={self.target} 不接受 {field_name}")
        reject_non_finite_json(self.patch)
        return self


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
    twin2d_ops: list[Twin2dEditOp] = Field(
        default_factory=list[Twin2dEditOp],
        max_length=128,
        description=(
            "仅 twin-2d-view 可用：按样式/设备/图元/变体/连线稳定 ID "
            "局部修改 2D 子文档，区分共享样式修改与单台设备覆盖，"
            "保留未触及的素材、端口、槽位、绑定、连线与兼容字段。"
        ),
    )
    geometry: Geometry = Field(default_factory=Geometry)

    @model_validator(mode="after")
    def check_nonempty(self) -> Self:
        """校验节点修改至少包含一项有效变更且数值有限。"""
        if (
            not self.set_config
            and not self.patch_config
            and not self.twin2d_ops
            and not self.geometry.model_dump(exclude_none=True)
        ):
            raise ValueError("节点修改至少需要一项配置、2D 局部操作或几何属性")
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
