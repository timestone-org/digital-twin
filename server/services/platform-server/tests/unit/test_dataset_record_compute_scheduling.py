"""重算按实际调度间隔给同一事件循环中的其他任务让步。"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, Mock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.crud import RecordWindow
from platform_server.apps.dataset.formula import (
    ColumnFormula,
    HistoryCache,
    WholeStats,
    build_plan,
)
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.dataset.services import record_compute
from platform_server.apps.dataset.services.record_history import (
    ComputeScope,
    RowTarget,
)


async def test_recompute_yields_after_a_slow_row_before_the_row_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证重算在单行耗时超过调度阈值时让出事件循环。Args: monkeypatch。"""
    times = iter((0.0, 0.0, 0.05, 0.05, 0.05))
    monkeypatch.setattr(
        record_compute, "monotonic", lambda: next(times), raising=False
    )
    monkeypatch.setattr(
        record_compute, "load_whole_stats", AsyncMock(return_value={})
    )
    table_id = uuid.uuid4()
    first = datetime(2026, 1, 1, tzinfo=UTC)
    rows = [
        DatasetRecord(table_id=table_id, ts=first, values_json={"x": 2}),
        DatasetRecord(
            table_id=table_id,
            ts=first + timedelta(minutes=1),
            values_json={"x": 3},
        ),
    ]
    monkeypatch.setattr(
        record_compute.record_crud, "scan_oldest", AsyncMock(return_value=rows)
    )
    plan = build_plan([ColumnFormula("out", "输出", "{x} + 1")], {"x", "out"})
    scope = ComputeScope(plan, {}, UTC)

    async def count_updated_rows() -> int:
        """统计已完成计算并写入结果的行数。"""
        return sum(row.computed_json is not None for row in rows)

    observer = asyncio.create_task(count_updated_rows())
    async with AsyncSession() as session:
        await record_compute.recompute_range(
            session,
            scope,
            table_id=table_id,
            window=RecordWindow(table_id=table_id),
        )
        updated_when_scheduled = await observer
    assert updated_when_scheduled == 1
    assert [row.computed_json for row in rows] == [{"out": 3}, {"out": 4}]


def _stub_seed_history(
    monkeypatch: pytest.MonkeyPatch, target: DatasetRecord
) -> None:
    """准备窗口内种子行与前置补取行桩数据。Args: monkeypatch, target。"""
    previous, first, second = [
        DatasetRecord(
            table_id=target.table_id,
            ts=target.ts + timedelta(days=days),
            values_json={"x": value},
        )
        for value, days in enumerate((-400, -2, -1), start=1)
    ]
    monkeypatch.setattr(
        record_compute,
        "load_formula_rows",
        AsyncMock(return_value=[first, second]),
    )
    monkeypatch.setattr(
        record_compute.record_crud,
        "list_before",
        AsyncMock(return_value=[previous]),
    )
    monkeypatch.setattr(
        record_compute.record_crud,
        "scan_oldest",
        AsyncMock(return_value=[target]),
    )
    monkeypatch.setattr(
        record_compute, "load_whole_stats", AsyncMock(return_value={})
    )


async def test_wide_history_yields_while_preserving_the_order_of_seed_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证宽历史窗重算让步并保持种子行顺序。Args: monkeypatch。"""
    times = iter((0.0, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05))
    monkeypatch.setattr(
        record_compute, "monotonic", lambda: next(times), raising=False
    )
    moment = datetime(2026, 1, 1, tzinfo=UTC)
    table = uuid.uuid4()
    target = DatasetRecord(table_id=table, ts=moment, values_json={"x": 0})
    _stub_seed_history(monkeypatch, target)
    convert = Mock(wraps=record_compute.to_snapshot)
    monkeypatch.setattr(record_compute, "to_snapshot", convert)
    plan = build_plan(
        [
            ColumnFormula(
                "out", "输出", "SUM_OVER({x}, '1y') + PREV({x}, 3) * 10"
            )
        ],
        {"x", "out"},
    )

    async def count_converted_rows() -> int:
        """返回已完成快照转换的行数。"""
        return convert.call_count

    observer = asyncio.create_task(count_converted_rows())
    async with AsyncSession() as session:
        await record_compute.recompute_range(
            session,
            ComputeScope(plan, {}, UTC),
            table_id=table,
            window=RecordWindow(table_id=table),
        )
        converted_when_scheduled = await observer
    assert converted_when_scheduled == 1
    assert target.computed_json == {"out": 15}


def _deep_whole_scope() -> ComputeScope:
    """构造多层全表聚合依赖链的计算范围。"""
    plan = build_plan(
        [
            ColumnFormula("c1", "c1", "{x} * 2"),
            ColumnFormula("c2", "c2", "SUM_ALL({c1})"),
            ColumnFormula("c3", "c3", "SUM_ALL({c2})"),
            ColumnFormula("c4", "c4", "SUM_ALL({c3})"),
            ColumnFormula("c5", "c5", "SUM_ALL({c4})"),
            ColumnFormula("c6", "c6", "SUM_ALL({c5})"),
        ],
        {"x", "c1", "c2", "c3", "c4", "c5", "c6"},
    )
    return ComputeScope(plan, {}, UTC)


async def test_recompute_converges_for_a_deep_whole_aggregate_chain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证范围重算对深层全表聚合链可收敛。Args: monkeypatch。"""
    table_id = uuid.uuid4()
    first = datetime(2026, 1, 1, tzinfo=UTC)
    rows = [
        DatasetRecord(table_id=table_id, ts=first, values_json={"x": 1}),
        DatasetRecord(
            table_id=table_id,
            ts=first + timedelta(minutes=1),
            values_json={"x": 2},
        ),
    ]
    scope = _deep_whole_scope()

    async def dynamic_whole_stats(
        _session: AsyncSession,
        active_scope: ComputeScope,
        _target: RowTarget,
    ) -> dict[str, WholeStats]:
        """根据当前行集动态汇总全表统计值。

        Args: _session, active_scope, _target。
        """
        keys = {
            ref.key
            for ref in active_scope.plan.whole_refs
            if ref.table_code is None
        }
        stats = {key: WholeStats() for key in keys}
        for row in rows:
            merged = {**(row.values_json or {}), **(row.computed_json or {})}
            for key in keys:
                stats[key] = stats[key].fold(merged.get(key))
        return stats

    monkeypatch.setattr(record_compute, "load_whole_stats", dynamic_whole_stats)
    monkeypatch.setattr(
        record_compute.record_crud, "scan_oldest", AsyncMock(return_value=rows)
    )

    async with AsyncSession() as session:
        outcome = await record_compute.recompute_range(
            session,
            scope,
            table_id=table_id,
            window=RecordWindow(table_id=table_id),
        )

    assert outcome.failed == 0
    assert rows[0].computed_json == {
        "c1": 2.0,
        "c2": 6.0,
        "c3": 12.0,
        "c4": 24.0,
        "c5": 48.0,
        "c6": 96.0,
    }
    assert rows[1].computed_json == {
        "c1": 4.0,
        "c2": 6.0,
        "c3": 12.0,
        "c4": 24.0,
        "c5": 48.0,
        "c6": 96.0,
    }


