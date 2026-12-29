"""验证泛型化算子基类、首批特化算子契约与多态注册边界行为。"""

from pathlib import Path
from typing import Any, cast

import pytest
from pydantic import ValidationError

from platform_server.apps.modeling.operators import (
    CONTRACT_FRAME,
    CastType,
    ClampPrediction,
    ClassificationMetrics,
    CrossValidate,
    DropMissing,
    EnergyRules,
    FeatureImportance,
    FilterRows,
    Frame,
    FrameColumn,
    LedgerJoin,
    ModelPayload,
    OneHot,
    OperatorBase,
    OperatorConfig,
    OperatorError,
    OperatorRegistry,
    PortSpec,
    PredictionPostprocess,
    RegressionMetrics,
    ReplacePrediction,
    ResidualAnalysis,
    RoundPrediction,
    SplitDataset,
    Standardize,
    registry,
)
from platform_server.apps.modeling.operators.cleaning import (
    CastTypeConfig,
    DropMissingConfig,
    FilterRowsConfig,
)
from platform_server.apps.modeling.operators.diagnostics import (
    CrossValidateConfig,
    FeatureImportanceConfig,
    ResidualAnalysisConfig,
)
from platform_server.apps.modeling.operators.energy_rules import (
    EnergyRulesConfig,
)
from platform_server.apps.modeling.operators.evaluate import (
    ClassificationMetricsConfig,
    RegressionMetricsConfig,
)
from platform_server.apps.modeling.operators.feature import (
    OneHotConfig,
    StandardizeConfig,
)
from platform_server.apps.modeling.operators.join import LedgerJoinConfig
from platform_server.apps.modeling.operators.model import SplitDatasetConfig
from platform_server.apps.modeling.operators.model_restore import restore_model
from platform_server.apps.modeling.operators.postprocess import (
    ClampPredictionConfig,
    HvacComplianceZero,
    ReplacePredictionConfig,
    RoundPredictionConfig,
)
from platform_server.apps.modeling.operators.supervised import (
    ClassificationModel,
    RegressionModel,
    SupervisedModel,
)
from platform_server.apps.modeling.operators.supervised_config import (
    ClassificationModelConfig,
    RegressionModelConfig,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services.graph_check import check_graph
from platform_server.apps.modeling.services.graph_walk import column_flow
from unit.modeling_fakes import edge, linear_frame, node
from unit.supervised_fakes import samples

OPERATORS_DIR = (  # 算子源码所在目录
    Path(__file__).resolve().parents[2]
    / "src"
    / "platform_server"
    / "apps"
    / "modeling"
    / "operators"
)
BATCH_ONE_MODULES = (  # 首批泛型特化算子模块清单
    "base.py",
    "postprocess.py",
    "supervised.py",
    "cleaning.py",
    "diagnostics.py",
    "energy_rules.py",
    "evaluate.py",
    "feature.py",
    "join.py",
    "model.py",
)


def _scored_frame(
    truth: tuple[float, ...], predicted: tuple[float, ...]
) -> Frame:
    """构造带时间索引的打分帧。Args: truth, predicted。"""
    return Frame(
        columns=(
            FrameColumn(key="y_true", name="真实值", dtype="number"),
            FrameColumn(key="y_pred", name="预测值", dtype="number"),
        ),
        rows=tuple(zip(truth, predicted, strict=True)),
        index=tuple(range(100, 100 + len(truth))),
    )


def test_batch_one_operator_modules_have_no_pragma_no_cover() -> None:
    """验证首批特化算子模块与基类不含覆盖率豁免指令。"""
    offending = [
        name
        for name in BATCH_ONE_MODULES
        if "pragma: no cover" in (OPERATORS_DIR / name).read_text("utf-8")
    ]
    assert offending == []


def test_operator_base_rejects_mismatched_config_at_construction() -> None:
    """验证算子基类在构造阶段拒绝与声明模型不匹配的配置对象。"""
    wrong = cast(Any, OperatorConfig())
    with pytest.raises(OperatorError, match="预测限幅"):
        ClampPrediction(wrong)
    with pytest.raises(OperatorError, match="能源业务规则"):
        EnergyRules(wrong)
    with pytest.raises(OperatorError, match="训练测试切分"):
        SplitDataset(wrong)


def test_registry_register_preserves_concrete_type_and_validates_config() -> (
    None
):
    """验证注册表保留具体算子类并在构造边界校验非法配置字典。"""

    class _EchoConfig(OperatorConfig):
        """测试用回显算子配置。"""

        scale: int = 1

    class _EchoOperator(OperatorBase[_EchoConfig]):
        """测试用回显算子。"""

        CODE = "echo_test"  # 算子编码
        NAME = "回显测试"  # 算子名称
        CATEGORY = "preprocess"  # 算子分类
        ICON = "activity"  # 算子图标
        CONFIG_MODEL = _EchoConfig  # 配置模型
        INPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME),)  # 输入端口
        OUTPUTS = (PortSpec(name="frame", contract=CONTRACT_FRAME),)  # 输出端口

    local = OperatorRegistry()
    registered = local.register(_EchoOperator)
    assert registered is _EchoOperator
    built, parsed = local.build("echo_test", {"scale": 3})
    assert isinstance(built, _EchoOperator)
    assert isinstance(parsed, _EchoConfig)
    assert built.config.scale == 3
    with pytest.raises(ValidationError):
        local.build("echo_test", {"scale": "not-an-int"})


