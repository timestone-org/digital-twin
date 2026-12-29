"""验证第二批泛型特化算子的强类型配置、契约边界与无冗余守卫回归。"""

import re
from pathlib import Path
from typing import Any, cast

import pytest
from pydantic import ValidationError

from platform_server.apps.modeling.operators import (
    PREFETCHED_KEY,
    ROLE_FEATURE,
    ROLE_TARGET,
    BdmSource,
    ClipOutlier,
    FillMissing,
    Frame,
    FrameColumn,
    LagFeature,
    LedgerSource,
    LinearRegressionOperator,
    LogisticRegressionOperator,
    ModelPayload,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    Pca,
    Resample,
    RollingFeature,
    SelectFeature,
    TimeFeature,
    TreeRegressor,
    registry,
)
from platform_server.apps.modeling.operators.bdm import BdmSourceConfig
from platform_server.apps.modeling.operators.model_restore import restore_model
from platform_server.apps.modeling.operators.preprocess import (
    ClipOutlierConfig,
    FillMissingConfig,
)
from platform_server.apps.modeling.operators.reduction import (
    PcaConfig,
    SelectFeatureConfig,
)
from platform_server.apps.modeling.operators.regression import (
    LinearRegressionConfig,
    LogisticRegressionConfig,
)
from platform_server.apps.modeling.operators.resample import ResampleConfig
from platform_server.apps.modeling.operators.source import LedgerSourceConfig
from platform_server.apps.modeling.operators.timefeature import (
    TimeFeatureConfig,
)
from platform_server.apps.modeling.operators.trees import TreeRegressorConfig
from platform_server.apps.modeling.operators.window import (
    LagFeatureConfig,
    RollingFeatureConfig,
)
from unit.supervised_fakes import samples

OPERATORS_DIR = (  # 算子源码所在目录
    Path(__file__).resolve().parents[2]
    / "src"
    / "platform_server"
    / "apps"
    / "modeling"
    / "operators"
)
BATCH_TWO_MODULES = (  # 第二批泛型特化算子模块清单
    "bdm.py",
    "preprocess.py",
    "reduction.py",
    "regression.py",
    "resample.py",
    "source.py",
    "timefeature.py",
    "trees.py",
    "window.py",
)
# 第二批中不应包含任何覆盖率豁免指令的模块
BATCH_TWO_ZERO_PRAGMA_MODULES = tuple(
    name for name in BATCH_TWO_MODULES if name != "trees.py"
)
# 允许保留非配置运行期豁免守卫的算子模块集合
ALLOWED_NON_CONFIG_PRAGMA_FILES = frozenset({"frame.py", "trees.py"})
# 禁止出现在第二批算子中的配置收窄守卫模式
FORBIDDEN_CONFIG_GUARD_PATTERN = re.compile(
    r"def _config\(|isinstance\((?:self\.)?config,"
    r"|def _(?:linear|logit)_config\("
)
# 第二批迁移至泛型基类的全部算子类
BATCH_TWO_OPERATOR_CLASSES: tuple[type[OperatorBase[Any]], ...] = (
    BdmSource,
    FillMissing,
    ClipOutlier,
    SelectFeature,
    Pca,
    LinearRegressionOperator,
    LogisticRegressionOperator,
    Resample,
    LedgerSource,
    TimeFeature,
    TreeRegressor,
    LagFeature,
    RollingFeature,
)


def _timed_frame() -> Frame:
    """构造带递增毫秒时间索引的多列数值样本帧。"""
    base_ms = 1_700_000_000_000
    return Frame(
        columns=(
            FrameColumn(
                key="temp", name="温度", dtype="number", role=ROLE_FEATURE
            ),
            FrameColumn(
                key="load", name="负荷", dtype="number", role=ROLE_FEATURE
            ),
            FrameColumn(
                key="power", name="能耗", dtype="number", role=ROLE_TARGET
            ),
        ),
        rows=(
            (20.0, 1.0, 10.0),
            (22.0, 5.0, 14.0),
            (24.0, 2.0, 18.0),
            (26.0, 6.0, 22.0),
            (28.0, 3.0, 26.0),
            (30.0, 1.0, 30.0),
        ),
        index=tuple(base_ms + step * 1_800_000 for step in range(6)),
    )