async def test_compute_row_converges_for_a_deep_whole_aggregate_chain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单行计算对深层全表聚合链可收敛。Args: monkeypatch。"""
    scope = _deep_whole_scope()
    empty_whole = {
        ref.key: WholeStats()
        for ref in scope.plan.whole_refs
        if ref.table_code is None
    }
    monkeypatch.setattr(
        record_compute,
        "load_history",
        AsyncMock(return_value=HistoryCache(tz=UTC, whole_stats=empty_whole)),
    )

    async with AsyncSession() as session:
        computed, errors = await record_compute.compute_row(
            session,
            scope,
            RowTarget(
                table_id=uuid.uuid4(),
                ts=datetime(2026, 1, 1, tzinfo=UTC),
                current_values={"x": 3},
            ),
        )

    assert errors == {}
    assert computed == {
        "c1": 6.0,
        "c2": 6.0,
        "c3": 6.0,
        "c4": 6.0,
        "c5": 6.0,
        "c6": 6.0,
    }


async def test_recompute_flushes_dirty_rows_before_next_whole_aggregate_pass(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证多轮重算在轮间持久化脏行以使下轮整列统计读到最新公式列值。

    Args: monkeypatch。
    """
    table_id = uuid.uuid4()
    first = datetime(2026, 1, 1, tzinfo=UTC)
    rows = [
        DatasetRecord(
            table_id=table_id,
            ts=first,
            row_id=uuid.uuid4(),
            values_json={"x": 1},
            computed_json={"a": 2.0, "diff": -2.0},
        ),
        DatasetRecord(
            table_id=table_id,
            ts=first + timedelta(minutes=1),
            row_id=uuid.uuid4(),
            values_json={"x": 3},
            computed_json={"a": 6.0, "diff": 2.0},
        ),
    ]
    persisted: dict[uuid.UUID, dict[str, object]] = {
        row.row_id: dict(row.computed_json or {}) for row in rows
    }
    save_calls: list[int] = []

    async def save_many(
        _session: AsyncSession, dirty: list[DatasetRecord]
    ) -> None:
        """仅在显式刷写时更新持久化快照以模拟原生 SQL 或时序库读取口径。

        Args: _session, dirty。
        """
        save_calls.append(len(dirty))
        for record in dirty:
            persisted[record.row_id] = dict(record.computed_json or {})

    async def persisted_whole_stats(
        _session: AsyncSession,
        active_scope: ComputeScope,
        _target: RowTarget,
    ) -> dict[str, WholeStats]:
        """仅从已刷写快照聚合整列统计底数。

        Args: _session, active_scope, _target。
        """
        keys = {
            ref.key
            for ref in active_scope.plan.whole_refs
            if ref.table_code is None
        }
        stats = {key: WholeStats() for key in keys}
        for row in rows:
            merged = {**(row.values_json or {}), **persisted[row.row_id]}
            for key in keys:
                stats[key] = stats[key].fold(merged.get(key))
        return stats

    plan = build_plan(
        [
            ColumnFormula("a", "线性放大", "{x} * 3 + 1"),
            ColumnFormula("diff", "偏离均值", "{a} - AVG_ALL({a})"),
        ],
        {"x", "a", "diff"},
    )
    monkeypatch.setattr(
        record_compute, "load_whole_stats", persisted_whole_stats
    )
    monkeypatch.setattr(record_compute.record_crud, "save_many", save_many)
    monkeypatch.setattr(
        record_compute.record_crud, "scan_oldest", AsyncMock(return_value=rows)
    )

    async with AsyncSession() as session:
        outcome = await record_compute.recompute_range(
            session,
            ComputeScope(plan, {}, UTC),
            table_id=table_id,
            window=RecordWindow(table_id=table_id),
        )

    assert outcome.failed == 0
    assert len(save_calls) == 2
    assert [row.computed_json for row in rows] == [
        {"a": 4.0, "diff": -3.0},
        {"a": 10.0, "diff": 3.0},
    ]
    assert [persisted[row.row_id] for row in rows] == [
        {"a": 4.0, "diff": -3.0},
        {"a": 10.0, "diff": 3.0},
    ]
