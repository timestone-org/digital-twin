"""验证台账公式解析缓存、校验剪枝、库公式依赖复用与列编译边界。"""

import ast
import uuid
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.errors import DatasetFormulaInvalid
from platform_server.apps.dataset.formula import (
    EvalContext,
    ExternalKey,
    FormulaError,
    FormulaLibrary,
    FxEntry,
    FxParam,
    WindowSpec,
    evaluate,
    parse_formula,
    to_notation,
)
from platform_server.apps.dataset.formula import evaluator as formula_evaluator
from platform_server.apps.dataset.formula import notation as formula_notation
from platform_server.apps.dataset.models import (
    DatasetColumn,
    DatasetFormula,
    DatasetTable,
)
from platform_server.apps.dataset.schemas import (
    ColumnCreateIn,
    ColumnUpdateIn,
    FormulaUpdateIn,
    FormulaValidateIn,
)
from platform_server.apps.dataset.services import (
    column_service,
    formula_service,
    formula_usage,
    library_service,
)

TABLE_ID = uuid.UUID("0192f0c0-0000-7000-8000-00000000c101")  # 测试台账标识
COL_ID_A = uuid.UUID("0192f0c0-0000-7000-8000-00000000c102")  # 测试列甲标识
COL_ID_B = uuid.UUID("0192f0c0-0000-7000-8000-00000000c103")  # 测试列乙标识
COL_ID_C = uuid.UUID("0192f0c0-0000-7000-8000-00000000c104")  # 测试列丙标识
FX_ID = uuid.UUID("0192f0c0-0000-7000-8000-00000000c105")  # 测试库公式标识
NOW = datetime(2026, 8, 24, 0, 0, tzinfo=UTC)  # 测试固定时间戳


def _table(code: str = "shift", name: str = "班次") -> DatasetTable:
    """构造测试用台账模型。Args: code, name。"""
    return DatasetTable(
        id=TABLE_ID,
        code=code,
        name=name,
        collect_mode="manual",
        is_enabled=True,
        created_at=NOW,
        updated_at=NOW,
    )


def _column(
    key: str,
    *,
    column_id: uuid.UUID | None = None,
    source: str = "manual",
    formula: str | None = None,
    order_index: int = 0,
    formula_deps: dict[str, Any] | None = None,
) -> DatasetColumn:
    """构造测试用台账列模型。

    Args: key, column_id, source, formula, order_index, formula_deps。
    """
    return DatasetColumn(
        id=column_id or uuid.uuid4(),
        table_id=TABLE_ID,
        key=key,
        name=key,
        unit=None,
        decimals=None,
        data_type="number",
        source=source,
        agg="avg",
        node_key=None,
        formula=formula,
        formula_deps=formula_deps,
        order_index=order_index,
        is_required=False,
        default_value=None,
        created_at=NOW,
        updated_at=NOW,
    )


def _formula_row(
    code: str,
    expression: str,
    *,
    is_builtin: bool = False,
    is_enabled: bool = True,
) -> DatasetFormula:
    """构造测试用库公式模型。Args: code, expression, is_builtin, is_enabled。"""
    return DatasetFormula(
        id=FX_ID,
        code=code,
        name=code,
        category="custom",
        expression=expression,
        params_json=[{"name": "x", "kind": "column"}],
        description=None,
        is_builtin=is_builtin,
        is_enabled=is_enabled,
        created_at=NOW,
        updated_at=NOW,
    )


def _fake_session() -> AsyncSession:
    """构造测试用异步数据库会话桩。"""
    session = MagicMock(spec=AsyncSession)
    session.flush = AsyncMock()
    session.delete = AsyncMock()
    return cast("AsyncSession", session)


