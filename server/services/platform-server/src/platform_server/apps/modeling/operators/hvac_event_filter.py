"""显式筛选开机训练行并移除事后审计字段。"""

from collections import Counter
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    ColumnsByPort,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_BOOLEAN,
    DTYPE_NUMBER,
    DTYPE_STRING,
    ROLE_IGNORED,
    FrameColumn,
    Provenance,
)
from platform_server.apps.modeling.operators.hvac_source import (
    EVENT_FILTER,
    STARTUP_TARGET,
    HvacFrame,
    HvacFrameOutput,
    HvacScopeConfig,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import (
    NOTE_ALERT,
    BlockAt,
    ReportBlock,
    RowCounts,
    annotated,
    rows_block,
)

AUDIT_KEYS = (  # 事后审计字段列名
    "event_id",
    "batch_id",
    "room_id",
    "started_at",
    "complied_at",
    "running_set",
    "outcome",
    "is_excluded",
    "exclusion_reason",
    "is_assessed",
    "is_label_consistent",
    "event_readings",
    "created_at",
    "updated_at",
    "predicted_duration_minutes",
    "prediction_source",
    "predicted_model_version_id",
)
AUDIT_COLUMNS = tuple(  # 事后审计列定义
    FrameColumn(
        key,
        key,
        (
            DTYPE_BOOLEAN
            if key.startswith("is_")
            else (
                DTYPE_NUMBER
                if key == "predicted_duration_minutes"
                else DTYPE_STRING
            )
        ),
        role=ROLE_IGNORED,
    )
    for key in AUDIT_KEYS
)


class StartupFilterConfig(HvacScopeConfig):
    """开机训练样本筛选算子的配置参数。"""

    max_minutes: float | None = Field(
        default=60, ge=0, title="达标时长上限（分钟，可清空）"
    )
    row_limit: int | None = Field(
        default=None, ge=1, title="仅保留最近行数（可清空）"
    )
    should_exclude_manual: bool = Field(default=True, title="排除人工标记")
    should_require_assessment: bool = Field(
        default=True, title="仅使用已评估配置"
    )
    should_require_consistency: bool = Field(
        default=True, title="仅使用标签一致的事件"
    )

    def accepts(
        self,
        duration: object,
        *,
        is_excluded: bool,
        is_assessed: bool,
        is_consistent: bool,
    ) -> bool:
        """判断事件是否满足筛选条件。

        Args: duration, is_excluded, is_assessed, is_consistent。
        """
        return (
            isinstance(duration, int | float)
            and (self.max_minutes is None or duration <= self.max_minutes)
            and (not self.should_exclude_manual or not is_excluded)
            and (not self.should_require_assessment or is_assessed)
            and (not self.should_require_consistency or is_consistent)
        )


@register_operator
class HvacEventFilter(HvacFrameOutput):
    """筛选可用开机训练样本并移除事后审计列。"""

    CODE = EVENT_FILTER  # 算子编码
    NAME = "开机训练样本筛选"  # 算子显示名
    # 算子描述
    DESCRIPTION = "保留有达标标签的事件（含零分钟），按配置筛行并移除事后审计列"
    CONFIG_MODEL = StartupFilterConfig  # 参数模型
    CATEGORY = "preprocess"  # 算子分类
    ICON = "list-checks"  # 算子图标
    INPUTS = (  # 输入端口定义
        PortSpec(name="frame", label="全部开机事件", contract=CONTRACT_FRAME),
    )
    CHANGES_ROW_COUNT = True  # 是否改变输出行数

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """推断移除审计列后的输出列名。Args: config, inputs。"""
        del config
        keys = inputs.get("frame")
        return {
            "frame": (
                tuple(key for key in keys if key not in AUDIT_KEYS)
                if keys is not None
                else None
            )
        }

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """执行样本筛选并输出不含审计列的训练帧。Args: inputs。"""
        frame = inputs.get("frame")
        if not isinstance(frame, HvacFrame) or not set(AUDIT_KEYS) <= set(
            frame.keys
        ):
            raise OperatorError(
                "开机训练样本筛选需要包含审计字段的完整开机事件"
            )
        self.input_count = frame.row_count
        config = StartupFilterConfig.model_validate(self.config.model_dump())
        at = {
            key: frame.position_of(key) for key in (*AUDIT_KEYS, STARTUP_TARGET)
        }
        wanted = "+".join(config.selected_set or ())
        qualified, picked = _qualified(frame, config, at, wanted)
        selected = picked[-config.row_limit :] if config.row_limit else picked
        positions = [
            i
            for i, col in enumerate(frame.columns)
            if col.key not in AUDIT_KEYS
        ]
        source = replace(
            frame.source,
            serial=config.serial,
            running_set=config.running_set,
            training_sample_count=len(qualified),
            training_group_counts=dict(
                Counter(str(frame.rows[i][at["running_set"]]) for i in selected)
            ),
        )
        index = (
            tuple(frame.index[i] for i in selected)
            if frame.index is not None
            else None
        )
        self.result_frame = replace(
            frame,
            columns=tuple(frame.columns[j] for j in positions),
            rows=tuple(
                tuple(frame.rows[i][j] for j in positions) for i in selected
            ),
            index=index,
            source=source,
            provenance=_period(frame, index, len(selected) < len(picked)),
        )
        return {"frame": self.result_frame}

    def report(self) -> tuple[ReportBlock, ...]:
        """生成样本筛选结果报告块。"""
        if self.result_frame is None:
            return ()
        counts = RowCounts(
            before=self.input_count,
            after=self.result_frame.row_count,
            dropped=max(0, self.input_count - self.result_frame.row_count),
        )
        block = rows_block(
            BlockAt(zone="step", title="开机训练样本筛选", port="frame"),
            counts,
        )
        if self.result_frame.provenance.is_truncated:
            block = annotated(
                block,
                NOTE_ALERT,
                ["符合条件的事件超过最大样本行数上限，仅保留最近的样本"],
            )
        return (block,)


def _qualified(
    frame: HvacFrame,
    config: StartupFilterConfig,
    at: dict[str, int],
    wanted: str,
) -> tuple[list[int], list[int]]:
    """筛选合格样本及匹配运行范围的样本下标。

    Args: frame, config, at, wanted。
    """
    qualified: list[int] = []
    picked: list[int] = []
    for index, row in enumerate(frame.rows):
        duration = row[at[STARTUP_TARGET]]
        if row[at["outcome"]] != "usable" or not config.accepts(
            duration,
            is_excluded=bool(row[at["is_excluded"]]),
            is_assessed=bool(row[at["is_assessed"]]),
            is_consistent=bool(row[at["is_label_consistent"]]),
        ):
            continue
        qualified.append(index)
        if not wanted or row[at["running_set"]] == wanted:
            picked.append(index)
    return qualified, picked


def _period(
    frame: HvacFrame, index: tuple[int, ...] | None, is_truncated: bool
) -> Provenance:
    """根据筛选后时间索引更新数据来源元数据。

    Args: frame, index, is_truncated。
    """
    first = datetime.fromtimestamp(index[0] / 1000, UTC) if index else None
    last = datetime.fromtimestamp(index[-1] / 1000, UTC) if index else None
    return replace(
        frame.provenance,
        since=first,
        until=last,
        observed_until=last,
        is_truncated=is_truncated,
    )
