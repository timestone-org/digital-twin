"""提供模型可服务表示的校验、编译与推理执行能力。"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol, runtime_checkable

from platform_server.apps.modeling.operators import (
    CHANNEL_BINARY,
    Frame,
    FrameColumn,
    OperatorError,
    PredictionPostprocess,
    registry,
)
from platform_server.apps.modeling.operators.anomaly import TASK_ANOMALY
from platform_server.apps.modeling.operators.frame import (
    DTYPE_BOOLEAN,
    DTYPE_NUMBER,
    DTYPE_STRING,
    numbers_of,
)
from platform_server.apps.modeling.operators.postprocess import (
    COMPLIANCE_FACT,
    HvacComplianceZero,
    apply_compliance,
)
from platform_server.apps.modeling.operators.timefeature import (
    FITTED_TIMEZONE,
    TimeFeature,
    has_legacy_utc_offset,
)
from platform_server.apps.modeling.services.input_defaults import (
    leading_input_defaults,
)
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_list,
    as_text,
    as_texts,
)

SERVING_FORMAT_VERSION = "2.1"  # 默认可服务表示格式版本
SERVING_NAMED_TIMEZONE_VERSION = "2.2"  # 命名时区可服务格式版本
SERVING_TYPED_ENTRY_VERSION = "2.3"  # 强类型入口可服务格式版本
SERVING_FROZEN_DEFAULT_FORMATS = (  # 支持冻结缺省值的格式版本集合
    SERVING_FORMAT_VERSION,
    SERVING_NAMED_TIMEZONE_VERSION,
    SERVING_TYPED_ENTRY_VERSION,
)
SERVING_FORMAT_V2 = "2.0"  # 2.0 入口契约格式版本
SERVING_FORMAT_V1 = "1.0"  # 1.0 入口契约格式版本

_FIELD_VERSION = "format_version"  # 格式版本字段名
_FIELD_INPUTS = "input_columns"  # 1.0 输入列字段名
_FIELD_ENTRY = "entry_columns"  # 入口列契约字段名
_FIELD_KEY = "key"  # 列键字段名
_FIELD_STEPS = "steps"  # 推理步骤列表字段名
_FIELD_OPERATOR = "operator"  # 算子编码字段名
_FIELD_CONFIG = "config"  # 算子配置字段名
_FIELD_FITTED = "fitted"  # 拟合参数字段名
_FIELD_EXPECTED = "expected_input_columns"  # 期望输入列字段名
PREDICTION_KEY = "__prediction__"  # 预测结果列内部键名

type PredictionValue = float | str | bool | None
type PredictionRow = tuple[Sequence[PredictionValue], datetime | None]


@runtime_checkable
class _StructuredRule(Protocol):
    """声明结构化规则算子的批量计算契约。"""

    def calculate_rows(self, frame: Frame) -> list[dict[str, object]]:
        """按输入数据帧批量计算规则结果。Args: frame。"""
        ...


@dataclass(frozen=True)
class _Step:
    """描述可服务推理链路中的单个步骤。"""

    operator: str
    config: dict[str, Any]
    fitted: dict[str, Any]
    expected: tuple[str, ...]


class CompiledModel:
    """封装已编译模型并按入口位置顺序执行推理或规则计算。"""

    def __init__(
        self,
        *,
        features: tuple[str, ...],
        steps: tuple[_Step, ...],
        estimator: object | None = None,
        input_defaults: dict[str, float] | None = None,
        entry_dtypes: tuple[str, ...] | None = None,
    ) -> None:
        """初始化已编译模型实例。

        Args: features, steps, estimator, input_defaults, entry_dtypes。
        """
        self._features = features
        self._steps = steps
        self._estimator = estimator
        self._input_defaults = dict(input_defaults or {})
        self._entry_dtypes = entry_dtypes

    @property
    def entry_dtypes(self) -> tuple[str, ...]:
        """返回入口列声明的类型序列。"""
        return self._entry_dtypes or ()

    @property
    def needs_estimator(self) -> bool:
        """指示链路是否依赖外部二进制模型本体。"""
        return any(
            registry.get(step.operator).SERVING_CHANNEL == CHANNEL_BINARY
            for step in self._steps
        )

    @property
    def requires_timestamp(self) -> bool:
        """指示推理输入是否必须携带行时间戳。"""
        return any(
            registry.get(step.operator).SERVING_NEEDS_INDEX
            for step in self._steps
        )

    @property
    def should_batch(self) -> bool:
        """指示当前模型是否适合走批量推理路径。"""
        return self.needs_estimator

    def predict_many(self, rows: Sequence[PredictionRow]) -> list[float | None]:
        """按输入顺序批量执行预测并保留缺省行为。Args: rows。"""
        answers: list[float | None] = [None] * len(rows)
        resolved = [(self._arguments(args, at), at) for args, at in rows]
        live = [
            (index, args, at)
            for index, (args, at) in enumerate(resolved)
            if args is not None
        ]
        if not live:
            return answers
        frame = _rows(
            self._features,
            [args for _index, args, _at in live],
            index=tuple(_epoch_ms(at) for _index, _args, at in live),
            dtypes=self._entry_dtypes,
        )
        facts = self._compliance_facts(
            [rows[index][0] for index, _, _at in live]
        )
        for step in self._steps:
            frame = _apply(step, frame, self._estimator, facts)
        for slot, (index, _args, _at) in enumerate(live):
            answers[index] = _value_at(frame, slot)
        return answers

    def calculate_many(
        self, rows: list[tuple[list[float | str], datetime | None]]
    ) -> list[dict[str, object]]:
        """按契约批量执行结构化规则计算。Args: rows。"""
        if len(self._steps) != 1:
            raise OperatorError("规则计算不允许会改变计量值的前置推理步骤")
        for args, at in rows:
            if len(args) != len(self._features):
                raise OperatorError("规则输入列数与发布契约不一致")
            if self.requires_timestamp and at is None:
                raise OperatorError("规则计算缺少时刻")
        frame = Frame(
            columns=tuple(
                FrameColumn(key=key, name=key, dtype="number")
                for key in self._features
            ),
            rows=tuple(tuple(args) for args, _at in rows),
            index=tuple(_epoch_ms(at) for _args, at in rows),
        )
        return _calculate(self._steps[0], frame)

    def _arguments(
        self, args: Sequence[PredictionValue], at: datetime | None
    ) -> list[float | str | bool] | None:
        """按入口顺序补齐缺省值并规整实参类型。Args: args, at。"""
        self._refuse_bad_shape(args, at)
        values: list[float | str | bool] = []
        dtypes = self._entry_dtypes
        for seat, (key, value) in enumerate(
            zip(self._features, args, strict=True)
        ):
            resolved = self._input_defaults.get(key) if value is None else value
            if resolved is None:
                return None
            if dtypes is not None:
                values.append(_typed_argument(key, resolved, dtypes[seat]))
            else:
                values.append(
                    resolved if isinstance(resolved, str) else float(resolved)
                )
        return values

    def _refuse_bad_shape(
        self, args: Sequence[PredictionValue], at: datetime | None
    ) -> None:
        """校验实参数量与必备时间戳要求。Args: args, at。"""
        if len(args) != len(self._features):
            raise OperatorError(
                f"这个模型要 {len(self._features)} 个实参，"
                f"这里给了 {len(args)} 个"
            )
        if self.requires_timestamp and at is None:
            raise OperatorError(
                "这个模型带时间特征，预测时必须给出这一行的时刻"
            )

    def predict(
        self, args: Sequence[PredictionValue], at: datetime | None = None
    ) -> float | None:
        """按位置实参执行单行预测，无法计算时返回空。Args: args, at。"""
        values = self._arguments(args, at)
        if values is None:
            return None
        frame = _one_row(
            self._features,
            values,
            at=at,
            dtypes=self._entry_dtypes,
        )
        facts = self._compliance_facts([args])
        for step in self._steps:
            frame = _apply(step, frame, self._estimator, facts)
        return _single_value(frame)

    def _compliance_facts(
        self, rows: Sequence[Sequence[PredictionValue]]
    ) -> list[PredictionValue]:
        """从入口行中提取后处理所需的原始达标状态。Args: rows。"""
        if not any(
            step.operator == HvacComplianceZero.CODE for step in self._steps
        ):
            return []
        if COMPLIANCE_FACT not in self._features:
            raise OperatorError("达标归零需要在推理入口保留原始达标状态")
        position = self._features.index(COMPLIANCE_FACT)
        return [row[position] for row in rows]


def validate_serving_shape(serving: dict[str, Any]) -> tuple[str, ...]:
    """校验可服务表示结构并返回入口列类型。Args: serving。"""
    features = entry_keys_of(serving)
    if not features:
        raise OperatorError("这个模型版本没有输入契约")
    steps = tuple(_step_of(item) for item in as_list(serving.get(_FIELD_STEPS)))
    version = as_text(serving.get(_FIELD_VERSION))
    if version == SERVING_NAMED_TIMEZONE_VERSION:
        _require_frozen_timezone(steps)
    return (
        _entry_dtypes_of(serving)
        if version == SERVING_TYPED_ENTRY_VERSION
        else ()
    )


def compile_model(
    serving: dict[str, Any], *, estimator: object | None = None
) -> CompiledModel:
    """将可服务表示编译为可调用推理模型。Args: serving, estimator。"""
    features = entry_keys_of(serving)
    if not features:
        raise OperatorError("这个模型版本没有输入契约")
    steps = tuple(_step_of(item) for item in as_list(serving.get(_FIELD_STEPS)))
    version = as_text(serving.get(_FIELD_VERSION))
    if version == SERVING_NAMED_TIMEZONE_VERSION:
        _require_frozen_timezone(steps)
    entry_dtypes = (
        _entry_dtypes_of(serving)
        if version == SERVING_TYPED_ENTRY_VERSION
        else None
    )
    compiled = CompiledModel(
        features=features,
        steps=steps,
        estimator=estimator,
        input_defaults=(
            leading_input_defaults(
                [as_dict(item) for item in as_list(serving.get(_FIELD_STEPS))]
            )
            if (
                version in SERVING_FROZEN_DEFAULT_FORMATS
                and serving.get("task") != TASK_ANOMALY
            )
            else None
        ),
        entry_dtypes=entry_dtypes,
    )
    if compiled.needs_estimator and estimator is None:
        raise OperatorError("这个模型的本体存在二进制产物里，还没有加载进来")
    return compiled


def serving_format_for_steps(
    steps: list[dict[str, Any]], *, entry: Sequence[object] = ()
) -> str:
    """按入口类型与命名时区选择可服务格式版本。Args: steps, entry。"""
    if any(
        getattr(item, "dtype", DTYPE_NUMBER) != DTYPE_NUMBER for item in entry
    ):
        return SERVING_TYPED_ENTRY_VERSION
    if any(
        step.get(_FIELD_OPERATOR) == TimeFeature.CODE
        and FITTED_TIMEZONE in as_dict(step.get(_FIELD_FITTED))
        for step in steps
    ):
        return SERVING_NAMED_TIMEZONE_VERSION
    return SERVING_FORMAT_VERSION


def _entry_dtypes_of(serving: dict[str, Any]) -> tuple[str, ...]:
    """读取可服务表示声明的入口列类型序列。Args: serving。"""
    return tuple(
        as_text(as_dict(item).get("dtype")) or DTYPE_NUMBER
        for item in as_list(serving.get(_FIELD_ENTRY))
    )


def _typed_argument(
    key: str, value: float | str | bool, dtype: str
) -> float | str | bool:
    """按声明的入口类型校验并规整单个实参值。Args: key, value, dtype。"""
    if dtype == DTYPE_STRING:
        if isinstance(value, str):
            return value
        if isinstance(value, bool):
            raise OperatorError(f"列「{key}」需要文本输入")
        return float(value)
    if dtype == DTYPE_BOOLEAN:
        if isinstance(value, bool):
            return value
        raise OperatorError(f"列「{key}」需要布尔输入")
    if isinstance(value, (bool, str)):
        raise OperatorError(f"列「{key}」需要数值输入")
    return float(value)


def _require_frozen_timezone(steps: tuple[_Step, ...]) -> None:
    """校验时间特征步骤是否包含明确冻结的业务时区。Args: steps。"""
    time_steps = [step for step in steps if step.operator == TimeFeature.CODE]
    if not time_steps or any(
        FITTED_TIMEZONE not in step.fitted for step in time_steps
    ):
        raise OperatorError("模型版本没有冻结时间特征的业务时区")


def entry_keys_of(serving: dict[str, Any]) -> tuple[str, ...]:
    """返回可服务表示要求的有序入口列键。Args: serving。"""
    version = as_text(serving.get(_FIELD_VERSION))
    if version == SERVING_FORMAT_V1:
        return tuple(as_texts(serving.get(_FIELD_INPUTS)))
    if version in (SERVING_FORMAT_V2, *SERVING_FROZEN_DEFAULT_FORMATS):
        return tuple(
            as_text(as_dict(item).get(_FIELD_KEY))
            for item in as_list(serving.get(_FIELD_ENTRY))
        )
    raise OperatorError("这个模型版本的可服务表示读不懂")


def has_legacy_utc_time_features(serving: dict[str, object]) -> bool:
    """判断可服务表示是否包含缺失业务时区的时间特征步骤。Args: serving。"""
    steps = (as_dict(raw) for raw in as_list(serving.get(_FIELD_STEPS)))
    return any(
        has_legacy_utc_offset(as_dict(step.get(_FIELD_FITTED)))
        for step in steps
        if step.get(_FIELD_OPERATOR) == TimeFeature.CODE
    )


def _step_of(raw: Any) -> _Step:
    """将步骤定义映射解析为内部步骤对象。Args: raw。"""
    step = as_dict(raw)
    if not step:
        raise OperatorError("模型版本里有一步的形状不对")
    return _Step(
        operator=as_text(step.get(_FIELD_OPERATOR)),
        config=as_dict(step.get(_FIELD_CONFIG)),
        fitted=as_dict(step.get(_FIELD_FITTED)),
        expected=tuple(as_texts(step.get(_FIELD_EXPECTED))),
    )


def _apply(
    step: _Step,
    frame: Frame,
    estimator: object | None,
    facts: Sequence[PredictionValue],
) -> Frame:
    """校验输入列契约并执行单个推理步骤。

    Args: step, frame, estimator, facts。
    """
    if step.expected and frame.keys != step.expected:
        raise OperatorError(
            "推理时的列与训练时不一致，拒绝继续——"
            f"训练时是 {list(step.expected)}，这次是 {list(frame.keys)}"
        )
    operator, _ = registry.build(step.operator, step.config)
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    if step.fitted or operator.accepts_empty_fit(operator.config):
        operator.load_fitted(step.fitted)
    if isinstance(operator, PredictionPostprocess):
        values = numbers_of(frame, PREDICTION_KEY)
        adjusted = (
            apply_compliance(values, facts)
            if operator.CODE == HvacComplianceZero.CODE
            else operator.adjust_rows(values)
        )
        return _rows((PREDICTION_KEY,), [[value] for value in adjusted])
    channel = registry.get(step.operator).SERVING_CHANNEL
    if channel == CHANNEL_BINARY and estimator is not None:
        operator.attach_estimator(estimator)
    if channel:
        return _rows(
            (PREDICTION_KEY,),
            [[value] for value in operator.predict_rows(frame)],
        )
    produced = operator.run({"frame": frame}).get("frame")
    if not isinstance(produced, Frame):
        raise OperatorError(f"步骤「{step.operator}」在推理时没有产出数据")
    return produced


def _calculate(step: _Step, frame: Frame) -> list[dict[str, object]]:
    """恢复规则定义并按列契约执行计算。Args: step, frame。"""
    if step.expected and frame.keys != step.expected:
        raise OperatorError("规则计算的列与发布时不一致")
    operator, _ = registry.build(step.operator, step.config)
    if step.fitted:
        operator.load_fitted(step.fitted)
    if step.operator != "energy_rules" or not isinstance(
        operator, _StructuredRule
    ):
        raise OperatorError("这个模型不是结构化规则模型")
    return operator.calculate_rows(frame)


def _one_row(
    keys: tuple[str, ...],
    values: list[float | str | bool],
    at: datetime | None = None,
    dtypes: tuple[str, ...] | None = None,
) -> Frame:
    """构造单行推理输入数据帧。Args: keys, values, at, dtypes。"""
    return _rows(
        keys,
        [values],
        index=None if at is None else (_epoch_ms(at),),
        dtypes=dtypes,
    )


def _rows(
    keys: tuple[str, ...],
    values: Sequence[Sequence[PredictionValue]],
    index: tuple[int, ...] | None = None,
    dtypes: tuple[str, ...] | None = None,
) -> Frame:
    """构造多行推理输入数据帧。Args: keys, values, index, dtypes。"""
    if dtypes is not None and len(dtypes) == len(keys):
        return Frame(
            columns=tuple(
                FrameColumn(key=key, name=key, dtype=dtype)
                for key, dtype in zip(keys, dtypes, strict=True)
            ),
            rows=tuple(tuple(row) for row in values),
            index=index,
        )
    text_positions = {
        index
        for row in values
        for index, value in enumerate(row)
        if isinstance(value, str)
    }
    return Frame(
        columns=tuple(
            FrameColumn(
                key=key,
                name=key,
                dtype=DTYPE_STRING if index in text_positions else DTYPE_NUMBER,
            )
            for index, key in enumerate(keys)
        ),
        rows=tuple(tuple(row) for row in values),
        index=index,
    )


def _epoch_ms(at: datetime | None) -> int:
    """将时刻转换为毫秒时间戳，空时刻返回零值。Args: at。"""
    return 0 if at is None else int(at.timestamp() * 1000)


def _value_at(frame: Frame, position: int) -> float | None:
    """读取数据帧指定行的末列数值结果。Args: frame, position。"""
    if position >= frame.row_count or not frame.columns:
        raise OperatorError("模型没有算出这一行的数")
    value = frame.rows[position][-1]
    if value is None:
        return None
    if isinstance(value, str):
        raise OperatorError("模型算出来的不是一个数")
    return float(value)


def _single_value(frame: Frame) -> float | None:
    """读取单行数据帧的末列数值结果。Args: frame。"""
    if frame.row_count != 1 or not frame.columns:
        raise OperatorError("模型没有算出一个数")
    value = frame.rows[0][-1]
    if value is None:
        return None
    if isinstance(value, str):
        raise OperatorError("模型算出来的不是一个数")
    return float(value)
