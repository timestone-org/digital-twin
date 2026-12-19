"""把一个模型版本的 `serving_json` 编译成一个纯计算的可调用对象。

⚠ 推理路径**零 I/O**：编译发生在取数相位（允许查库），编译出来的东西在求值期
只做算术（docs/MODELING_DESIGN.md D20）。
⚠ 每一步先断言 `expected_input_columns` 再执行：训练期与推理期列序不同而不
断言的话，错位的变换照样施加，结果是**无异常、无告警的错误预测**（§5.2）。
"""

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

# `serving_json` 的线形版本。发布写的是它，加载期据此分派
SERVING_FORMAT_VERSION = "2.1"
SERVING_NAMED_TIMEZONE_VERSION = "2.2"
SERVING_TYPED_ENTRY_VERSION = "2.3"
SERVING_FROZEN_DEFAULT_FORMATS = (
    SERVING_FORMAT_VERSION,
    SERVING_NAMED_TIMEZONE_VERSION,
    SERVING_TYPED_ENTRY_VERSION,
)
SERVING_FORMAT_V2 = "2.0"
# 头一版：入口契约取 `input_columns`，且每一步的期望列都是同一份特征列。
# ⚠ 这条加载路径**一行都不许改**：模型版本不可变，历史版本必须按它当初的口径
# 继续算。改了不会报错，只是从某一天起某几列的历史值与新值口径不同
SERVING_FORMAT_V1 = "1.0"

_FIELD_VERSION = "format_version"
_FIELD_INPUTS = "input_columns"
_FIELD_ENTRY = "entry_columns"
_FIELD_KEY = "key"
_FIELD_STEPS = "steps"
_FIELD_OPERATOR = "operator"
_FIELD_CONFIG = "config"
_FIELD_FITTED = "fitted"
_FIELD_EXPECTED = "expected_input_columns"
# 建模那一步产出的那一列的名字，只在编译出来的链路内部用
PREDICTION_KEY = "__prediction__"

type PredictionValue = float | str | bool | None
type PredictionRow = tuple[Sequence[PredictionValue], datetime | None]


@runtime_checkable
class _StructuredRule(Protocol):
    def calculate_rows(self, frame: Frame) -> list[dict[str, object]]: ...


@dataclass(frozen=True)
class _Step:
    """可服务表示里的一步。"""

    operator: str
    config: dict[str, Any]
    fitted: dict[str, Any]
    expected: tuple[str, ...]


class CompiledModel:
    """一个编译好的模型：按位置吃实参，算一个数。

    ⚠ 实参按**绑定记下的顺序**落到特征列上，不按名字：调用点写的是台账列名、
    形参名是公式条目上的标签、特征名是训练时的列 key，三者可以完全不同，
    位置是唯一在三者之间稳定的东西（§7.4）。
    """

    def __init__(
        self,
        *,
        features: tuple[str, ...],
        steps: tuple[_Step, ...],
        estimator: object | None = None,
        input_defaults: dict[str, float] | None = None,
        entry_dtypes: tuple[str, ...] | None = None,
    ) -> None:
        self._features = features
        self._steps = steps
        self._estimator = estimator
        self._input_defaults = dict(input_defaults or {})
        self._entry_dtypes = entry_dtypes

    @property
    def entry_dtypes(self) -> tuple[str, ...]:
        """2.3 版本冻结的入口列类型序列；历史格式返回空元组。"""
        return self._entry_dtypes or ()

    @property
    def needs_estimator(self) -> bool:
        """这条链上有没有哪一步的模型本体在二进制产物里（通道 B）。"""
        return any(
            registry.get(step.operator).SERVING_CHANNEL == CHANNEL_BINARY
            for step in self._steps
        )

    @property
    def requires_timestamp(self) -> bool:
        """这条链上有没有哪一步要这一行的时刻。"""
        return any(
            registry.get(step.operator).SERVING_NEEDS_INDEX
            for step in self._steps
        )

    @property
    def should_batch(self) -> bool:
        """整批算划不划算。通道 B 划算：逐行调等于逐行付一次到 C 的往返。

        ⚠ 通道 A 那些一行就是几个乘加，整批算省不出什么，反倒多跑一趟收集
        相位——所以这里要如实说「不划算」。
        """
        return self.needs_estimator

    def predict_many(self, rows: Sequence[PredictionRow]) -> list[float | None]:
        """整批按冻结缺省规则计算，保留输入顺序；Args: rows。"""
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
        """保持十进制输入并返回结构化结果。Args: rows。"""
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
        """按入口顺序应用冻结缺省值，未覆盖缺值不计算；Args: args, at。"""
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
        """实参个数与时刻这两条硬要求。

        Args: args, at。
        """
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
        """按实参算一个数；实参个数对不上或算不出来时给 None。

        ⚠ `at` 是**这一行的时刻**，只有链上带时间特征时才用得上。要而没给时
        当场说清楚——拿「现在」顶替会让同一行在不同时候算出不同的数（D19）。
        Args: args, at。
        """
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
        if not any(
            step.operator == HvacComplianceZero.CODE for step in self._steps
        ):
            return []
        if COMPLIANCE_FACT not in self._features:
            raise OperatorError("达标归零需要在推理入口保留原始达标状态")
        position = self._features.index(COMPLIANCE_FACT)
        return [row[position] for row in rows]


