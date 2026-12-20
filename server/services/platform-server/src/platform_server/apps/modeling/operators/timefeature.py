"""提供按行时刻提取小时、星期、月份等时间特征列的算子。"""

from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field

from platform_server.apps.modeling.operators.base import (
    CONTRACT_FRAME,
    ColumnsByPort,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    PortSpec,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    CellValue,
    Frame,
    FrameColumn,
    frame_input,
)
from platform_server.apps.modeling.operators.registry import register_operator
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.operators.timeblocks import (
    PART_DAYOFYEAR,
    PART_LABELS,
    TimeRun,
    time_blocks,
)

type TimePart = Literal["hour", "dayofweek", "month", "dayofyear", "is_weekend"]
DEFAULT_TIME_PARTS: tuple[TimePart, ...] = ("hour",)  # 默认时间特征类型
TIME_PARTS: tuple[str, ...] = (  # 支持的时间特征类型
    "hour",
    "dayofweek",
    "month",
    "dayofyear",
    "is_weekend",
)
COLUMN_PREFIX = "ts_"  # 派生特征列名前缀
_SATURDAY = 5  # 周六对应的星期序号
_FITTED_TZ = "tz_offset_minutes"  # 拟合参数中的偏移键
FITTED_TIMEZONE = "timezone"  # 拟合参数中的时区名称键


def has_legacy_utc_offset(params: dict[str, object]) -> bool:
    """判断历史步骤是否缺少冻结的业务时区偏移。Args: params。"""
    return params.get(_FITTED_TZ) is None and FITTED_TIMEZONE not in params


def _fitted_timezone(params: dict[str, Any]) -> ZoneInfo | None:
    """按冻结的名称恢复业务时区。Args: params。"""
    if FITTED_TIMEZONE not in params:
        return None
    key = params[FITTED_TIMEZONE]
    if not isinstance(key, str) or not key:
        raise OperatorError("时间特征缺少可用的业务时区名称")
    try:
        return ZoneInfo(key)
    except (ValueError, ZoneInfoNotFoundError) as error:
        raise OperatorError("时间特征的业务时区不可用") from error


class TimeFeatureConfig(OperatorConfig):
    """时间特征提取的配置参数。"""

    parts: list[TimePart] = Field(
        default_factory=lambda: list(DEFAULT_TIME_PARTS),
        min_length=1,
        title="时间特征类型",
        description=(
            "hour=小时(0-23)；dayofweek=星期(周一0…周日6)；month=月份(1-12)；"
            "dayofyear=年内第几天(1-366)；is_weekend=是否周末(0/1)"
        ),
        json_schema_extra={"default": list(DEFAULT_TIME_PARTS)},
    )


