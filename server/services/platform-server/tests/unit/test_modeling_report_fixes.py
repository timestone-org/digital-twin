"""验证建模报告块展示口径与表单条件显隐元数据契约。"""

from datetime import UTC, datetime

import pytest

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    MetricsPayload,
    OperatorError,
    Provenance,
    registry,
)
from platform_server.apps.modeling.operators.evalstats import (
    Scored,
    drift_items,
)
from platform_server.apps.modeling.operators.frame import (
    DTYPE_NUMBER,
    DTYPE_STRING,
    ROLE_FEATURE,
    ROLE_TARGET,
)
from platform_server.apps.modeling.operators.hvac_event_filter import (
    AUDIT_COLUMNS,
)
from platform_server.apps.modeling.operators.hvac_source import (
    HvacFrame,
    HvacSourceContract,
)
from platform_server.apps.modeling.operators.pcablocks import PcaRun, pca_blocks
from platform_server.apps.modeling.operators.reporting import MAX_EXPLAINED
from platform_server.apps.modeling.services import preview
from unit.anomaly_fakes import training_pair


def _wide_numeric_frame(rows: int, cols: int) -> Frame:
    """构造指定行列数的宽表数值测试数据帧。

    Args: rows, cols。
    """
    columns = tuple(
        FrameColumn(
            key=f"c{index}",
            name=f"列{index}",
            dtype=DTYPE_NUMBER,
            role=ROLE_FEATURE,
        )
        for index in range(cols)
    )
    data = tuple(
        tuple(
            float((row + 1) * (col + 1) + (row % (col + 2)))
            for col in range(cols)
        )
        for row in range(rows)
    )
    return Frame(columns=columns, rows=data)


def _regression_frames() -> tuple[Frame, Frame]:
    """构造用于回归测试的训练与测试数据帧对。"""
    columns = (
        FrameColumn(
            key="temperature",
            name="温度",
            dtype=DTYPE_NUMBER,
            role=ROLE_FEATURE,
        ),
        FrameColumn(
            key="load", name="负荷", dtype=DTYPE_NUMBER, role=ROLE_FEATURE
        ),
        FrameColumn(
            key="energy", name="能耗", dtype=DTYPE_NUMBER, role=ROLE_TARGET
        ),
    )
    train_rows = tuple(
        (
            20.0 + index * 0.5,
            100.0 + (index % 7) * 10.0,
            2.0 * (20.0 + index * 0.5) + 0.5 * (100.0 + (index % 7) * 10.0),
        )
        for index in range(40)
    )
    test_rows = tuple(
        (
            22.0 + index * 0.4,
            110.0 + (index % 5) * 10.0,
            2.0 * (22.0 + index * 0.4) + 0.5 * (110.0 + (index % 5) * 10.0),
        )
        for index in range(12)
    )
    return (
        Frame(columns=columns, rows=train_rows),
        Frame(columns=columns, rows=test_rows),
    )


def _classification_frames() -> tuple[Frame, Frame]:
    """构造用于分类测试的训练与测试数据帧对。"""
    columns = (
        FrameColumn(
            key="temperature",
            name="温度",
            dtype=DTYPE_NUMBER,
            role=ROLE_FEATURE,
        ),
        FrameColumn(
            key="load", name="负荷", dtype=DTYPE_NUMBER, role=ROLE_FEATURE
        ),
        FrameColumn(
            key="flag", name="超标", dtype=DTYPE_NUMBER, role=ROLE_TARGET
        ),
    )
    train_rows = tuple(
        (float(index), float(index % 5), 1.0 if index >= 20 else 0.0)
        for index in range(40)
    )
    test_rows = tuple(
        (float(index * 3), float(index % 5), 1.0 if index * 3 >= 20 else 0.0)
        for index in range(12)
    )
    return (
        Frame(columns=columns, rows=train_rows),
        Frame(columns=columns, rows=test_rows),
    )