def test_batch_two_modules_drop_config_guards_and_keep_runtime_guards() -> None:
    """验证第二批模块清空配置收窄守卫，并保留非配置运行期守卫。"""
    offending_pragmas = [
        name
        for name in BATCH_TWO_ZERO_PRAGMA_MODULES
        if "pragma: no cover" in (OPERATORS_DIR / name).read_text("utf-8")
    ]
    assert offending_pragmas == []

    offending_guards = [
        name
        for name in BATCH_TWO_MODULES
        if FORBIDDEN_CONFIG_GUARD_PATTERN.search(
            (OPERATORS_DIR / name).read_text("utf-8")
        )
    ]
    assert offending_guards == []

    all_pragma_files = {
        path.name
        for path in OPERATORS_DIR.glob("*.py")
        if "pragma: no cover" in path.read_text("utf-8")
    }
    assert all_pragma_files == ALLOWED_NON_CONFIG_PRAGMA_FILES
    trees_source = (OPERATORS_DIR / "trees.py").read_text("utf-8")
    assert trees_source.count("pragma: no cover") == 1
    assert "if trees is None:" in trees_source

    for operator_cls in BATCH_TWO_OPERATOR_CLASSES:
        assert not hasattr(operator_cls, "_config")


@pytest.mark.parametrize(
    "operator_cls",
    BATCH_TWO_OPERATOR_CLASSES,
    ids=[cls.CODE for cls in BATCH_TWO_OPERATOR_CLASSES],
)
def test_operator_base_rejects_mismatched_config_for_batch_two(
    operator_cls: type[OperatorBase[Any]],
) -> None:
    """验证算子基类构造阶段拒绝全部第二批算子的错配配置对象。

    Args: operator_cls。
    """
    wrong = cast(Any, OperatorConfig())
    with pytest.raises(OperatorError, match=operator_cls.NAME):
        operator_cls(wrong)


@pytest.mark.parametrize(
    ("code", "bad_config"),
    [
        ("bdm_source", {"identifiers": []}),
        ("fill_missing", {"strategy": "mode"}),
        ("clip_outlier", {"threshold": 0.0}),
        ("select_feature", {"top_k": 0}),
        ("pca", {"n_components": 0}),
        ("linear_regression", {"ridge_alpha": -1.0}),
        ("logistic_regression", {"positive_threshold": 2.0}),
        ("resample", {"bucket": "7m"}),
        ("ledger_source", {"table_code": ""}),
        ("time_feature", {"parts": []}),
        ("tree_regressor", {"n_estimators": 0}),
        ("lag_feature", {"lags": [0]}),
        ("rolling_feature", {"window": 1}),
    ],
)
def test_registry_build_rejects_malformed_configs_for_batch_two(
    code: str, bad_config: dict[str, object]
) -> None:
    """验证注册表对第二批算子的非法配置字典抛出参数校验错误。

    Args: code, bad_config。
    """
    with pytest.raises(ValidationError):
        registry.build(code, bad_config)


def test_source_and_bdm_operators_typed_configs_and_describe_columns() -> None:
    """验证台账取数与能管取数算子的强类型配置、列声明与报告行为。"""
    bdm_config = BdmSourceConfig(identifiers=["p1", "p2"])
    assert BdmSource.describe_columns(bdm_config, {}) == {"frame": ("p1", "p2")}
    bdm = BdmSource(bdm_config)
    assert bdm.config.identifiers == ["p1", "p2"]
    prefetched = _timed_frame()
    assert bdm.run({PREFETCHED_KEY: prefetched})["frame"] is prefetched
    assert bdm.report()

    ledger_selected = LedgerSourceConfig(
        table_code="energy_h", columns=["temp", "load"]
    )
    assert LedgerSource.describe_columns(ledger_selected, {}) == {
        "frame": ("temp", "load")
    }
    ledger_all = LedgerSourceConfig(
        table_code="energy_h", should_drop_empty_columns=True
    )
    assert LedgerSource.describe_columns(ledger_all, {}) == {"frame": None}

    with_empty = Frame(
        columns=(
            FrameColumn(key="temp", name="温度", dtype="number"),
            FrameColumn(key="blank", name="全空", dtype="number"),
        ),
        rows=((21.0, None), (23.0, None)),
        index=(1_700_000_000_000, 1_700_003_600_000),
    )
    keep_source = LedgerSource(ledger_selected)
    assert keep_source.config.should_drop_empty_columns is False
    kept = keep_source.run({PREFETCHED_KEY: with_empty})["frame"]
    assert isinstance(kept, Frame)
    assert kept.keys == ("temp", "blank")
    assert keep_source.report()

    drop_source = LedgerSource(ledger_all)
    dropped = drop_source.run({PREFETCHED_KEY: with_empty})["frame"]
    assert isinstance(dropped, Frame)
    assert dropped.keys == ("temp",)
    assert drop_source.report()


