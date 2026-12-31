"""验证全目录算子在最小输入下的报告块覆盖与预算契约。"""

from typing import Any

import pytest
from unit.anomaly_fakes import training_pair

from contract.modeling_report_families import family_cases
from contract.modeling_report_hvac import (
    ROOM_ID,
    full_events,
    hvac_frames,
)
from contract.modeling_report_postprocess import compliance_inputs
from contract.modeling_report_tabular import tabular_cases
from platform_server.apps.modeling.operators import (
    BLOCK_KINDS,
    ZONES,
    Frame,
    FrameColumn,
    OperatorBase,
    ReportBlock,
    registry,
)
from platform_server.apps.modeling.operators.base import PREFETCHED_KEY
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    DTYPE_STRING,
    ROLE_FEATURE,
    ROLE_TARGET,
    with_roles,
)
from platform_server.apps.modeling.operators.payloads import ModelPayload
from platform_server.apps.modeling.services import report_budget
from platform_server.apps.modeling.services.preview import REPORT_MAX_BYTES

HOUR_MS = 3_600_000  # 单小时毫秒数
ROWS = 48  # 最小测试帧行数
TARGET = "能耗"  # 目标列名称
WARM = "温度"  # 温度特征列名称
LOAD = "负荷"  # 负荷特征列名称
SHIFT = "班次"  # 文本特征列名称
SLOPE_WARM = 2.0  # 温度列线性系数
SLOPE_LOAD = 3.0  # 负荷列线性系数
INTERCEPT = 5.0  # 线性关系截距
HOT = 24.0  # 二分类温度阈值
UNREACHABLE: tuple[str, ...] = ()  # 无法构造最小输入的豁免名单

#: 一份最小可跑输入 = `(端口负载, 算子参数)`
type Case = tuple[dict[str, Any], dict[str, Any]]


def number(key: str, role: str = ROLE_FEATURE) -> FrameColumn:
    """创建数值型数据帧列定义。Args: key, role。"""
    return FrameColumn(key=key, name=key, dtype=DTYPE_NUMBER, role=role)


def frame() -> Frame:
    """构造含数值、文本、目标与时间戳的最小基础数据帧。"""
    return Frame(
        columns=(
            number(WARM),
            number(LOAD),
            FrameColumn(key=SHIFT, name=SHIFT, dtype=DTYPE_STRING),
            number(TARGET, ROLE_TARGET),
        ),
        rows=tuple(
            (
                20.0 + (seat % 13) * 0.7,
                400.0 + (seat % 7) * 15.0,
                "甲" if seat % 2 else "乙",
                SLOPE_WARM * (20.0 + (seat % 13) * 0.7)
                + SLOPE_LOAD * (400.0 + (seat % 7) * 15.0)
                + INTERCEPT,
            )
            for seat in range(ROWS)
        ),
        index=tuple(seat * HOUR_MS for seat in range(ROWS)),
    )


def labelled() -> Frame:
    """构造包含二分类目标列的最小数据帧。"""
    return Frame(
        columns=(number(WARM), number(LOAD), number("是否超标", ROLE_TARGET)),
        rows=tuple(
            (
                20.0 + (seat % 13) * 0.7,
                400.0 + (seat % 7) * 15.0,
                1.0 if 20.0 + (seat % 13) * 0.7 > HOT else 0.0,
            )
            for seat in range(ROWS)
        ),
        index=tuple(seat * HOUR_MS for seat in range(ROWS)),
    )