def _hvac_audit_row(
    outcome: str, duration_minutes: float, temperature: float
) -> tuple[object, ...]:
    """构造单条暖通审计测试数据行。

    Args: outcome, duration_minutes, temperature。
    """
    facts = {
        "outcome": outcome,
        "running_set": "K01",
        "is_excluded": False,
        "is_assessed": True,
        "is_label_consistent": True,
    }
    return (
        temperature,
        duration_minutes,
        *(facts.get(column.key) for column in AUDIT_COLUMNS),
    )


def test_anomaly_model_fits_block_uses_params_and_sd_key() -> None:
    """验证异常检测模型拟合块包含参数字典及标准差字段。"""
    operator, _ = registry.build(
        "anomaly_model", {"algorithm": "isolation_forest", "n_estimators": 20}
    )
    operator.run(training_pair())
    fits = [block for block in operator.report() if block.kind == "fits"]
    assert len(fits) == 1
    by_column = fits[0].payload["by_column"]
    assert by_column
    for item in by_column:
        assert isinstance(item.get("params"), dict)
        assert "mean" in item["params"]
        assert "sd" in item["params"]


def test_hvac_startup_filter_report_counts_dropped_and_truncation() -> None:
    """验证暖通开机筛选报告正确统计丢弃行数与截断告警。"""
    columns = (
        FrameColumn(key="temperature", name="温度", dtype=DTYPE_NUMBER),
        FrameColumn(
            key="duration_minutes",
            name="时长",
            dtype=DTYPE_NUMBER,
            role=ROLE_TARGET,
        ),
        *AUDIT_COLUMNS,
    )
    rows = (
        _hvac_audit_row("usable", 10.0, 25.0),
        _hvac_audit_row("usable", 20.0, 26.0),
        _hvac_audit_row("usable", 30.0, 27.0),
        _hvac_audit_row("unusable", 15.0, 28.0),
        _hvac_audit_row("usable", 90.0, 29.0),
    )
    frame = HvacFrame(
        columns=columns,
        rows=rows,
        index=tuple(1_700_000_000_000 + i * 60_000 for i in range(len(rows))),
        provenance=Provenance(since=datetime(2026, 1, 1, tzinfo=UTC)),
        source=HvacSourceContract("hvac_startup", "room-1", None, "fp", 4),
    )
    operator, _ = registry.build(
        "hvac_startup_filter", {"max_minutes": 60, "row_limit": 2}
    )
    operator.run({"frame": frame})
    blocks = operator.report()
    assert len(blocks) == 1
    assert blocks[0].payload["before"] == 5
    assert blocks[0].payload["after"] == 2
    assert blocks[0].payload["dropped"] == 3
    notes = blocks[0].payload.get("notes", [])
    assert any(note.get("level") == "alert" for note in notes)


def test_key_join_and_concat_rows_report_bind_left_port() -> None:
    """验证键值连接与行拼接报告的输入行数绑定左端口数据。"""
    left = Frame(
        columns=(
            FrameColumn(key="k", name="键", dtype=DTYPE_STRING),
            FrameColumn(key="a", name="甲", dtype=DTYPE_NUMBER),
        ),
        rows=(("x", 1.0), ("y", 2.0), ("z", 3.0)),
    )
    right = Frame(
        columns=(
            FrameColumn(key="k", name="键", dtype=DTYPE_STRING),
            FrameColumn(key="b", name="乙", dtype=DTYPE_NUMBER),
        ),
        rows=(("x", 10.0),),
    )
    join_op, _ = registry.build(
        "key_join", {"left_key": "k", "right_key": "k", "how": "left"}
    )
    join_op.run({"right": right, "left": left})
    join_rows = next(b for b in join_op.report() if b.kind == "rows")
    assert join_rows.payload["before"] == 3

    concat_op, _ = registry.build("concat_rows", {})
    concat_op.run(
        {
            "right": Frame(columns=left.columns, rows=(("w", 4.0),)),
            "left": left,
        }
    )
    concat_rows = next(b for b in concat_op.report() if b.kind == "rows")
    assert concat_rows.payload["before"] == 3