@pytest.mark.parametrize(
    ("code", "bad_config"),
    [
        ("clamp_prediction", {"lower": 10.0, "upper": 1.0}),
        ("replace_prediction", {"op": "invalid"}),
        ("round_prediction", {"decimals": 99}),
        ("regression_model", {"algorithm": "unknown"}),
        ("classification_model", {"algorithm": "unknown"}),
        ("cast_type", {"to": "matrix"}),
        ("drop_missing", {"axis": "diagonal"}),
        ("filter_rows", {"column": "x", "op": "between"}),
        ("residual_analysis", {"bins": 1}),
        ("feature_importance", {"repeats": 0}),
        ("cross_validate", {"folds": 1}),
        ("energy_rules", {"kind": "unknown_rule"}),
        ("regression_metrics", {"residual_bins": 1}),
        ("classification_metrics", {"average": "micro"}),
        ("standardize", {"method": "robust"}),
        ("one_hot", {"max_categories": 1}),
        ("ledger_join", {"tolerance_ms": -1}),
        ("split_dataset", {"target_column": "y", "test_ratio": 1.5}),
    ],
)
def test_registry_build_rejects_malformed_configs_for_batch_one(
    code: str, bad_config: dict[str, object]
) -> None:
    """验证注册表对全部首批算子的畸形配置字典统一抛出校验错误。

    Args: code, bad_config。
    """
    with pytest.raises(ValidationError):
        registry.build(code, bad_config)


def test_postprocess_operators_use_typed_configs_without_guards() -> None:
    """验证四类预测后处理算子直接消费强类型配置并保持计算契约。"""
    clamp = ClampPrediction(ClampPredictionConfig(lower=0.0, upper=10.0))
    assert isinstance(clamp, PredictionPostprocess)
    assert clamp.adjust_rows([-2.0, 5.0, 12.0, None]) == [0.0, 5.0, 10.0, None]

    replace_operator = ReplacePrediction(
        ReplacePredictionConfig(op="lt", threshold=5.0, value=0.0)
    )
    assert replace_operator.adjust_rows([3.0, 7.0]) == [0.0, 7.0]

    rounder = RoundPrediction(RoundPredictionConfig(decimals=1, mode="ceil"))
    assert rounder.adjust_rows([1.21]) == [1.3]

    compliance = HvacComplianceZero(OperatorConfig())
    scored = _scored_frame((1.0, 2.0), (5.0, 6.0))
    facts = Frame(
        columns=(
            FrameColumn(
                key="instant_compliance", name="即时达标", dtype="number"
            ),
        ),
        rows=((1.0,), (0.0,)),
        index=scored.index,
    )
    output = compliance.run({"scored": scored, "facts": facts})["scored"]
    assert isinstance(output, Frame)
    assert output.values_of("y_pred") == [0.0, 6.0]


def test_supervised_models_dispatch_numeric_and_class_tasks() -> None:
    """验证通用回归与分类模型保留真实任务分派及产物恢复契约。"""
    train_reg, test_reg = samples(is_classification=False)
    reg_config = RegressionModelConfig(algorithm="ridge")
    regressor = RegressionModel(reg_config)
    assert isinstance(regressor, SupervisedModel)
    assert RegressionModel.describe_columns(
        reg_config, {"train": train_reg.keys, "test": test_reg.keys}
    ) == {"scored": ("y_true", "y_pred")}
    reg_out = regressor.run({"train": train_reg, "test": test_reg})
    reg_payload = reg_out["model"]
    assert isinstance(reg_payload, ModelPayload)
    assert reg_payload.task == "regression"
    assert regressor.report()
    restored_reg = restore_model(reg_payload, regressor.trained_estimator())
    assert restored_reg.predict_rows(test_reg) == pytest.approx(
        regressor.predict_rows(test_reg)
    )

    train_cls, test_cls = samples(is_classification=True, classes=2)
    cls_config = ClassificationModelConfig(algorithm="logistic", max_iter=100)
    classifier = ClassificationModel(cls_config)
    assert ClassificationModel.describe_columns(
        cls_config, {"train": train_cls.keys, "test": test_cls.keys}
    ) == {"scored": ("y_true", "y_pred", "y_proba")}
    cls_out = classifier.run({"train": train_cls, "test": test_cls})
    cls_payload = cls_out["model"]
    assert isinstance(cls_payload, ModelPayload)
    assert cls_payload.task == "classification"
    restored_cls = restore_model(cls_payload, classifier.trained_estimator())
    assert restored_cls.predict_rows(test_cls) == classifier.predict_rows(
        test_cls
    )
    with pytest.raises(OperatorError, match="模型算法与冻结配置不一致"):
        ClassificationModel(
            ClassificationModelConfig(algorithm="decision_tree")
        ).load_fitted(classifier.dump_fitted() or {})