async def test_parse_against_skips_library_and_all_codes_for_local_formula(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证本地无宏草稿既不因其他列加载公式库，也不扫描台账编码。

    Args: monkeypatch。
    """
    load_library = AsyncMock(
        side_effect=AssertionError("不应为未调用库公式的草稿加载公式库")
    )
    all_codes = AsyncMock(
        side_effect=AssertionError("不应为无跨表引用的草稿扫描台账编码")
    )
    monkeypatch.setattr(
        "platform_server.apps.dataset.services.formula_library.load_library",
        load_library,
    )
    monkeypatch.setattr(formula_service.table_crud, "all_codes", all_codes)
    columns = [
        _column("x", source="manual"),
        _column("other_fx", source="formula", formula="@double({x})"),
    ]
    payload = FormulaValidateIn(formula="{x} * 2", column_key="doubled")

    parsed = await formula_service._parse_against(
        _fake_session(), columns, payload
    )

    assert parsed.deps.same_row == {"x"}
    load_library.assert_not_awaited()
    all_codes.assert_not_awaited()


async def test_parse_against_loads_library_and_checks_external_tables_on_demand(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证草稿使用库公式或跨表引用时按需加载公式库与校验外部台账。

    Args: monkeypatch。
    """
    library = FormulaLibrary.of(
        [
            FxEntry(
                code="double",
                name="翻倍",
                expression="{x} * 2",
                params=(FxParam(name="x"),),
            )
        ]
    )
    load_library = AsyncMock(return_value=library)
    all_codes = AsyncMock(return_value=frozenset({"plant"}))
    monkeypatch.setattr(
        "platform_server.apps.dataset.services.formula_library.load_library",
        load_library,
    )
    monkeypatch.setattr(formula_service.table_crud, "all_codes", all_codes)
    columns = [_column("x", source="manual")]

    macro_parsed = await formula_service._parse_against(
        _fake_session(), columns, FormulaValidateIn(formula="@double({x})")
    )
    assert macro_parsed.used_fx == frozenset({"double"})
    load_library.assert_awaited_once()
    all_codes.assert_not_awaited()

    ext_parsed = await formula_service._parse_against(
        _fake_session(),
        columns,
        FormulaValidateIn(formula="{plant.output} + {x}"),
    )
    assert ext_parsed.deps.external_table_codes == {"plant"}
    all_codes.assert_awaited_once()

    with pytest.raises(FormulaError, match="ghost"):
        await formula_service._parse_against(
            _fake_session(),
            columns,
            FormulaValidateIn(formula="{ghost.output} + {x}"),
        )


async def test_find_usages_reuses_provided_dependents_without_recomputing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证传入预计算依赖标识时不再重复加载公式库或执行图遍历。

    Args: monkeypatch。
    """
    table = _table()
    direct_col = _column(
        "direct", source="formula", formula="@base_fx({x})", order_index=0
    )
    indirect_col = _column(
        "indirect", source="formula", formula="@child_fx({x})", order_index=1
    )
    unrelated_col = _column(
        "plain", source="formula", formula="{x} + 1", order_index=2
    )
    execute_result = MagicMock()
    execute_result.tuples.return_value = [
        (direct_col, table),
        (indirect_col, table),
        (unrelated_col, table),
    ]
    session = _fake_session()
    session.execute = AsyncMock(return_value=execute_result)
    monkeypatch.setattr(
        formula_usage,
        "dependent_codes",
        MagicMock(side_effect=AssertionError("不应重复计算依赖公式")),
    )
    monkeypatch.setattr(
        formula_usage,
        "load_library",
        AsyncMock(side_effect=AssertionError("不应重复加载公式库")),
    )

    usages = await formula_usage.find_usages(
        session, "base_fx", dependents=["child_fx"]
    )

    assert [(item.column_key, item.is_direct) for item in usages] == [
        ("direct", True),
        ("indirect", False),
    ]


async def test_find_usages_computes_dependents_when_argument_is_omitted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证未传入依赖列表时保持加载公式库并追踪间接调用的兼容行为。

    Args: monkeypatch。
    """
    table = _table()
    indirect_col = _column("indirect", source="formula", formula="@child({x})")
    execute_result = MagicMock()
    execute_result.tuples.return_value = [(indirect_col, table)]
    session = _fake_session()
    session.execute = AsyncMock(return_value=execute_result)
    library = FormulaLibrary.of(
        [
            FxEntry(
                code="base",
                name="基础",
                expression="{x} + 1",
                params=(FxParam(name="x"),),
            ),
            FxEntry(
                code="child",
                name="派生",
                expression="@base({x}) * 2",
                params=(FxParam(name="x"),),
            ),
        ]
    )
    monkeypatch.setattr(
        formula_usage, "load_library", AsyncMock(return_value=library)
    )

    usages = await formula_usage.find_usages(session, "base")

    assert [(item.column_key, item.is_direct) for item in usages] == [
        ("indirect", False)
    ]


async def test_library_write_services_compute_dependent_codes_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证更新、删除与恢复库公式各仅执行一次依赖图扫描。

    Args: monkeypatch。
    """
    preset_entry = FxEntry(
        code="preset_fx",
        name="预设公式",
        expression="{x} * 2",
        params=(FxParam(name="x"),),
        category="custom",
    )
    library = FormulaLibrary.of(
        [
            preset_entry,
            FxEntry(
                code="custom_fx",
                name="自定义",
                expression="{x} + 1",
                params=(FxParam(name="x"),),
            ),
        ]
    )
    execute_result = MagicMock()
    execute_result.tuples.return_value = []
    session = _fake_session()
    session.execute = AsyncMock(return_value=execute_result)

    real_dependents = formula_usage.dependent_codes
    library_calls = 0

    def spy_dependents(code: str, snapshot: FormulaLibrary) -> list[str]:
        """统计库服务层对依赖扫描的调用次数。Args: code, snapshot。"""
        nonlocal library_calls
        library_calls += 1
        return real_dependents(code, snapshot)

    monkeypatch.setattr(
        library_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        library_service, "load_library", AsyncMock(return_value=library)
    )
    monkeypatch.setattr(library_service, "dependent_codes", spy_dependents)
    monkeypatch.setattr(
        formula_usage,
        "dependent_codes",
        MagicMock(side_effect=AssertionError("find_usages 不应重复扫描依赖")),
    )
    check_consumers = AsyncMock()
    monkeypatch.setattr(library_service, "check_consumers", check_consumers)

    custom_row = _formula_row("custom_fx", "{x} + 1")
    monkeypatch.setattr(
        library_service,
        "require_formula",
        AsyncMock(return_value=custom_row),
    )
    await library_service.update_formula(
        session,
        formula_id=FX_ID,
        payload=FormulaUpdateIn(expression="{x} + 2"),
    )
    assert library_calls == 1

    await library_service.delete_formula(session, formula_id=FX_ID)
    assert library_calls == 2

    preset_row = _formula_row("preset_fx", "{x} * 3", is_builtin=True)
    monkeypatch.setattr(
        library_service,
        "require_formula",
        AsyncMock(return_value=preset_row),
    )
    monkeypatch.setattr(
        library_service, "builtin_of", lambda _code: preset_entry
    )
    await library_service.restore_formula(session, formula_id=FX_ID)
    assert library_calls == 3
    assert check_consumers.await_count == 2


def test_parse_formula_caches_window_specs_for_evaluator_and_notation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证解析阶段缓存时间窗规格且求值与记号渲染优先走缓存并在缺省时回退。

    Args: monkeypatch。
    """
    source = (
        "SUM_OVER({x}, ' 1小时 ') + SUM_COMPLETE_OVER({x}, 'today', 300) "
        "+ SUM_ALL({x})"
    )
    parsed = parse_formula(source, {"x"})

    assert parsed.window_specs == {
        ("SUM_OVER", " 1小时 ", None): WindowSpec(amount=1, unit="h"),
        ("SUM_COMPLETE_OVER", "today", 300): WindowSpec(
            amount=1, unit="today", step_s=300
        ),
    }

    externals: dict[ExternalKey, object] = {
        ("win", "SUM_OVER", "x", "1h"): 10.0,
        ("win", "SUM_COMPLETE_OVER", "x", "today@300s"): 25.0,
        ("all", "SUM_ALL", "x"): 5.0,
    }
    with monkeypatch.context() as scoped:
        scoped.setattr(
            formula_evaluator,
            "parse_window",
            MagicMock(side_effect=AssertionError("求值命中缓存不应重解析")),
        )
        scoped.setattr(
            formula_evaluator,
            "parse_complete_window",
            MagicMock(side_effect=AssertionError("求值命中缓存不应重解析")),
        )
        scoped.setattr(
            formula_notation,
            "parse_window",
            MagicMock(side_effect=AssertionError("渲染命中缓存不应重解析")),
        )
        scoped.setattr(
            formula_notation,
            "parse_complete_window",
            MagicMock(side_effect=AssertionError("渲染命中缓存不应重解析")),
        )
        cached_value = evaluate(parsed, EvalContext(externals=externals))
        cached_notation = to_notation(parsed)

    assert cached_value == 40.0

    uncached = replace(parsed, window_specs={})
    assert evaluate(uncached, EvalContext(externals=externals)) == 40.0
    assert to_notation(uncached) == cached_notation

    call_node = ast.parse("SUM_OVER(x, '1h')", mode="eval").body
    assert isinstance(call_node, ast.Call)
    assert formula_notation._window_of("SUM_OVER", call_node) == WindowSpec(
        amount=1, unit="h"
    )


async def test_create_column_skips_compile_without_formula_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证表内无公式列且创建非公式列时跳过整表编译。Args: monkeypatch。"""
    table = _table()
    existing = [
        _column("a", column_id=COL_ID_A, source="manual", order_index=0),
        _column("empty_fx", source="formula", formula=None, order_index=1),
    ]
    compile_mock = AsyncMock(
        side_effect=AssertionError("无公式列且创建非公式列时不应编译")
    )
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        column_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        column_service.column_crud,
        "list_by_table",
        AsyncMock(return_value=existing),
    )
    monkeypatch.setattr(column_service, "compile_for_save", compile_mock)
    monkeypatch.setattr(column_service, "check_point_aggregate", AsyncMock())
    monkeypatch.setattr(column_service.column_crud, "add", MagicMock())
    monkeypatch.setattr(column_service, "flush_unique", AsyncMock())

    def fill_timestamps(_session: AsyncSession, column: DatasetColumn) -> None:
        """为新列对象补全主键与时间戳。Args: _session, column。"""
        column.id = COL_ID_B
        column.created_at = NOW
        column.updated_at = NOW

    monkeypatch.setattr(column_service.column_crud, "add", fill_timestamps)

    created = await column_service.create_column(
        _fake_session(),
        table_id=TABLE_ID,
        payload=ColumnCreateIn(key="b", name="列乙"),
    )

    assert created.key == "b"
    assert created.formula_deps is None
    assert created.order_index == 2
    compile_mock.assert_not_awaited()


async def test_create_column_keeps_compile_guardrail_when_formula_columns_exist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证表内已存在公式列时新建非公式列仍保留编译以拦截隐藏成环。

    Args: monkeypatch。
    """
    table = _table()
    existing = [
        _column(
            "a",
            column_id=COL_ID_A,
            source="formula",
            formula="{b} + {c}",
            order_index=0,
        ),
        _column(
            "c",
            column_id=COL_ID_C,
            source="formula",
            formula="{a} + 1",
            order_index=1,
        ),
    ]
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        column_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        column_service.column_crud,
        "list_by_table",
        AsyncMock(return_value=existing),
    )
    monkeypatch.setattr(
        "platform_server.apps.dataset.services.formula_compile.table_crud.all_codes",
        AsyncMock(return_value=frozenset()),
    )

    with pytest.raises(DatasetFormulaInvalid, match="循环"):
        await column_service.create_column(
            _fake_session(),
            table_id=TABLE_ID,
            payload=ColumnCreateIn(key="b", name="恢复手动列", source="manual"),
        )