def test_group_describe_and_correlation_reports_do_not_report_drops() -> None:
    """验证分组聚合、描述统计与相关性报告均记录零丢弃行。"""
    wide = _wide_numeric_frame(rows=30, cols=22)
    grouped_input = Frame(
        columns=(
            FrameColumn(key="grp", name="组", dtype=DTYPE_STRING),
            FrameColumn(key="v", name="值", dtype=DTYPE_NUMBER),
        ),
        rows=tuple((f"g{i % 3}", float(i)) for i in range(15)),
    )

    group_op, _ = registry.build(
        "group_aggregate", {"group_columns": ["grp"], "columns": ["v"]}
    )
    group_op.run({"frame": grouped_input})
    group_rows = next(b for b in group_op.report() if b.kind == "rows")
    assert group_rows.payload["dropped"] == 0

    desc_op, _ = registry.build("describe_stats", {})
    desc_op.run({"frame": wide})
    desc_blocks = desc_op.report()
    desc_rows = next(b for b in desc_blocks if b.kind == "rows")
    assert desc_rows.payload["dropped"] == 0
    assert any(b.kind == "fits" for b in desc_blocks)

    corr_op, _ = registry.build("correlation", {})
    corr_op.run({"frame": wide})
    corr_blocks = corr_op.report()
    corr_rows = next(b for b in corr_blocks if b.kind == "rows")
    assert corr_rows.payload["dropped"] == 0
    chart_blocks = [b for b in corr_blocks if b.zone == "charts"]
    assert any(b.payload.get("is_primary") is True for b in chart_blocks)
    assert any(
        b.kind == "structure" and b.payload.get("loadings")
        for b in chart_blocks
    )


@pytest.mark.parametrize("algorithm", ["ridge", "random_forest"])
def test_continuous_model_report_hides_classes_and_compares_splits(
    algorithm: str,
) -> None:
    """验证回归模型报告隐藏类别字段并展示训练与测试对比指标。

    Args: algorithm。
    """
    train, test = _regression_frames()
    operator, _ = registry.build(
        "regression_model", {"algorithm": algorithm, "n_estimators": 20}
    )
    operator.run({"train": train, "test": test})
    blocks = operator.report()
    step_block = next(b for b in blocks if b.zone == "step")
    keys = [item.get("key") for item in step_block.payload["items"]]
    assert "classes" not in keys
    stats_block = next(b for b in blocks if b.zone == "stats")
    stat_keys = [item.get("key") for item in stats_block.payload["items"]]
    assert "train_rmse" in stat_keys
    assert "test_rmse" in stat_keys
    chart_blocks = [b for b in blocks if b.zone == "charts"]
    assert chart_blocks
    assert any(b.payload.get("is_primary") is True for b in chart_blocks)


def test_classification_report_shows_split_scores_and_distribution() -> None:
    """验证分类模型报告包含类别字段、分集得分及主图块。"""
    train, test = _classification_frames()
    operator, _ = registry.build(
        "classification_model",
        {"algorithm": "random_forest", "n_estimators": 20},
    )
    operator.run({"train": train, "test": test})
    blocks = operator.report()
    step_block = next(b for b in blocks if b.zone == "step")
    keys = [item.get("key") for item in step_block.payload["items"]]
    assert "classes" in keys
    stats_block = next(b for b in blocks if b.zone == "stats")
    stat_keys = [item.get("key") for item in stats_block.payload["items"]]
    assert "train_accuracy" in stat_keys
    assert "test_accuracy" in stat_keys
    chart_blocks = [b for b in blocks if b.zone == "charts"]
    assert any(b.payload.get("is_primary") is True for b in chart_blocks)


def test_residual_drift_items_clamps_out_of_order_timestamps() -> None:
    """验证残差漂移统计正确处理乱序时间戳并保持样本总数一致。"""
    scored = Scored(
        truth=(10.0, 10.0, 10.0, 10.0),
        predicted=(10.0, 0.0, 10.0, 10.0),
        residuals=(0.0, 10.0, 0.0, 0.0),
        index=(1_000, 0, 2_000, 3_000),
    )
    items = drift_items(scored, buckets=3)
    assert len(items) == 3
    assert sum(item["count"] for item in items) == 4
    assert items[0]["count"] == 1
    assert items[0]["value"] == pytest.approx(10.0)
    assert items[-1]["count"] == 2
    assert items[-1]["value"] == pytest.approx(0.0)


