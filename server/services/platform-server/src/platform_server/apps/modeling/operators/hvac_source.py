"""空调样本取数算子，数据由运行引擎预取。"""

import uuid
from dataclasses import asdict, dataclass
from typing import Annotated, Any, Literal, Self

from pydantic import (
    AwareDatetime,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    PREFETCHED_KEY,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.frame import Frame
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    BlockAt,
    ReportBlock,
    RowCounts,
    annotated,
    rows_block,
)

STARTUP_SOURCE = "hvac_startup_source"  # 开机观测源算子编码
SHUTDOWN_SOURCE = "hvac_shutdown_source"  # 停机观测源算子编码
EVENT_SOURCE = "hvac_startup_events"  # 全量开机事件源算子编码
EVENT_FILTER = "hvac_startup_filter"  # 开机样本筛选算子编码
# 空调数据源算子编码集合
HVAC_SOURCES = frozenset({STARTUP_SOURCE, EVENT_SOURCE, SHUTDOWN_SOURCE})
STARTUP_TARGET = "duration_minutes"  # 开机达标时长目标列
SHUTDOWN_TARGET = "hold_minutes"  # 停机达标维持目标列
LOSS_TARGET = "loss_minutes"  # 停机首次失标目标列
HVAC_CONTRACT = "hvac_source"  # 空调数据源契约标识
type HvacSourceKind = Literal[
    "hvac_startup", "hvac_shutdown", "hvac_shutdown_loss"
]
type ShutdownInputMode = Literal["snapshot", "trend_5m"]

type _Serial = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
]


class HvacScopeConfig(OperatorConfig):
    """按房间、单机或指定运行组合读取观测样本。"""

    serial: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        title="空调序号",
        description="指定序号时只取该单机独立运行的样本",
    )
    running_set: tuple[_Serial, ...] | None = Field(
        default=None,
        min_length=2,
        max_length=32,
        title="运行组合",
        description="选择至少两台空调，只取该组合的样本；与单机序号都留空时取整个房间",
        json_schema_extra={"uniqueItems": True},
    )

    @field_validator("running_set")
    @classmethod
    def normalize_running_set(
        cls, value: tuple[str, ...] | None
    ) -> tuple[str, ...] | None:
        """校验组合成员并按升序保存。Args: value。"""
        if value is None:
            return None
        if len(set(value)) != len(value):
            raise ValueError("运行组合不能包含重复的空调序号")
        return tuple(sorted(value))

    @model_validator(mode="after")
    def check_scope(self) -> Self:
        """校验单机范围和组合范围互斥。"""
        if self.serial is not None and self.running_set is not None:
            raise ValueError("空调序号与运行组合请只填一项")
        return self

    @property
    def selected_set(self) -> tuple[str, ...] | None:
        """返回需筛选的精确组合，留空时使用房间样本。"""
        return (self.serial,) if self.serial is not None else self.running_set


class HvacSourceConfig(HvacScopeConfig):
    """历史开机源和关机源的读取配置。"""

    room_id: uuid.UUID = Field(title="房间 UUID")
    row_limit: int = Field(
        default=5000,
        ge=1,
        le=20000,
        title="行数上限",
        description="通用建模保留最近观测行数；默认开机模型使用完整批次。",
    )
    feature_set: Literal["all", "room"] = Field(
        default="all",
        title="特征范围",
        description="all=完整扩展特征；room=房间温湿度及运行组合",
    )


class HvacEventSourceConfig(OperatorConfig):
    """全量事件的数据范围。"""

    room_id: uuid.UUID = Field(title="房间 UUID")
    precomputed_batch_id: uuid.UUID | None = Field(
        default=None, title="已计算的开机批次"
    )


class HvacStartupSourceConfig(HvacSourceConfig):
    """读取开机观测，可显式使用已计算的批次。"""

    precomputed_batch_id: uuid.UUID | None = Field(
        default=None,
        title="已计算的开机批次",
        description="选择已完成的开机批次，沿用已存标签；留空时校验当前批次的达标配置。",
    )


class HvacShutdownSourceConfig(HvacSourceConfig):
    """从已记录的关机事件批次读取停机训练样本。"""

    precomputed_batch_id: uuid.UUID | None = Field(
        default=None,
        title="已计算的关机批次",
        description="选择已完成的关机批次，沿用已存标签；留空时校验并使用当前关机批次。",
    )
    should_exclude_manual: bool = Field(
        default=True,
        title="排除人工标记",
        description="是否剔除在开关机事件页人工排除的关机事件",
    )
    lookback_days: int | None = Field(
        default=None,
        ge=1,
        le=3650,
        title="回看天数（可选）",
        description="留空使用整个关机批次；填写后仅保留截止时刻前若干天的已记录事件",
    )
    until: AwareDatetime | None = Field(
        default=None,
        title="历史窗口结束时刻（可选）",
        description=(
            "带时区的 RFC3339 时刻，例如 2026-08-07T00:00:00+08:00。"
            "留空使用训练时刻。"
        ),
    )
    target: Literal["hold_minutes", "loss_minutes"] = Field(
        default="hold_minutes",
        title="停机训练目标",
        description=(
            "hold_minutes=最后确认达标的分钟数；"
            "loss_minutes=首次确认失标的分钟数（仅使用完整观测）"
        ),
    )
    input_mode: ShutdownInputMode = Field(
        default="snapshot",
        title="停前特征",
        description="snapshot=停前读数；trend_5m=停前读数和连续五分钟温湿度变化率",
        json_schema_extra={"x-dt-visible-when": {"target": [LOSS_TARGET]}},
    )

    @model_validator(mode="after")
    def check_trend_target(self) -> Self:
        """只有失标时长模型使用趋势输入。"""
        if self.input_mode == "trend_5m" and self.target != LOSS_TARGET:
            raise ValueError("停前五分钟趋势仅适用于首次失标目标")
        return self