def test_preprocess_operators_typed_configs_empty_fit_and_reload() -> None:
    """验证缺失值填充与离群裁剪的强类型配置、空拟合判断及参数复原。"""
    assert FillMissing.accepts_empty_fit(FillMissingConfig()) is False
    assert (
        FillMissing.accepts_empty_fit(FillMissingConfig(on_all_null="skip"))
        is True
    )
    assert ClipOutlier.accepts_empty_fit(ClipOutlierConfig()) is False
    assert (
        ClipOutlier.accepts_empty_fit(ClipOutlierConfig(on_no_bound="skip"))
        is True
    )

    with_holes = Frame(
        columns=(
            FrameColumn(key="x", name="特征", dtype="number"),
            FrameColumn(key="y", name="目标", dtype="number", role=ROLE_TARGET),
        ),
        rows=((1.0, 2.0), (None, 4.0), (3.0, 6.0), (100.0, 8.0)),
    )
    filler = FillMissing(FillMissingConfig(strategy="median", columns=["x"]))
    assert filler.config.strategy == "median"
    filled = filler.run({"frame": with_holes})["frame"]
    assert isinstance(filled, Frame)
    assert filled.values_of("x")[1] == 3.0
    assert filler.report()
    reloaded_filler = FillMissing(
        FillMissingConfig(strategy="median", columns=["x"])
    )
    reloaded_filler.load_fitted(filler.dump_fitted() or {})
    refilled = reloaded_filler.run({"frame": with_holes})["frame"]
    assert isinstance(refilled, Frame)
    assert refilled.values_of("x")[1] == 3.0

    clipper = ClipOutlier(
        ClipOutlierConfig(method="iqr", threshold=1.5, columns=["x"])
    )
    assert clipper.config.method == "iqr"
    clipped = clipper.run({"frame": filled})["frame"]
    assert isinstance(clipped, Frame)
    assert clipped.values_of("x")[3] is not None
    assert float(clipped.values_of("x")[3] or 0.0) < 100.0
    assert clipper.report()
    reloaded_clipper = ClipOutlier(
        ClipOutlierConfig(method="iqr", threshold=1.5, columns=["x"])
    )
    reloaded_clipper.load_fitted(clipper.dump_fitted() or {})
    reclipped = reloaded_clipper.run({"frame": filled})["frame"]
    assert isinstance(reclipped, Frame)
    assert reclipped.values_of("x") == clipped.values_of("x")


def test_reduction_operators_typed_configs_and_describe_columns() -> None:
    """验证特征筛选与主成分降维的强类型配置、列声明与报告输出。"""
    source = _timed_frame()
    corr_config = SelectFeatureConfig(method="correlation", top_k=1)
    assert SelectFeature.describe_columns(
        corr_config, {"frame": source.keys}
    ) == {"frame": None}
    selector = SelectFeature(corr_config)
    assert selector.config.top_k == 1
    selected = selector.run({"frame": source})["frame"]
    assert isinstance(selected, Frame)
    assert selected.keys == ("temp", "power")
    assert selector.report()

    no_target = Frame(
        columns=(
            FrameColumn(key="a", name="列A", dtype="number"),
            FrameColumn(key="b", name="列B", dtype="number"),
        ),
        rows=((1.0, 10.0), (1.0, 20.0), (1.0, 30.0)),
    )
    fallback_selector = SelectFeature(
        SelectFeatureConfig(method="correlation", top_k=1)
    )
    fallback_out = fallback_selector.run({"frame": no_target})["frame"]
    assert isinstance(fallback_out, Frame)
    assert fallback_out.keys == ("b",)
    assert fallback_selector.report()

    pca_config = PcaConfig(n_components=1, columns=["temp", "load"])
    assert Pca.describe_columns(pca_config, {"frame": source.keys}) == {
        "frame": None
    }
    pca = Pca(pca_config)
    assert pca.config.n_components == 1
    reduced = pca.run({"frame": source})["frame"]
    assert isinstance(reduced, Frame)
    assert reduced.keys == ("power", "pc1")
    assert pca.report()