def test_cleaning_operators_typed_configs_and_describe_columns() -> None:
    """验证清洗三算子强类型配置运行与静态列推断行为。"""
    source = Frame(
        columns=(
            FrameColumn(key="raw", name="文本数", dtype="string"),
            FrameColumn(key="metric", name="指标", dtype="number"),
            FrameColumn(key="sparse", name="稀疏列", dtype="number"),
        ),
        rows=(
            ("1.5", 10.0, None),
            ("2.5", 20.0, None),
            ("3.5", None, 1.0),
        ),
    )
    caster = CastType(CastTypeConfig(columns=["raw"], to="number"))
    casted = caster.run({"frame": source})["frame"]
    assert isinstance(casted, Frame)
    assert casted.values_of("raw") == [1.5, 2.5, 3.5]
    assert caster.report()

    row_dropper = DropMissing(DropMissingConfig(axis="row", subset=["metric"]))
    assert DropMissing.describe_columns(
        row_dropper.config, {"frame": source.keys}
    ) == {"frame": source.keys}
    kept_rows = row_dropper.run({"frame": casted})["frame"]
    assert isinstance(kept_rows, Frame)
    assert kept_rows.row_count == 2
    assert row_dropper.report()

    col_dropper = DropMissing(DropMissingConfig(axis="col", max_null_ratio=0.5))
    assert DropMissing.describe_columns(
        col_dropper.config, {"frame": source.keys}
    ) == {"frame": None}
    kept_cols = col_dropper.run({"frame": casted})["frame"]
    assert isinstance(kept_cols, Frame)
    assert "sparse" not in kept_cols.keys
    assert col_dropper.report()

    filter_operator = FilterRows(
        FilterRowsConfig(column="metric", op="gte", value=15.0)
    )
    filtered = filter_operator.run({"frame": kept_rows})["frame"]
    assert isinstance(filtered, Frame)
    assert filtered.row_count == 1
    assert filter_operator.report()


def test_feature_join_model_and_energy_rules_typed_contracts() -> None:
    """验证特征、对齐、切分与能源规则算子的特化配置、列推断与空拟合契约。"""
    assert (
        Standardize.accepts_empty_fit(
            StandardizeConfig(on_constant_column="error")
        )
        is False
    )
    assert (
        Standardize.accepts_empty_fit(
            StandardizeConfig(on_constant_column="skip")
        )
        is True
    )
    assert OneHot.accepts_empty_fit(OneHotConfig()) is True
    assert OneHot.describe_columns(OneHotConfig(), {"frame": ("cat",)}) == {
        "frame": None
    }

    standardizer = Standardize(
        StandardizeConfig(method="minmax", columns=["温度"])
    )
    scaled = standardizer.run({"frame": linear_frame(20)})["frame"]
    assert isinstance(scaled, Frame)
    assert standardizer.report()

    categoric = Frame(
        columns=(
            FrameColumn(key="mode", name="模式", dtype="string"),
            FrameColumn(key="value", name="数值", dtype="number"),
        ),
        rows=(("cool", 1.0), ("heat", 2.0), ("cool", 3.0)),
    )
    encoder = OneHot(OneHotConfig(columns=["mode"]))
    encoded = encoder.run({"frame": categoric})["frame"]
    assert isinstance(encoded, Frame)
    assert "mode=cool" in encoded.keys
    assert encoder.report()

    join_config = LedgerJoinConfig(right_prefix="r_", tolerance_ms=100)
    assert LedgerJoin.describe_columns(
        join_config, {"left": ("a",), "right": ("a",)}
    ) == {"frame": ("a", "r_a")}
    assert LedgerJoin.describe_columns(
        LedgerJoinConfig(), {"left": ("a",), "right": ("a",)}
    ) == {"frame": None}
    assert LedgerJoin.describe_columns(
        join_config, {"left": None, "right": ("a",)}
    ) == {"frame": None}
    left = Frame(
        columns=(FrameColumn(key="a", name="左", dtype="number"),),
        rows=((1.0,), (2.0,)),
        index=(1000, 2000),
    )
    right = Frame(
        columns=(FrameColumn(key="a", name="右", dtype="number"),),
        rows=((10.0,), (20.0,)),
        index=(1010, 2020),
    )
    joiner = LedgerJoin(join_config)
    joined = joiner.run({"left": left, "right": right})["frame"]
    assert isinstance(joined, Frame)
    assert joined.keys == ("a", "r_a")
    assert joiner.report()

    splitter = SplitDataset(
        SplitDatasetConfig(target_column="能耗", test_ratio=0.2)
    )
    split_out = splitter.run({"frame": linear_frame(25)})
    assert split_out["train"].row_count == 20
    assert split_out["test"].row_count == 5
    assert splitter.report()

    rules_config = EnergyRulesConfig(kind="hvac_compliance")
    assert EnergyRules.describe_columns(rules_config, {"frame": ("温度",)}) == {
        "scored": ("rule_value",),
        "details": ("is_compliant", "violations", "observations"),
    }
    rules = EnergyRules(rules_config)
    assert rules.input_columns() == ("温度", "湿度")
    observations = Frame(
        columns=(
            FrameColumn(key="温度", name="温度", dtype="number"),
            FrameColumn(key="湿度", name="湿度", dtype="number"),
        ),
        rows=((24.0, 50.0), (29.0, 55.0)),
    )
    rules_out = rules.run({"frame": observations})
    assert rules_out["scored"].row_count == 2
    assert len(rules.calculate_rows(observations)) == 2
    assert rules.report()