@dataclass(frozen=True)
class HvacSourceContract:
    """训练数据对应的房间、机组范围及达标配置。"""

    kind: HvacSourceKind
    room_id: str
    serial: str | None
    configuration_fingerprint: str
    feature_version: int
    running_set: tuple[str, ...] | None = None
    precomputed_batch_id: str | None = None
    precomputed_batch_fingerprint: str | None = None
    precomputed_batch_logic_version: int | None = None
    input_mode: ShutdownInputMode = "snapshot"
    training_window_start: str | None = None
    training_window_end: str | None = None
    training_sample_count: int | None = None
    training_group_counts: dict[str, int] | None = None
    readings_window: Literal["preceding_minute"] | None = None


@dataclass(frozen=True, kw_only=True)
class HvacFrame(Frame):
    """携带来源身份的样本帧。"""

    source: HvacSourceContract


class HvacFrameOutput(OperatorBase):
    """空调预取观测样本输出算子基类。"""

    CATEGORY = "source"  # 算子分类
    ICON = "table"  # 算子图标
    ENABLED_IN_SERVING = False  # 推理阶段不启用数据源算子
    # 输出端口定义
    OUTPUTS = (PortSpec(name="frame", label="样本", contract=CONTRACT_FRAME),)

    def __init__(self, config: OperatorConfig) -> None:
        """初始化空调样本输出算子实例。Args: config。"""
        super().__init__(config)
        self.result_frame: HvacFrame | None = None

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """输出预取的空调观测样本帧。Args: inputs。"""
        frame = inputs.get(PREFETCHED_KEY)
        if not isinstance(frame, HvacFrame):
            raise OperatorError("空调观测样本尚未预取")
        self.result_frame = frame
        return {"frame": frame}

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出样本来源契约信息。"""
        if self.result_frame is None:
            return None
        source = self.result_frame.source
        fitted = asdict(source)
        if source.input_mode == "snapshot":
            fitted.pop("input_mode")
        if source.running_set is None:
            fitted.pop("running_set")
        else:
            fitted["running_set"] = list(source.running_set)
        if source.precomputed_batch_id is None:
            fitted.pop("precomputed_batch_id")
        return {
            k: v for k, v in fitted.items() if v is not None or k == "serial"
        }

    def report(self) -> tuple[ReportBlock, ...]:
        """生成空调观测样本规模报告块。"""
        frame = self.result_frame
        if frame is None:
            return ()
        block = rows_block(
            BlockAt(zone="step", title="空调观测样本", port="frame"),
            RowCounts(before=frame.row_count, after=frame.row_count),
        )
        if frame.provenance.is_truncated:
            return (
                annotated(block, "alert", ("已达到行数上限，保留最近观测",)),
            )
        return (block,)


@register_operator
class HvacStartupSource(HvacFrameOutput):
    """输出可用空调冷启动事件特征帧。"""

    CODE = STARTUP_SOURCE  # 算子编码
    NAME = "空调开机观测（旧图）"  # 算子显示名
    # 算子描述
    DESCRIPTION = "读取空调冷启动观测，目标列为达标分钟 duration_minutes"
    CONFIG_MODEL = HvacStartupSourceConfig  # 参数模型


@register_operator
class HvacStartupEvents(HvacFrameOutput):
    """输出房间批次的全部开机事件与审计列。"""

    CODE = EVENT_SOURCE  # 算子编码
    NAME = "全部开机事件"  # 算子显示名
    # 算子描述
    DESCRIPTION = "读取选定房间和批次的全部事件与全部列，无标签时长保留为空"
    CONFIG_MODEL = HvacEventSourceConfig  # 参数模型


@register_operator
class HvacShutdownSource(HvacFrameOutput):
    """输出已记录关机批次中的停机观测特征帧。"""

    CODE = SHUTDOWN_SOURCE  # 算子编码
    NAME = "空调停机观测"  # 算子显示名
    # 算子描述
    DESCRIPTION = (
        "读取已记录的关机事件批次，可训练达标维持下界或首次实测失标所需分钟数"
    )
    CONFIG_MODEL = HvacShutdownSourceConfig  # 参数模型