def scored(*, is_binary: bool = False) -> Frame:
    """构造评估用打分数据帧。Args: is_binary。"""
    rows = (
        tuple((float(seat % 2), float((seat // 3) % 2)) for seat in range(40))
        if is_binary
        else tuple((float(seat + 1), float(seat) + 0.5) for seat in range(40))
    )
    return Frame(
        columns=(
            FrameColumn(key="y_true", name="真实值", dtype=DTYPE_NUMBER),
            FrameColumn(key="y_pred", name="预测值", dtype=DTYPE_NUMBER),
        ),
        rows=rows,
        index=tuple(seat * HOUR_MS for seat in range(len(rows))),
    )


def model_of(trained: Frame) -> ModelPayload:
    """基于给定数据帧训练回归模型并返回模型负载。Args: trained。"""
    operator, _ = registry.build("linear_regression", {})
    operator.bind_runtime(tz_offset_minutes=0, split_plan=None)
    payload = operator.run({"train": trained, "test": trained})["model"]
    assert isinstance(payload, ModelPayload)
    return payload


def frame_cases(source: Frame) -> dict[str, Case]:
    """返回单帧输入算子的最小测试输入映射。Args: source。"""
    one: dict[str, Any] = {"frame": source}
    return {
        "cyclic_time": (one, {}),
        "time_shift": (one, {}),
        "split_samples": (one, {"min_test_rows": 5}),
        "cast_type": (one, {"columns": [SHIFT], "to": "number"}),
        "clip_outlier": (one, {}),
        "drop_missing": (one, {}),
        "fill_missing": (one, {}),
        "filter_rows": (one, {"column": WARM, "op": "gte", "value": 0.0}),
        "lag_feature": (one, {"columns": [WARM], "lags": [1]}),
        "one_hot": (one, {"columns": [SHIFT]}),
        "pca": (one, {"n_components": 2}),
        "resample": (one, {}),
        "select_columns": (one, {"columns": [WARM, TARGET]}),
        "rolling_feature": (one, {"columns": [WARM], "window": 3}),
        "select_feature": (
            {"frame": with_roles(source, target_key=TARGET)},
            {},
        ),
        "split_dataset": (one, {"target_column": TARGET}),
        "standardize": (one, {}),
        "time_feature": (one, {}),
    }


def other_cases(source: Frame) -> dict[str, Case]:
    """返回取数、对齐、建模与评估算子的最小测试输入映射。Args: source。"""
    roled = with_roles(source, target_key=TARGET)
    pair: dict[str, Any] = {"train": roled, "test": roled}
    trained = model_of(roled)
    binary: dict[str, Any] = {"train": labelled(), "test": labelled()}
    return {
        "anomaly_distance": (training_pair(), {}),
        "energy_rules": (
            {
                "frame": Frame(
                    columns=(number("温度"), number("湿度")),
                    rows=((24.0, 50.0),),
                )
            },
            {},
        ),
        "classification_metrics": ({"scored": scored(is_binary=True)}, {}),
        "cross_validate": ({"model": trained, "frame": roled}, {"folds": 4}),
        "feature_importance": ({"model": trained, "test": roled}, {}),
        "ledger_join": (
            {"left": source, "right": source},
            {"right_prefix": "右_"},
        ),
        "ledger_source": (
            {PREFETCHED_KEY: source},
            {"table_code": "energy_h"},
        ),
        "bdm_source": (
            {PREFETCHED_KEY: source},
            {"identifiers": list(source.keys)},
        ),
        "linear_regression": (pair, {}),
        "logistic_regression": (binary, {}),
        "clamp_prediction": ({"scored": scored()}, {"upper": 10.0}),
        "hvac_compliance_zero": (compliance_inputs(scored()), {}),
        "replace_prediction": ({"scored": scored()}, {"threshold": 5.0}),
        "round_prediction": ({"scored": scored()}, {}),
        "regression_metrics": ({"scored": scored()}, {}),
        "residual_analysis": ({"scored": scored()}, {}),
        "tree_regressor": (pair, {}),
    }


def cases() -> dict[str, Case]:
    """全部算子的最小输入表。"""
    source = frame()
    return {
        **{
            f"{kind}_source": ({PREFETCHED_KEY: found}, {"room_id": ROOM_ID})
            for kind, found in hvac_frames(source).items()
        },
        "hvac_startup_events": (
            {PREFETCHED_KEY: full_events(source)},
            {"room_id": ROOM_ID},
        ),
        "hvac_startup_filter": (
            {"frame": full_events(source)},
            {"max_minutes": 60},
        ),
        **frame_cases(source),
        **other_cases(source),
        **tabular_cases(source),
        **family_cases(source, labelled()),
    }


def ran(code: str) -> OperatorBase:
    """按最小输入执行指定算子并返回算子实例。Args: code。"""
    inputs, config = cases()[code]
    operator, _ = registry.build(code, config)
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    operator.run(dict(inputs))
    return operator


def blocks_of(code: str) -> tuple[ReportBlock, ...]:
    """获取指定算子在最小输入下产出的报告块。Args: code。"""
    return ran(code).report()


CODES = registry.codes()  # 已登记算子标识列表


def test_every_registered_operator_has_a_minimal_input_here() -> None:
    """验证每个已登记算子均已提供最小测试输入。"""
    assert set(cases()) == set(CODES) - set(UNREACHABLE)
    assert UNREACHABLE == ()
    assert len(CODES) == 59


@pytest.mark.parametrize("code", CODES)
def test_every_operator_says_something_about_the_step_it_just_ran(
    code: str,
) -> None:
    """验证每个算子执行后至少输出一个步骤说明报告块。Args: code。"""
    blocks = blocks_of(code)
    assert [block.title for block in blocks if block.zone == "step"] != []


@pytest.mark.parametrize("code", CODES)
def test_every_block_lands_in_a_kind_and_a_zone_the_front_end_knows(
    code: str,
) -> None:
    """验证报告块的类型与分区均在约定名单内。Args: code。"""
    for block in blocks_of(code):
        assert block.kind in BLOCK_KINDS
        assert block.zone in ZONES


@pytest.mark.parametrize("code", CODES)
def test_every_report_fits_the_single_node_budget_without_dropping_a_block(
    code: str,
) -> None:
    """验证最小输入报告无块丢弃且符合单节点字节上限。Args: code。"""
    report = report_budget.fit_report(blocks_of(code))
    assert report is not None
    assert report["dropped"] == []
    assert report_budget.size_of(report) < REPORT_MAX_BYTES


@pytest.mark.parametrize("code", CODES)
def test_every_chart_says_whether_it_is_the_main_picture(code: str) -> None:
    """验证每个图表报告块均显式声明主次标识。Args: code。"""
    for block in blocks_of(code):
        if block.zone != "charts":
            continue
        assert isinstance(block.payload.get("is_primary"), bool)


@pytest.mark.parametrize("code", CODES)
def test_a_step_that_never_ran_keeps_its_mouth_shut(code: str) -> None:
    """验证未执行的算子返回空报告块集合。Args: code。"""
    operator, _ = registry.build(code, cases()[code][1])
    assert operator.report() == ()