def test_feature_importance_empty_test_raises_operator_error() -> None:
    """验证特征重要性算子在测试集为空时抛出算子异常。"""
    train, test = _regression_frames()
    model_op, _ = registry.build("linear_regression", {})
    model_payload = model_op.run({"train": train, "test": test})["model"]
    empty_test = Frame(columns=test.columns, rows=())
    imp_op, _ = registry.build("feature_importance", {})
    with pytest.raises(OperatorError):
        imp_op.run({"model": model_payload, "test": empty_test})


def test_pca_report_truncates_cumulative_to_match_explained() -> None:
    """验证主成分报告的累计解释方差与解释方差同步截断。"""
    count = MAX_EXPLAINED + 5
    run = PcaRun(
        columns=tuple(f"x{i}" for i in range(count)),
        made=tuple(f"pc_{i + 1}" for i in range(count)),
        mean=tuple(0.0 for _ in range(count)),
        components=tuple(
            tuple(1.0 if i == j else 0.0 for j in range(count))
            for i in range(count)
        ),
        explained=tuple(1.0 / count for _ in range(count)),
        kept=count,
        train_rows=100,
        total_rows=120,
    )
    structure = next(b for b in pca_blocks(run) if b.kind == "structure")
    assert len(structure.payload["explained"]) == MAX_EXPLAINED
    assert len(structure.payload["cumulative"]) == MAX_EXPLAINED


def test_clustering_report_uses_hint_for_informational_notes() -> None:
    """验证聚类分析报告将提示性说明标记为 hint 级别。"""
    frame = _wide_numeric_frame(rows=24, cols=3)
    operator, _ = registry.build(
        "clustering_analysis", {"algorithm": "kmeans", "n_clusters": 3}
    )
    operator.run({"frame": frame})
    chart = next(b for b in operator.report() if b.zone == "charts")
    notes = chart.payload.get("notes", [])
    assert any(note.get("level") == "hint" for note in notes)
    assert not any(
        note.get("level") == "alert" and "批量探索分析" in note.get("text", "")
        for note in notes
    )


def test_energy_rules_report_summarizes_full_batch() -> None:
    """验证能耗规则报告按全量输入批次计算汇总统计指标。"""
    frame = Frame(
        columns=(
            FrameColumn(key="total_energy", name="总能耗", dtype=DTYPE_NUMBER),
            FrameColumn(key="output_qty", name="产量", dtype=DTYPE_NUMBER),
        ),
        rows=tuple((float(100 + i * 10), 10.0) for i in range(10)),
    )
    operator, _ = registry.build(
        "energy_rules",
        {
            "kind": "unit_consumption",
            "fields": {"energy": "total_energy", "output": "output_qty"},
        },
    )
    operator.run({"frame": frame})
    blocks = operator.report()
    stats_blocks = [b for b in blocks if b.zone == "stats"]
    assert stats_blocks
    items = {
        item["key"]: item["value"] for item in stats_blocks[0].payload["items"]
    }
    assert items["mean"] == pytest.approx(14.5)
    assert items["min"] == pytest.approx(10.0)
    assert items["max"] == pytest.approx(19.0)


def test_multimode_operators_declare_conditional_visibility_metadata() -> None:
    """验证多模式算子的配置模式声明了条件显隐元数据。"""
    expected = {
        "drop_missing": ("how", "max_null_ratio"),
        "filter_rows": ("value",),
        "linear_regression": ("ridge_alpha",),
        "split_dataset": ("random_state",),
    }
    for code, fields in expected.items():
        schema = registry.get(code).spec().config_schema["properties"]
        for field in fields:
            assert "x-dt-visible-when" in schema[field], f"{code}.{field}"


def test_preview_stripped_marks_pairs_truncated_for_metrics() -> None:
    """验证指标摘要裁剪后标记散点对截断而非行截断。"""
    payload = MetricsPayload(
        task="regression",
        metrics={"r2": 0.9},
        pairs=tuple((float(i), float(i)) for i in range(50)),
    )
    summary = preview.summarize(payload)
    stripped = preview._stripped(summary)
    assert stripped.get("pairs_truncated") is True
    assert "rows_truncated" not in stripped