@register_operator
class TimeFeature(OperatorBase):
    """按业务时区从每行时刻提取时间特征列。"""

    CODE = "time_feature"  # 算子标识
    NAME = "时间特征"  # 算子名称
    DESCRIPTION = "从记录时间提取小时、星期或月份等特征"  # 算子说明
    CATEGORY = "feature"  # 算子分类
    ICON = "calendar"  # 算子图标
    CONFIG_MODEL = TimeFeatureConfig  # 配置模型
    # 输入端口
    INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输入"),)
    # 输出端口
    OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME, label="输出"),)
    SERVING_NEEDS_INDEX = True  # 推理期需要时间索引

    def __init__(self, config: OperatorConfig) -> None:
        """初始化时间特征算子。Args: config。"""
        super().__init__(config)
        self._ran: TimeRun | None = None
        self._timezone: ZoneInfo | None = None

    @property
    def _config(self) -> TimeFeatureConfig:
        """返回校验后的时间特征配置。"""
        if not isinstance(self.config, TimeFeatureConfig):  # pragma: no cover  # 注册表保证参数类型  # noqa: E501  # fmt: skip
            raise OperatorError("时间特征拿到了不匹配的参数")
        return self.config

    @classmethod
    def describe_columns(
        cls, config: OperatorConfig, inputs: ColumnsByPort
    ) -> ColumnsByPort:
        """推导追加时间特征列后的输出列集。Args: config, inputs。"""
        given = inputs.get("frame")
        if given is None or not isinstance(config, TimeFeatureConfig):
            return {"frame": None}
        return {"frame": (*given, *_made_keys(_deduped(list(config.parts))))}

    def run(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """按行时刻提取并追加时间特征列。Args: inputs。"""
        frame = frame_input(inputs, "frame")
        if frame.index is None:
            raise OperatorError(
                "这份数据没有时刻，造不出时间特征——推理时请在请求里带上时刻"
            )
        timezone = self.business_timezone
        if timezone is not None and timezone != "UTC":
            self._timezone = ZoneInfo(timezone)
        parts = _deduped(list(self._config.parts))
        _refuse_collisions(frame, parts)
        made = [
            _made_column(
                part, frame.index, self.tz_offset_minutes, self._timezone
            )
            for part in parts
        ]
        result = _appended(frame, parts, made)
        self._ran = self._recorded(result, parts, frame.index)
        return {"frame": result}

    def dump_fitted(self) -> dict[str, Any] | None:
        """导出冻结的业务时区参数。"""
        if self._timezone is not None and self._timezone.key != "UTC":
            return {FITTED_TIMEZONE: self._timezone.key}
        return {_FITTED_TZ: self.tz_offset_minutes}

    def load_fitted(self, params: dict[str, Any]) -> None:
        """加载冻结的业务时区参数。Args: params。"""
        self.validate_fitted(params)
        self._timezone = _fitted_timezone(params)
        self.business_timezone = None
        offset = params.get(_FITTED_TZ)
        if isinstance(offset, int):
            self.tz_offset_minutes = offset

    @classmethod
    def validate_fitted(cls, params: dict[str, Any]) -> None:
        """校验冻结的时区参数合法性。Args: params。"""
        offset = params.get(_FITTED_TZ)
        if offset is not None and (
            isinstance(offset, bool) or not isinstance(offset, int)
        ):
            raise OperatorError("时间特征的时区偏移必须是整数分钟")
        _fitted_timezone(params)

    def report(self) -> tuple[ReportBlock, ...]:
        """返回时间特征步骤的结果报告块。"""
        return () if self._ran is None else time_blocks(self._ran)

    def _recorded(
        self, result: Frame, parts: list[str], index: tuple[int, ...]
    ) -> TimeRun:
        """记录本步骤的执行摘要。Args: result, parts, index。"""
        return TimeRun(
            made=_made_keys(parts),
            parts=tuple(parts),
            result=result,
            months=(
                tuple(
                    _local(moment, self.tz_offset_minutes, self._timezone).month
                    for moment in index
                )
                if PART_DAYOFYEAR in parts
                else ()
            ),
            tz_offset_minutes=self.tz_offset_minutes,
            span=(min(index), max(index)) if index else None,
            business_timezone=self._timezone.key if self._timezone else None,
        )


def _made_keys(parts: list[str]) -> tuple[str, ...]:
    """生成各时间成分对应的列键。Args: parts。"""
    return tuple(f"{COLUMN_PREFIX}{part}" for part in parts)


def _deduped(parts: list[str]) -> list[str]:
    """按原始顺序去重时间成分列表。Args: parts。"""
    seen: list[str] = []
    for part in parts:
        if part not in seen:
            seen.append(part)
    return seen


def _refuse_collisions(frame: Frame, parts: list[str]) -> None:
    """校验待生成列名与已有列不冲突。Args: frame, parts。"""
    taken = set(frame.keys) & set(_made_keys(parts))
    if taken:
        raise OperatorError(
            f"要造的列名已经有了：{'、'.join(sorted(taken))}。"
            "请先把上游那几列改名或去掉"
        )


def _made_column(
    part: str,
    index: tuple[int, ...],
    tz_offset_minutes: int,
    timezone: ZoneInfo | None,
) -> list[CellValue]:
    """计算单个时间成分在各行上的取值。

    Args: part, index, tz_offset_minutes, timezone。
    """
    return [
        _part_of(part, _local(moment, tz_offset_minutes, timezone))
        for moment in index
    ]


def _local(
    moment: int, tz_offset_minutes: int, timezone: ZoneInfo | None
) -> datetime:
    """将 UTC 毫秒时间戳换算为业务时区时刻。

    Args: moment, tz_offset_minutes, timezone。
    """
    if timezone is not None:
        return datetime.fromtimestamp(moment / 1000, timezone)
    return datetime.fromtimestamp(moment / 1000, UTC) + timedelta(
        minutes=tz_offset_minutes
    )


def _part_of(part: str, moment: datetime) -> float:
    """提取时刻对应的指定时间成分取值。Args: part, moment。"""
    if part == "hour":
        return float(moment.hour)
    if part == "dayofweek":
        return float(moment.weekday())
    if part == "month":
        return float(moment.month)
    if part == "dayofyear":
        return float(moment.timetuple().tm_yday)
    return 1.0 if moment.weekday() >= _SATURDAY else 0.0


def _appended(
    frame: Frame, parts: list[str], made: list[list[CellValue]]
) -> Frame:
    """将新生成的时间特征列追加到数据帧。Args: frame, parts, made。"""
    columns = (
        *frame.columns,
        *(
            FrameColumn(
                key=f"{COLUMN_PREFIX}{part}",
                name=PART_LABELS[part],
                dtype=DTYPE_NUMBER,
            )
            for part in parts
        ),
    )
    rows = tuple(
        (*row, *(column[position] for column in made))
        for position, row in enumerate(frame.rows)
    )
    return Frame(
        columns=columns,
        rows=rows,
        index=frame.index,
        index_name=frame.index_name,
        provenance=frame.provenance,
    )