def test_linear_logit_and_tree_operators_typed_configs_and_restore() -> None:
    """验证线性回归、逻辑回归与树回归的强类型配置、运行与产物恢复。"""
    train_reg, test_reg = samples(is_classification=False)
    lin_config = LinearRegressionConfig(
        regularization="ridge", ridge_alpha=0.5, use_intercept=True
    )
    assert LinearRegressionOperator.describe_columns(
        lin_config, {"train": train_reg.keys, "test": test_reg.keys}
    ) == {"scored": ("y_true", "y_pred")}
    linear = LinearRegressionOperator(lin_config)
    assert linear.config.ridge_alpha == 0.5
    lin_out = linear.run({"train": train_reg, "test": test_reg})
    lin_payload = lin_out["model"]
    assert isinstance(lin_payload, ModelPayload)
    assert linear.report()
    restored_linear = restore_model(lin_payload, None)
    assert restored_linear.predict_rows(test_reg) == pytest.approx(
        linear.predict_rows(test_reg)
    )

    train_cls, test_cls = samples(is_classification=True, classes=2)
    logit_config = LogisticRegressionConfig(
        regularization_strength=1.5, positive_threshold=0.55
    )
    assert LogisticRegressionOperator.describe_columns(
        logit_config, {"train": train_cls.keys, "test": test_cls.keys}
    ) == {"scored": ("y_true", "y_pred", "y_proba")}
    logit = LogisticRegressionOperator(logit_config)
    assert logit.config.positive_threshold == 0.55
    logit_out = logit.run({"train": train_cls, "test": test_cls})
    logit_payload = logit_out["model"]
    assert isinstance(logit_payload, ModelPayload)
    assert logit.report()
    restored_logit = restore_model(logit_payload, None)
    assert restored_logit.predict_rows(test_cls) == logit.predict_rows(test_cls)

    tree_config = TreeRegressorConfig(
        shape="forest", n_estimators=8, max_depth=3, random_state=7
    )
    assert TreeRegressor.describe_columns(
        tree_config, {"train": train_reg.keys, "test": test_reg.keys}
    ) == {"scored": ("y_true", "y_pred")}
    trees = TreeRegressor(tree_config)
    assert trees.config.n_estimators == 8
    tree_out = trees.run({"train": train_reg, "test": test_reg})
    tree_payload = tree_out["model"]
    assert isinstance(tree_payload, ModelPayload)
    assert trees.report()
    restored_trees = TreeRegressor(tree_config)
    restored_trees.load_fitted(trees.dump_fitted() or {})
    restored_trees.attach_estimator(trees.trained_estimator())
    assert restored_trees.predict_rows(test_reg) == pytest.approx(
        trees.predict_rows(test_reg)
    )


def test_resample_timefeature_and_window_operators_typed_contracts() -> None:
    """验证重采样、时间特征与窗口滞后/滚动算子的强类型配置与列声明。"""
    frame = _timed_frame()

    resampler = Resample(ResampleConfig(bucket="1h", agg="avg"))
    assert resampler.config.bucket == "1h"
    resampled = resampler.run({"frame": frame})["frame"]
    assert isinstance(resampled, Frame)
    assert resampled.row_count == 3
    assert resampler.report()

    tf_config = TimeFeatureConfig(parts=["hour", "dayofweek"])
    assert TimeFeature.describe_columns(tf_config, {"frame": None}) == {
        "frame": None
    }
    assert TimeFeature.describe_columns(tf_config, {"frame": frame.keys}) == {
        "frame": (*frame.keys, "ts_hour", "ts_dayofweek")
    }
    time_op = TimeFeature(tf_config)
    assert time_op.config.parts == ["hour", "dayofweek"]
    timed_out = time_op.run({"frame": frame})["frame"]
    assert isinstance(timed_out, Frame)
    assert "ts_hour" in timed_out.keys
    assert time_op.report()

    lag_config = LagFeatureConfig(columns=["temp"], lags=[1, 2])
    assert LagFeature.describe_columns(lag_config, {"frame": None}) == {
        "frame": None
    }
    assert LagFeature.describe_columns(lag_config, {"frame": frame.keys}) == {
        "frame": (*frame.keys, "temp@lag1", "temp@lag2")
    }
    lag_op = LagFeature(lag_config)
    assert lag_op.config.lags == [1, 2]
    lagged = lag_op.run({"frame": frame})["frame"]
    assert isinstance(lagged, Frame)
    assert lagged.values_of("temp@lag1")[:2] == [None, 20.0]
    assert lag_op.report()

    roll_config = RollingFeatureConfig(
        columns=["temp"], window=2, stats=["mean", "max"]
    )
    assert RollingFeature.describe_columns(roll_config, {"frame": None}) == {
        "frame": None
    }
    assert RollingFeature.describe_columns(
        roll_config, {"frame": frame.keys}
    ) == {"frame": (*frame.keys, "temp@mean2", "temp@max2")}
    roll_op = RollingFeature(roll_config)
    assert roll_op.config.window == 2
    rolled_timed = roll_op.run({"frame": frame})["frame"]
    assert isinstance(rolled_timed, Frame)
    assert rolled_timed.values_of("temp@mean2")[:2] == [None, 21.0]
    assert roll_op.report()