async def test_update_column_skips_compile_non_formula_keeps_formula(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证非公式列更新跳过编译，而公式列元数据编辑仍保留编译拦截破损公式。

    Args: monkeypatch。
    """
    table = _table()
    manual_col = _column(
        "m",
        column_id=COL_ID_A,
        source="formula",
        formula="{x} * 2",
        formula_deps={"same_row": ["x"]},
    )
    broken_formula_col = _column(
        "broken",
        column_id=COL_ID_B,
        source="formula",
        formula="{deleted_col} * 2",
        formula_deps={"same_row": ["deleted_col"]},
    )
    list_by_table = AsyncMock(return_value=[broken_formula_col])
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        column_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        column_service.column_crud, "list_by_table", list_by_table
    )
    monkeypatch.setattr(column_service, "check_point_aggregate", AsyncMock())

    compile_spy = AsyncMock(
        side_effect=AssertionError("非公式列更新不应调用整表编译")
    )
    monkeypatch.setattr(column_service, "compile_for_save", compile_spy)
    monkeypatch.setattr(
        column_service,
        "require_column",
        AsyncMock(return_value=manual_col),
    )

    updated = await column_service.update_column(
        _fake_session(),
        table_id=TABLE_ID,
        column_id=COL_ID_A,
        payload=ColumnUpdateIn(source="manual", formula=None),
    )

    assert updated.source == "manual"
    assert updated.formula_deps is None
    compile_spy.assert_not_awaited()
    list_by_table.assert_not_awaited()

    monkeypatch.undo()
    monkeypatch.setattr(
        column_service.formula_crud, "lock_definitions", AsyncMock()
    )
    monkeypatch.setattr(
        column_service, "require_table", AsyncMock(return_value=table)
    )
    monkeypatch.setattr(
        column_service,
        "require_column",
        AsyncMock(return_value=broken_formula_col),
    )
    monkeypatch.setattr(
        column_service.column_crud,
        "list_by_table",
        AsyncMock(return_value=[broken_formula_col]),
    )
    monkeypatch.setattr(
        "platform_server.apps.dataset.services.formula_compile.table_crud.all_codes",
        AsyncMock(return_value=frozenset()),
    )

    with pytest.raises(DatasetFormulaInvalid, match="deleted_col"):
        await column_service.update_column(
            _fake_session(),
            table_id=TABLE_ID,
            column_id=COL_ID_B,
            payload=ColumnUpdateIn(unit="kWh"),
        )