def test_diagnostics_and_evaluate_operators_with_polymorphic_graph_checks() -> (
    None
):
    """验证评估诊断算子执行、报告生成以及图校验多态边界兼容。"""
    scored = _scored_frame((1.0, 2.0, 3.0, 4.0), (1.1, 1.9, 3.2, 3.8))
    regression_eval = RegressionMetrics(
        RegressionMetricsConfig(residual_bins=5)
    )
    assert regression_eval.run({"scored": scored})["metrics"].task == (
        "regression"
    )
    assert regression_eval.report()

    binary_scored = _scored_frame((0.0, 1.0, 1.0, 0.0), (0.0, 1.0, 0.0, 0.0))
    classification_eval = ClassificationMetrics(
        ClassificationMetricsConfig(average="binary", positive_label=1.0)
    )
    assert classification_eval.run({"scored": binary_scored})[
        "metrics"
    ].task == ("classification")
    assert classification_eval.report()

    residuals = ResidualAnalysis(ResidualAnalysisConfig(bins=5))
    assert residuals.run({"scored": scored})["metrics"].task == "regression"
    assert residuals.report()

    train_reg, test_reg = samples(is_classification=False)
    regressor = RegressionModel(RegressionModelConfig(algorithm="ridge"))
    payload = regressor.run({"train": train_reg, "test": test_reg})["model"]
    assert isinstance(payload, ModelPayload)

    importance = FeatureImportance(
        FeatureImportanceConfig(repeats=2, random_state=7)
    )
    importance.attach_estimator(regressor.trained_estimator())
    assert (
        importance.run({"model": payload, "test": test_reg})["metrics"].task
        == "regression"
    )
    assert importance.report()

    combined = Frame(
        columns=train_reg.columns,
        rows=(*train_reg.rows[:20], *test_reg.rows[:10]),
        index=tuple(range(30)),
    )
    validator = CrossValidate(
        CrossValidateConfig(folds=3, method="forward_chain")
    )
    assert (
        validator.run({"model": payload, "frame": combined})["metrics"].task
        == "regression"
    )
    assert validator.report()

    graph = PipelineGraph(
        nodes=[
            node(
                "src",
                "ledger_source",
                table_code="energy_h",
                columns=["温度", "负荷", "能耗"],
            ),
            node("std", "standardize", method="zscore", columns=["温度"]),
            node("drop", "drop_missing", axis="col", max_null_ratio=0.5),
            node("split", "split_dataset", target_column="能耗"),
            node("model", "regression_model", algorithm="ridge"),
        ],
        edges=[
            edge("e1", "src", "frame", "std", "frame"),
            edge("e2", "std", "frame", "drop", "frame"),
            edge("e3", "drop", "frame", "split", "frame"),
            edge("e4", "split", "train", "model", "train"),
            edge("e5", "split", "test", "model", "test"),
        ],
    )
    issues = check_graph(graph)
    assert any("删除缺失记录或列" in issue.message for issue in issues)
    flow = column_flow(graph, graph.node_by_id())
    assert flow["drop"].outputs["frame"] is None
