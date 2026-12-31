"""验证台账 DTO 直转、强类型合并、时间归一、单次去重与回填错误传播契约。"""

import uuid
from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.errors import DatasetBackfillInvalid
from platform_server.apps.dataset.formula import (
    FormulaLibrary,
    FxEntry,
    build_plan,
)
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetFormula,
    DatasetRecord,
    DatasetTable,
)
from platform_server.apps.dataset.schemas import (
    BackfillJobOut,
    BackfillStartIn,
    ColumnUpdateIn,
    FormulaCreateIn,
    FormulaParamIn,
    FormulaUpdateIn,
    RecomputeIn,
    RecomputeJobOut,
    RecordCreateIn,
    RecordUpdateIn,
)
from platform_server.apps.dataset.services import (
    backfill_plan,
    backfill_service,
    column_service,
    library_service,
    recompute_service,
    record_read,
    record_write,
)
from platform_server.apps.dataset.services.backfill_jobs import (
    BackfillJobs,
    BackfillJobState,
)
from platform_server.apps.dataset.services.backfill_plan import (
    BackfillPlan,
    PlanLimits,
)
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.apps.dataset.services.formula_library import (
    params_to_json as real_params_to_json,
)
from platform_server.apps.dataset.services.recompute_run import (
    RecomputeJobState,
    RecomputeRunner,
)
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.apps.dataset.services.record_read import LatestByCode
from platform_server.apps.dataset.services.record_values import Actor
from platform_server.apps.dataset.services.record_write import (
    RecordLocator,
    RecordWriter,
)
from unit.dataset_fakes import FakeSetSink
from unit.test_runtime_params_catalog import build_settings

TABLE_ID = uuid.UUID("0192f0e0-0000-7000-8000-00000000e101")  # 测试台账标识
COL_ID = uuid.UUID("0192f0e0-0000-7000-8000-00000000e102")  # 测试列标识
FX_ID = uuid.UUID("0192f0e0-0000-7000-8000-00000000e103")  # 测试公式标识
ROW_ID = uuid.UUID("0192f0e0-0000-7000-8000-00000000e104")  # 测试记录标识
SOURCE_ID = uuid.UUID("0192f0e0-0000-7000-8000-00000000e105")  # 测试数据源标识
NOW = datetime(2026, 8, 25, 10, 0, 0, 123456, tzinfo=UTC)  # 固定测试时刻
SHANGHAI = timezone(timedelta(hours=8))  # 东八区固定偏移


def _fake_session() -> AsyncSession:
    """构造测试用异步数据库会话桩。"""
    session = MagicMock(spec=AsyncSession)
    session.flush = AsyncMock()
    session.in_transaction = MagicMock(return_value=True)
    return cast("AsyncSession", session)


def _table(
    *,
    code: str = "ledger_a",
    collect_mode: str = "manual",
    collect_interval_ms: int = 3_600_000,
) -> DatasetTable:
    """构造测试用台账模型。Args: code, collect_mode, collect_interval_ms。"""
    return DatasetTable(
        id=TABLE_ID,
        code=code,
        name="能耗台账",
        collect_mode=collect_mode,
        collect_interval_ms=collect_interval_ms,
        is_enabled=True,
        created_at=NOW,
        updated_at=NOW,
    )


def _column(
    *,
    key: str = "temp",
    name: str = "温度",
    source: str = "point",
    agg: str = "avg",
    node_key: str | None = f"{SOURCE_ID}:p1",
    formula: str | None = None,
) -> DatasetColumn:
    """构造测试用台账列模型。

    Args: key, name, source, agg, node_key, formula。
    """
    return DatasetColumn(
        id=COL_ID,
        table_id=TABLE_ID,
        key=key,
        name=name,
        unit=None,
        decimals=None,
        data_type="number",
        source=source,
        agg=agg,
        node_key=node_key,
        formula=formula,
        formula_deps=None,
        order_index=0,
        is_required=False,
        default_value=None,
        created_at=NOW,
        updated_at=NOW,
    )


def _formula_row(
    *,
    code: str = "calc_ratio",
    expression: str = "{a} / {b}",
    description: str | None = "初始说明",
    is_builtin: bool = False,
) -> DatasetFormula:
    """构造测试用库公式模型。

    Args: code, expression, description, is_builtin。
    """
    return DatasetFormula(
        id=FX_ID,
        code=code,
        name="比值",
        category="custom",
        expression=expression,
        params_json=[
            {
                "name": "a",
                "kind": "column",
                "label": "分子",
                "hint": "",
                "default": None,
            },
            {
                "name": "b",
                "kind": "column",
                "label": "分母",
                "hint": "",
                "default": None,
            },
        ],
        description=description,
        is_builtin=is_builtin,
        is_enabled=True,
        created_at=NOW,
        updated_at=NOW,
    )


