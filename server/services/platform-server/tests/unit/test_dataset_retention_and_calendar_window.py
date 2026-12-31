"""验证台账保留期分块重叠查询与月末日历窗口预取下界契约。"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.crud import RecordWindow, retention_crud
from platform_server.apps.dataset.formula import (
    ColumnFormula,
    build_plan,
)
from platform_server.apps.dataset.services import (
    record_compute,
    record_history,
)


async def test_chunks_in_span_expands_bounds_for_overlapping_chunks() -> None:
    """验证分块跨度查询会扩展边界以覆盖重叠分块。"""
    captured_params: dict[str, object] = {}

    class _FakeResult:
        """返回固定分块名称列表的查询结果替身。"""

        def all(self) -> list[SimpleNamespace]:
            """返回包含单个分块名的结果行列表。"""
            return [
                SimpleNamespace(chunk_name="_timescaledb_internal._hyper_1_1")
            ]

    async def _execute(statement: object) -> _FakeResult:
        """记录编译后的查询参数并返回替身结果。Args: statement。"""
        compiled = statement.compile()  # type: ignore[attr-defined]  # TextClause
        captured_params.update(compiled.params)
        return _FakeResult()

    session = cast(AsyncSession, SimpleNamespace(execute=_execute))
    since = datetime(2026, 3, 10, 0, 0, tzinfo=UTC)
    until = datetime(2026, 3, 11, 0, 0, tzinfo=UTC)

    names = await retention_crud.chunks_in_span(
        session, since=since, until=until
    )
    assert names == ["_timescaledb_internal._hyper_1_1"]
    assert captured_params["newer_than"] == since - timedelta(days=7, seconds=1)
    assert captured_params["older_than"] == until + timedelta(days=7, seconds=1)


async def test_seed_and_external_prefetch_use_min_lower_bound_across_month_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证跨月末重算时本表与跨表日历窗均取最小下界。Args: monkeypatch。"""
    table_id = uuid4()
    external_table_id = uuid4()
    first_ts = datetime(2026, 3, 29, 23, 0, tzinfo=UTC)
    later_ts = datetime(2026, 3, 31, 1, 0, tzinfo=UTC)
    expected_lower = datetime(2026, 2, 28, 1, 0, tzinfo=UTC)

    plan = build_plan(
        [
            ColumnFormula(
                key="local_sum",
                name="本表月累",
                formula="SUM_OVER({v}, '1mo')",
            ),
            ColumnFormula(
                key="external_sum",
                name="跨表月累",
                formula="SUM_OVER({ext.v}, '1mo')",
            ),
        ],
        known_keys={"v", "local_sum", "external_sum"},
        known_tables=frozenset({"ext"}),
    )
    scope = record_history.ComputeScope(
        plan=plan,
        table_ids={"ext": external_table_id},
        timezone=UTC,
    )
    span = record_history.RowSpan(
        table_id=table_id,
        start=first_ts,
        end=later_ts,
        timestamps=(first_ts, later_ts),
    )

    seen_windows: list[RecordWindow] = []

    async def _fake_load_formula_rows(
        _session: AsyncSession, window: RecordWindow
    ) -> list[object]:
        """记录预取查询窗口并返回空行集。Args: _session, window。"""
        seen_windows.append(window)
        return []

    monkeypatch.setattr(
        record_compute, "load_formula_rows", _fake_load_formula_rows
    )
    monkeypatch.setattr(
        record_history, "load_formula_rows", _fake_load_formula_rows
    )
    monkeypatch.setattr(
        record_history.record_crud,
        "list_before",
        AsyncMock(return_value=[]),
    )

    session = cast(AsyncSession, object())
    await record_compute._seed_rows(session, scope, table_id, span)
    await record_history._external_series(
        session, scope, span, external_table_id, "ext"
    )

    assert len(seen_windows) == 2
    assert seen_windows[0].since == expected_lower
    assert seen_windows[0].before == first_ts
    assert seen_windows[1].since == expected_lower
    assert seen_windows[1].until == later_ts
