"""建模算子相关性、漂移、窗列去重、浮点类目与重复列校验测试。"""

import uuid
from datetime import UTC, datetime
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import ValidationFailed
from platform_server.apps.dataset.services import ColumnSpec
from platform_server.apps.modeling.operators import (
    ROLE_FEATURE,
    ROLE_TARGET,
    Frame,
    FrameColumn,
    OperatorError,
    registry,
)
from platform_server.apps.modeling.operators.evalstats import (
    drift_items,
    scored_of,
)
from platform_server.apps.modeling.operators.fitting import fit_columns
from platform_server.apps.modeling.operators.reduction import (
    Pca,
    PcaConfig,
    SelectFeatureConfig,
)
from platform_server.apps.modeling.operators.source import LedgerSourceConfig
from platform_server.apps.modeling.services import frame_source
from platform_server.apps.modeling.services.frame_source import SourceRequest


def test_select_feature_correlation_uses_target_role_after_split() -> None:
    """验证切分后特征选择按目标角色计算相关性。"""
    rows = tuple(
        (1000.0 if i % 2 == 0 else -1000.0, float(i) * 0.001, float(i) * 2.0)
        for i in range(20)
    )
    frame = Frame(
        columns=(
            FrameColumn(
                key="x_high_var",
                name="x_high_var",
                dtype="number",
                role=ROLE_FEATURE,
            ),
            FrameColumn(
                key="x_high_corr",
                name="x_high_corr",
                dtype="number",
                role=ROLE_FEATURE,
            ),
            FrameColumn(key="y", name="y", dtype="number", role=ROLE_TARGET),
        ),
        rows=rows,
    )
    operator, _ = registry.build(
        "select_feature", {"method": "correlation", "top_k": 1}
    )
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    result = operator.run({"frame": frame})["frame"]
    assert isinstance(result, Frame)
    assert operator.dump_fitted() == {"kept": ["x_high_corr"]}
    blocks = {block.kind: block for block in operator.report()}
    assert blocks["columns"].payload["degraded"] is False
    assert blocks["breakdown"].payload["label"] == "与目标列相关性的绝对值"


def test_drift_items_handles_descending_and_unsorted_timestamps() -> None:
    """验证漂移统计正确处理降序与乱序时间戳。"""
    descending = tuple(1700000000000 + (9 - i) * 3600000 for i in range(10))
    items = drift_items(scored_of([1.0] * 10, [0.0] * 10, descending))
    assert items
    assert items[0]["since"] == min(descending)
    assert items[-1]["until"] == max(descending)

    unsorted = (1700000000000, 1700005000000, 1700009000000, 1700001000000)
    bucketed = drift_items(
        scored_of([10.0, 20.0, 30.0, 40.0], [9.0, 10.0, 10.0, 39.0], unsorted),
        buckets=4,
    )
    assert bucketed
    assert max(row["until"] for row in bucketed) == max(unsorted)
    assert sum(row["count"] for row in bucketed) == 4


def test_lag_and_rolling_deduplicate_columns_without_duplicate_frame_keys() -> (
    None
):
    """验证滞后与滚动特征算子对重复输入列去重。"""
    frame = Frame(
        columns=(
            FrameColumn(key="x", name="x", dtype="number", role=ROLE_FEATURE),
            FrameColumn(key="y", name="y", dtype="number", role=ROLE_TARGET),
        ),
        rows=((1.0, 2.0), (2.0, 4.0), (3.0, 6.0), (4.0, 8.0)),
        index=(1000, 2000, 3000, 4000),
    )
    lag_op, lag_cfg = registry.build(
        "lag_feature", {"columns": ["x", "x"], "lags": [1]}
    )
    assert lag_op.describe_columns(lag_cfg, {"frame": frame.keys}) == {
        "frame": ("x", "y", "x@lag1")
    }
    lag_out = lag_op.run({"frame": frame})["frame"]
    assert isinstance(lag_out, Frame)
    assert lag_out.keys == ("x", "y", "x@lag1")

    roll_op, roll_cfg = registry.build(
        "rolling_feature",
        {"columns": ["x", "x"], "window": 2, "stats": ["mean"]},
    )
    assert roll_op.describe_columns(roll_cfg, {"frame": frame.keys}) == {
        "frame": ("x", "y", "x@mean2")
    }
    roll_out = roll_op.run({"frame": frame})["frame"]
    assert isinstance(roll_out, Frame)
    assert roll_out.keys == ("x", "y", "x@mean2")


def test_binary_logit_fits_non_integer_float_targets() -> None:
    """验证二分类逻辑回归支持非整数浮点目标值。"""
    frame = Frame(
        columns=(
            FrameColumn(key="x", name="x", dtype="number", role=ROLE_FEATURE),
            FrameColumn(key="y", name="y", dtype="number", role=ROLE_TARGET),
        ),
        rows=(
            (1.0, 0.5),
            (2.0, 0.5),
            (3.0, 0.5),
            (10.0, 1.5),
            (11.0, 1.5),
            (12.0, 1.5),
        ),
    )
    operator, _ = registry.build("logistic_regression", {})
    operator.run({"train": frame, "test": frame})
    fitted = operator.dump_fitted()
    assert fitted is not None
    assert fitted["classes"] == [0.5, 1.5]
    preds = operator.predict_rows(frame)
    assert preds[:3] == [0.5, 0.5, 0.5]
    assert preds[3:] == [1.5, 1.5, 1.5]


async def test_select_feature_pca_and_ledger_source_reject_duplicate_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证特征选择、主成分与数据源拒绝重复列名。Args: monkeypatch。"""
    with pytest.raises(ValidationError, match="不能重复"):
        SelectFeatureConfig(columns=["x1", "x1", "x2"], top_k=2)
    with pytest.raises(ValidationError, match="不能重复"):
        PcaConfig(columns=["x1", "x1", "x2"], n_components=2)
    with pytest.raises(ValidationError, match="不能重复"):
        LedgerSourceConfig(table_code="t1", columns=["x1", "x1"])

    with pytest.raises(OperatorError, match="输入列有重复"):
        Pca.validate_fitted(
            {
                "columns": ["x1", "x1"],
                "mean": [0.0, 0.0],
                "components": [[1.0, 0.0]],
            }
        )

    frame = Frame(
        columns=(
            FrameColumn(key="x1", name="x1", dtype="number"),
            FrameColumn(key="x2", name="x2", dtype="number"),
        ),
        rows=((1.0, 2.0),),
    )
    assert fit_columns(frame, ["x1", "x1", "x2"], None) == ("x1", "x2")

    specs = (
        ColumnSpec(key="x1", name="x1", data_type="number", unit=""),
        ColumnSpec(key="x2", name="x2", data_type="number", unit=""),
    )
    table_id = uuid.uuid4()
    monkeypatch.setattr(
        frame_source.table_service,
        "resolve_table_code",
        AsyncMock(return_value=table_id),
    )
    monkeypatch.setattr(
        frame_source.table_service,
        "get_table",
        AsyncMock(return_value=object()),
    )
    monkeypatch.setattr(
        frame_source.column_service,
        "list_column_specs",
        AsyncMock(return_value=specs),
    )
    async with AsyncSession() as session:
        with pytest.raises(ValidationFailed, match="不能重复"):
            await frame_source.load_frame(
                session,
                request=SourceRequest(
                    table_code="t1",
                    columns=("x1", "x1"),
                    since="-1d",
                    until="",
                    row_source="collect",
                    row_limit=10,
                ),
                now=datetime(2026, 1, 1, tzinfo=UTC),
            )