async def test_library_service_avoids_roundtrip_and_parses_row_entry_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证公式库输出免 JSON 往返、更新单次解析并区分 description 置空。

    Args: monkeypatch。
    """
    row = _formula_row()
    real_entry_of = library_service.entry_of
    entry_calls: list[uuid.UUID] = []

    def spy_entry_of(target: DatasetFormula) -> FxEntry:
        """统计 library_service 中对 entry_of 的调用次数。Args: target。"""
        entry_calls.append(target.id)
        return real_entry_of(target)

    monkeypatch.setattr(library_service, "entry_of", spy_entry_of)
    monkeypatch.setattr(
        library_service,
        "params_to_json",
        MagicMock(
            side_effect=AssertionError("to_out 不应再做 params_to_json 往返")
        ),
    )
    out = library_service.to_out(row)
    assert [param.name for param in out.params] == ["a", "b"]
    assert out.signature == "@calc_ratio(a, b)"
    assert entry_calls == [FX_ID]

    session = _fake_session()
    monkeypatch.setattr(library_service, "params_to_json", real_params_to_json)
    monkeypatch.setattr(
        library_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        library_service.formula_crud, "get", AsyncMock(return_value=row)
    )
    monkeypatch.setattr(
        library_service,
        "load_library",
        AsyncMock(return_value=FormulaLibrary.of([real_entry_of(row)])),
    )
    monkeypatch.setattr(
        library_service, "find_usages", AsyncMock(return_value=[])
    )
    consumer_check = AsyncMock()
    monkeypatch.setattr(library_service, "check_consumers", consumer_check)

    entry_calls.clear()
    updated_meta = await library_service.update_formula(
        session,
        formula_id=FX_ID,
        payload=FormulaUpdateIn(name="新比值"),
    )
    assert entry_calls == [FX_ID]
    assert updated_meta.name == "新比值"
    assert updated_meta.description == "初始说明"
    consumer_check.assert_not_awaited()

    entry_calls.clear()
    cleared_desc = await library_service.update_formula(
        session,
        formula_id=FX_ID,
        payload=FormulaUpdateIn(
            description=None,
            expression="{x} + {y}",
            params=[
                FormulaParamIn(name="x", kind="column", label="左项"),
                FormulaParamIn(name="y", kind="value", label="右项", default=1),
            ],
        ),
    )
    assert entry_calls == [FX_ID]
    assert cleared_desc.description is None
    assert cleared_desc.signature == "@calc_ratio(x, y)"
    assert [(p.name, p.kind, p.default) for p in cleared_desc.params] == [
        ("x", "column", None),
        ("y", "value", 1),
    ]
    consumer_check.assert_awaited_once()

    entry_calls.clear()
    monkeypatch.setattr(
        library_service,
        "load_library",
        AsyncMock(return_value=FormulaLibrary()),
    )

    def add_row(_session: AsyncSession, created: DatasetFormula) -> None:
        """为新建库公式补齐主键和时间戳。Args: _session, created。"""
        created.id = FX_ID
        created.created_at = NOW
        created.updated_at = NOW

    monkeypatch.setattr(library_service.formula_crud, "add", add_row)
    created = await library_service.create_formula(
        session,
        payload=FormulaCreateIn(
            code="sum_two",
            name="求和",
            expression="{m} + {n}",
            params=[FormulaParamIn(name="m"), FormulaParamIn(name="n")],
        ),
    )
    assert entry_calls == []
    assert created.signature == "@sum_two(m, n)"

    preset_row = _formula_row(
        code="preset_ratio",
        expression="{a} + {b}",
        description="改过的说明",
        is_builtin=True,
    )
    preset_entry = FxEntry(
        code="preset_ratio",
        name="预设比值",
        category="energy",
        expression="{a} / {b}",
        params=real_entry_of(preset_row).params,
        description="出厂说明",
        is_enabled=True,
    )
    monkeypatch.setattr(
        library_service.formula_crud, "get", AsyncMock(return_value=preset_row)
    )
    monkeypatch.setattr(
        library_service, "builtin_of", lambda _code: preset_entry
    )
    entry_calls.clear()
    restored = await library_service.restore_formula(session, formula_id=FX_ID)
    assert entry_calls == []
    assert restored.expression == "{a} / {b}"
    assert restored.description == "出厂说明"
    assert restored.signature == "@preset_ratio(a, b)"


async def test_column_service_typed_merge_preserves_orm_narrowing_and_nulls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证列更新直接读取强类型入参、区分缺省与显式置空并保留 ORM 类型收敛。

    Args: monkeypatch。
    """
    point_col = _column(source="point", node_key=f"{SOURCE_ID}:p1", agg="max")
    assert column_service._merged_binding(
        point_col, ColumnUpdateIn(name="改名")
    ) == ("point", f"{SOURCE_ID}:p1")
    assert column_service._merged_binding(
        point_col, ColumnUpdateIn(source="manual", node_key=None)
    ) == ("manual", None)

    formula_col = _column(source="formula", node_key=None, formula="a + b")
    draft_kept = column_service._merged_draft(
        formula_col, ColumnUpdateIn(name="新公式列"), "formula"
    )
    assert (draft_kept.name, draft_kept.formula) == ("新公式列", "a + b")
    draft_cleared = column_service._merged_draft(
        formula_col, ColumnUpdateIn(source="manual", formula=None), "manual"
    )
    assert (draft_cleared.name, draft_cleared.formula) == ("温度", None)

    session = _fake_session()
    table = _table()
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        column_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        column_service, "require_column", AsyncMock(return_value=point_col)
    )
    monkeypatch.setattr(column_service, "lock_point_references", AsyncMock())
    agg_check = AsyncMock()
    monkeypatch.setattr(column_service, "check_point_aggregate", agg_check)

    renamed = await column_service.update_column(
        session,
        table_id=TABLE_ID,
        column_id=COL_ID,
        payload=ColumnUpdateIn(name="环境温度"),
    )
    assert renamed.name == "环境温度"
    assert renamed.source == "point"
    assert renamed.agg == "max"
    agg_check.assert_not_awaited()

    switched = await column_service.update_column(
        session,
        table_id=TABLE_ID,
        column_id=COL_ID,
        payload=ColumnUpdateIn(source="manual", node_key=None, agg="min"),
    )
    assert switched.source == "manual"
    assert switched.node_key is None
    assert switched.agg == "min"
    agg_check.assert_awaited_once()