def validate_serving_shape(serving: dict[str, Any]) -> tuple[str, ...]:
    """校验可服务表示结构并返回入口列类型（不加载模型本体）。Args: serving。"""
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
    """把 `serving_json` 编译成可调用对象。形状不对即抛。

    ⚠ 按 `format_version` 分派而不是嗅探键：两版的入口契约含义不同——1.0 那份
    是**特征工程之后**的列，2.0 那份是之前的（docs/MODELING_PLATFORM_DESIGN.md
    D4）。嗅探键会让一份缺字段的 2.0 悄悄走 1.0 的路。
    ⚠ `estimator` 是通道 B 的模型本体，由**取数相位**从对象存储加载好了再交
    进来：编译本身不许有 I/O，它跑在求值路径上（D20）。
    Args: serving, estimator。
    """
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
    return tuple(
        as_text(as_dict(item).get("dtype")) or DTYPE_NUMBER
        for item in as_list(serving.get(_FIELD_ENTRY))
    )


def _typed_argument(
    key: str, value: float | str | bool, dtype: str
) -> float | str | bool:
    """2.3 版本按声明的入口类型校验与保持原始值；Args: key, value, dtype。"""
    if dtype == DTYPE_STRING:
        if isinstance(value, str):
            return value
        if isinstance(value, bool):
            raise OperatorError(f"列「{key}」需要文本输入")
        # ⚠ 沿用开放接口口径：文本列数值透传（one_hot 按未见类处理，
        # text_transform 在算子内拒收非文本）
        return float(value)
    if dtype == DTYPE_BOOLEAN:
        if isinstance(value, bool):
            return value
        raise OperatorError(f"列「{key}」需要布尔输入")
    if isinstance(value, (bool, str)):
        raise OperatorError(f"列「{key}」需要数值输入")
    return float(value)


def _require_frozen_timezone(steps: tuple[_Step, ...]) -> None:
    """2.2 的时间特征必须采用明确冻结的业务时区。Args: steps。"""
    time_steps = [step for step in steps if step.operator == TimeFeature.CODE]
    if not time_steps or any(
        FITTED_TIMEZONE not in step.fitted for step in time_steps
    ):
        raise OperatorError("模型版本没有冻结时间特征的业务时区")


def entry_keys_of(serving: dict[str, Any]) -> tuple[str, ...]:
    """调用方要提供的那几列，按序。

    Args: serving。
    """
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
    """识别运行时会采用 UTC 缺省值的时间特征步骤。Args: serving。"""
    steps = (as_dict(raw) for raw in as_list(serving.get(_FIELD_STEPS)))
    return any(
        has_legacy_utc_offset(as_dict(step.get(_FIELD_FITTED)))
        for step in steps
        if step.get(_FIELD_OPERATOR) == TimeFeature.CODE
    )


def _step_of(raw: Any) -> _Step:
    """把落库的一步还原成结构。

    Args: raw。
    """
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
    """跑一步。列集与训练时对不上就**显式失败**，不硬算。

    ⚠ 产模型的那一步走 `predict_rows` 而不是 `run`：`run` 是训练路径，它会拿
    这一行重新拟合一次，算出来的东西与线上模型毫无关系——而且不会报任何错。
    ⚠ 后处理那一步吃的是模型算出的单列，走 `adjust_rows` 而不是 `run`：`run`
    要的是带 `y_true` 的打分帧，推理时没有真实值。
    ⚠ 通道 B 那一步的拟合结果**不在** `fitted` 里：`fitted` 只有一份列序，
    模型本体要靠 `attach_estimator` 装上。漏装的表现不是报错，是那一步说自己
    「还没有拟合结果」——所以编译期就先拦一道。
    Args: step, frame, estimator。
    """
    if step.expected and frame.keys != step.expected:
        raise OperatorError(
            "推理时的列与训练时不一致，拒绝继续——"
            f"训练时是 {list(step.expected)}，这次是 {list(frame.keys)}"
        )
    operator, _ = registry.build(step.operator, step.config)
    # ⚠ 先注入再回灌：反过来的话，冻进步骤里的业务时区会被这里的 0 盖掉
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
    """恢复发布时规则并按列契约计算。Args: step, frame。"""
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
    """推理时的那一行。带上时刻，时间特征才造得出列。

    Args: keys, values, at, dtypes。
    """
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
    """推理时的那几行。

    ⚠ 整批与单行走**同一个**构造：两份构造分开写之后，谁改了列的 dtype 谁就
    只改了一半，而两条路算出来的数会从某一天起对不上。
    Args: keys, values, index, dtypes。
    """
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
    """这一行的时刻，毫秒。没有时刻的那些行用 0 占位。

    ⚠ 占位只对**不带时间特征**的链成立：带时间特征而没有时刻的行早在
    `_refuse_bad_shape` 就被拒了，走不到这里。
    Args: at。
    """
    return 0 if at is None else int(at.timestamp() * 1000)


def _value_at(frame: Frame, position: int) -> float | None:
    """整批结果里的第 n 个数。

    Args: frame, position。
    """
    if position >= frame.row_count or not frame.columns:
        raise OperatorError("模型没有算出这一行的数")
    value = frame.rows[position][-1]
    if value is None:
        return None
    if isinstance(value, str):
        raise OperatorError("模型算出来的不是一个数")
    return float(value)


def _single_value(frame: Frame) -> float | None:
    """整条链路的最后一格。

    Args: frame。
    """
    if frame.row_count != 1 or not frame.columns:
        raise OperatorError("模型没有算出一个数")
    value = frame.rows[0][-1]
    if value is None:
        return None
    if isinstance(value, str):
        raise OperatorError("模型算出来的不是一个数")
    return float(value)