async def test_start_backfill_and_start_recompute_direct_validate_json_parity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证启动回填与重算直接校验状态对象并与 to_payload 输出逐字段一致。

    Args: monkeypatch。
    """
    table = _table(collect_mode="aggregate")
    session = _fake_session()

    class _JobsStub:
        """记录任务抢锁与状态写入的最小替身。"""

        def __init__(self) -> None:
            """初始化状态存储列表。"""
            self.written: list[Any] = []

        async def claim(self, _table_id: uuid.UUID, _token: str) -> bool:
            """模拟抢锁成功。Args: _table_id, _token。"""
            return True

        async def clear_cancel(self, _table_id: uuid.UUID) -> None:
            """模拟清除取消标志。Args: _table_id。"""

        async def write(self, state: Any, *, at: datetime) -> None:
            """记录写入的状态对象。Args: state, at。"""
            state.updated_at = at
            self.written.append(state)

        async def release(self, _table_id: uuid.UUID, _token: str) -> None:
            """模拟释放锁。Args: _table_id, _token。"""

    backfill_jobs = _JobsStub()
    backfill_runner = SimpleNamespace(
        settings=build_settings(),
        jobs=cast("BackfillJobs", backfill_jobs),
        launch=MagicMock(),
    )
    plan = BackfillPlan(
        first=datetime(2026, 8, 25, 8, 0, tzinfo=UTC),
        last=datetime(2026, 8, 25, 9, 0, tzinfo=UTC),
        interval=timedelta(hours=1),
        timezone="Asia/Shanghai",
        total_buckets=2,
        is_clamped=False,
        notes=("测试说明",),
    )
    monkeypatch.setattr(
        backfill_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        backfill_service,
        "_knobs_of",
        AsyncMock(
            return_value=backfill_service._Knobs(
                limits=PlanLimits(
                    timezone="Asia/Shanghai",
                    retention_days=30,
                    recompute_tail_buckets=2,
                ),
                batch_timeout_s=10.0,
            )
        ),
    )
    monkeypatch.setattr(
        backfill_service, "plan_backfill", MagicMock(return_value=plan)
    )
    monkeypatch.setattr(backfill_service, "utcnow", lambda: NOW)

    bf_out = await backfill_service.start_backfill(
        session,
        cast("backfill_service.BackfillRunner", backfill_runner),
        table_id=TABLE_ID,
        payload=BackfillStartIn(
            since=datetime(2026, 8, 25, 16, 0, tzinfo=SHANGHAI),
            until=datetime(2026, 8, 25, 17, 0, tzinfo=SHANGHAI),
        ),
    )
    bf_state = cast("BackfillJobState", backfill_jobs.written[0])
    assert bf_out.model_dump(mode="json") == BackfillJobOut.model_validate(
        bf_state.to_payload()
    ).model_dump(mode="json")
    assert bf_out.model_dump(mode="json")["started_at"] == (
        "2026-08-25T10:00:00.123Z"
    )

    recompute_jobs = _JobsStub()
    recompute_runner = SimpleNamespace(
        instance="node-1",
        jobs=cast("BackfillJobs", recompute_jobs),
        launch=MagicMock(),
    )
    monkeypatch.setattr(
        recompute_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(recompute_service, "utcnow", lambda: NOW)

    naive_until = datetime(2026, 8, 25, 9, 0, tzinfo=UTC).replace(tzinfo=None)
    rc_payload = RecomputeIn(
        since=datetime(2026, 8, 25, 16, 0, tzinfo=SHANGHAI),
        until=naive_until,
    )
    rc_out = await recompute_service.start_recompute(
        session,
        cast("RecomputeRunner", recompute_runner),
        table_id=TABLE_ID,
        payload=rc_payload,
    )
    rc_state = cast("RecomputeJobState", recompute_jobs.written[0])
    assert rc_state.since == datetime(2026, 8, 25, 8, 0, tzinfo=UTC)
    assert rc_state.until == datetime(2026, 8, 25, 9, 0, tzinfo=UTC)
    assert rc_out.model_dump(mode="json") == RecomputeJobOut.model_validate(
        rc_state.to_payload()
    ).model_dump(mode="json")


async def test_record_write_uses_utc_validated_timestamps_directly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证单行录入与更新直接使用 Utc 归一化时间戳并保留毫秒定位不变守卫。

    Args: monkeypatch。
    """
    session = _fake_session()
    table = _table()
    columns = [_column(key="v", source="manual", node_key=None)]
    scope = ComputeScope(
        plan=build_plan({}, {"v"}),
        table_ids={},
        timezone=UTC,
    )
    writer = RecordWriter(
        dirty=DatasetDirtyLog(FakeSetSink()),
        timezone=UTC,
        actor=Actor(user_id="u1", name="操作员"),
    )
    monkeypatch.setattr(record_write, "mark_dirty", MagicMock())
    monkeypatch.setattr(
        RecordWriter,
        "prepare",
        AsyncMock(return_value=(table, columns, scope)),
    )
    monkeypatch.setattr(
        record_write, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(record_write, "utcnow", lambda: NOW)
    inserted: list[DatasetRecord] = []

    async def capture_insert(
        _session: AsyncSession, record: DatasetRecord
    ) -> None:
        """捕获写入的新数据行并补充时间字段。Args: _session, record。"""
        record.created_at = NOW
        record.updated_at = NOW
        inserted.append(record)

    monkeypatch.setattr(record_write.record_crud, "insert_one", capture_insert)
    monkeypatch.setattr(record_write.record_crud, "save_one", AsyncMock())
    monkeypatch.setattr(record_write.record_crud, "delete_one", AsyncMock())

    created_default = await record_write.create_record(
        session,
        writer,
        table_id=TABLE_ID,
        payload=RecordCreateIn(values={"v": 1}),
    )
    assert created_default.record.ts == NOW

    created_offset = await record_write.create_record(
        session,
        writer,
        table_id=TABLE_ID,
        payload=RecordCreateIn(
            ts=datetime(2026, 8, 25, 18, 0, tzinfo=SHANGHAI),
            values={"v": 2},
        ),
    )
    assert created_offset.record.ts == datetime(2026, 8, 25, 10, 0, tzinfo=UTC)

    existing = DatasetRecord(
        table_id=TABLE_ID,
        ts=datetime(2026, 8, 25, 10, 0, 0, 123456, tzinfo=UTC),
        row_id=ROW_ID,
        values_json={"v": 2},
        overrides_json=None,
        computed_json={},
        source="manual",
        created_at=NOW,
        updated_at=NOW,
    )
    monkeypatch.setattr(
        record_write, "require_record", AsyncMock(return_value=existing)
    )
    kept_ms = await record_write.update_record(
        session,
        writer,
        locator=RecordLocator(
            table_id=TABLE_ID,
            row_id=ROW_ID,
            ts=datetime(2026, 8, 25, 10, 0, 0, 123000, tzinfo=UTC),
            is_legacy=True,
        ),
        payload=RecordUpdateIn(
            ts=datetime(2026, 8, 25, 10, 0, 0, 123000, tzinfo=UTC),
            values={"v": 3},
        ),
    )
    assert kept_ms.record.ts == existing.ts

    moved_ts = datetime(2026, 8, 25, 19, 0, tzinfo=SHANGHAI)
    monkeypatch.setattr(
        record_write, "record_store_of", lambda _session: object()
    )
    moved = await record_write.update_record(
        session,
        writer,
        locator=RecordLocator(
            table_id=TABLE_ID,
            row_id=ROW_ID,
            ts=existing.ts,
            is_legacy=False,
        ),
        payload=RecordUpdateIn(ts=moved_ts, values={"v": 4}),
    )
    assert moved.record.ts == datetime(2026, 8, 25, 11, 0, tzinfo=UTC)


async def test_record_read_single_dedup_and_preserves_raw_values_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证批量读取单次去重、直调保留去重，并保留 raw_values 缺省回退。

    Args: monkeypatch。
    """
    session = _fake_session()
    seen_codes: list[list[str]] = []
    table = _table(code="dup_tbl")

    async def fake_get_by_codes(
        _session: AsyncSession, codes: list[str]
    ) -> list[DatasetTable]:
        """记录传入编码列表并返回匹配台账。Args: _session, codes。"""
        seen_codes.append(list(codes))
        return [table] if "dup_tbl" in codes else []

    monkeypatch.setattr(
        record_read.table_crud, "get_by_codes", fake_get_by_codes
    )
    monkeypatch.setattr(
        record_read.column_crud, "list_by_tables", AsyncMock(return_value=[])
    )
    monkeypatch.setattr(
        record_read.record_crud,
        "latest_by_tables",
        AsyncMock(return_value={}),
    )

    empty = await record_read.read_batch_latest_by_codes(session, codes=[])
    assert empty.items == []
    assert seen_codes == []

    direct = await record_read.read_latest_by_codes(
        session, codes=["dup_tbl", "dup_tbl"]
    )
    assert list(direct) == ["dup_tbl"]
    assert seen_codes == [["dup_tbl"]]

    seen_codes.clear()
    monkeypatch.setattr(
        record_read,
        "read_latest_by_codes",
        AsyncMock(
            side_effect=AssertionError("批量读取应走私有单次去重查询入口")
        ),
    )
    batch = await record_read.read_batch_latest_by_codes(
        session, codes=["dup_tbl", "dup_tbl", "missing"]
    )
    assert seen_codes == [["dup_tbl", "missing"]]
    assert [(item.code, item.is_missing) for item in batch.items] == [
        ("dup_tbl", False),
        ("missing", True),
    ]

    omitted = LatestByCode(
        ts=NOW,
        values={"temp": 25.5},
        collect_mode="manual",
        collect_interval_ms=3_600_000,
        is_enabled=True,
    )
    cached = record_read._cached_from_latest(omitted)
    assert cached.raw_values == {"temp": 25.5}
    assert cached.computed == {}

    monkeypatch.setattr(
        record_read,
        "_read_latest_by_unique_codes",
        AsyncMock(return_value={"fallback_tbl": omitted}),
    )
    fallback_out = await record_read.read_batch_latest_by_codes(
        session, codes=["fallback_tbl"]
    )
    assert fallback_out.items[0].values == {"temp": 25.5}
    assert fallback_out.items[0].computed == {}


@pytest.mark.parametrize(
    "error",
    [ValueError("out of range"), OverflowError("date overflow")],
    ids=["value-error", "overflow-error"],
)
def test_plan_backfill_propagates_span_range_errors_as_invalid(
    monkeypatch: pytest.MonkeyPatch, error: Exception
) -> None:
    """验证移除内层捕获后外层仍将范围溢出转为 DatasetBackfillInvalid。

    Args: monkeypatch, error。
    """
    table = _table(collect_mode="aggregate")
    limits = PlanLimits(
        timezone="Asia/Shanghai",
        retention_days=30,
        recompute_tail_buckets=2,
    )
    monkeypatch.setattr(
        backfill_plan.BucketGrid,
        "identities_for_span",
        MagicMock(side_effect=error),
    )
    with pytest.raises(
        DatasetBackfillInvalid, match="所选时间超出可计算的桶范围"
    ) as exc_info:
        backfill_plan.plan_backfill(
            table,
            since=datetime(2026, 8, 24, 0, 0, tzinfo=UTC),
            until=datetime(2026, 8, 25, 0, 0, tzinfo=UTC),
            now=NOW,
            limits=limits,
        )
    assert exc_info.value.__cause__ is error
