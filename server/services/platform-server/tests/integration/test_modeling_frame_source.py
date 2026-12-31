"""建模取数保留未来计划，完整历史桶受本轮观测截止约束。"""

import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from integration.dataset_helpers import create_column, create_table
from lib.utils.ids import uuid7
from platform_server.apps.dataset.models import DatasetRecord
from platform_server.apps.modeling.operators import Frame, registry
from platform_server.apps.modeling.services.frame_source import (
    SourceRequest,
    load_frame,
)
from platform_server.apps.modeling.services.preview import summarize

pytestmark = pytest.mark.requires_postgres
START = datetime(2026, 10, 17, 16, tzinfo=UTC)  # 测试起始时间
READ_AT = datetime(2026, 10, 19, 4, tzinfo=UTC)  # 测试观测截止时间
UNTIL = START + timedelta(days=3)  # 测试取数结束时间


async def seed_days(client: httpx.AsyncClient, session: AsyncSession) -> str:
    """创建包含连续三日数据的测试台账表。Args: client, session。"""
    table = await create_table(client, code="daily_cutoff", name="每日输入")
    await create_column(client, str(table["id"]), key="value", name="数值")
    for day, value in enumerate((30, 12, 100)):
        session.add(
            DatasetRecord(
                table_id=uuid.UUID(str(table["id"])),
                row_id=uuid7(),
                ts=START + timedelta(days=day),
                values_json={"value": value},
                source="manual",
            )
        )
    await session.commit()
    return str(table["code"])


@pytest.mark.parametrize(
    ("read_at", "expected"),
    [(READ_AT, ((30.0,),)), (START + timedelta(days=2), ((30.0,), (12.0,)))],
    ids=["unfinished-day", "exact-boundary"],
)
async def test_complete_days_stop_at_read_time_without_dropping_future_inputs(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    read_at: datetime,
    expected: tuple[tuple[float, ...], ...],
) -> None:
    """验证完整历史桶受观测截止约束且保留未来计划输入。

    Args: app_client, db_session, read_at, expected。
    """
    code = await seed_days(app_client, db_session)
    frame = await load_frame(
        db_session,
        request=SourceRequest(
            table_code=code,
            columns=("value",),
            since=START.isoformat(),
            until=UNTIL.isoformat(),
            row_source="manual",
            row_limit=100,
        ),
        now=read_at,
    )
    assert frame.rows == ((30.0,), (12.0,), (100.0,))
    assert frame.provenance.until == UNTIL
    assert (
        summarize(frame)["provenance"]["observed_until"] == read_at.isoformat()
    )
    operator, _ = registry.build(
        "resample",
        {"bucket": "1d", "agg": "sum", "should_keep_complete_buckets": True},
    )
    operator.bind_runtime(tz_offset_minutes=480, split_plan=None)
    result = operator.run({"frame": frame})["frame"]
    assert isinstance(result, Frame)
    assert result.rows == expected


async def test_ledger_preserves_legacy_false_and_counts_invalid_boolean_cells(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证布尔列取数兼容历史假值并统计非法单元格数量。

    Args: app_client, db_session。
    """
    saved = await create_table(
        app_client, code="boolean_source", name="启停数据"
    )
    table_id = str(saved["id"])
    await create_column(
        app_client, table_id, key="running", name="是否运行", data_type="bool"
    )
    values = (False, " FaLsE ", "否", "on", 0, 2, "意外状态", None)
    for minute, value in enumerate(values):
        db_session.add(
            DatasetRecord(
                table_id=uuid.UUID(table_id),
                row_id=uuid7(),
                ts=START + timedelta(minutes=minute),
                values_json={"running": value},
                source="manual",
            )
        )
    await db_session.commit()

    frame = await load_frame(
        db_session,
        request=SourceRequest(
            table_code=str(saved["code"]),
            columns=("running",),
            since=START.isoformat(),
            until=UNTIL.isoformat(),
            row_source="manual",
            row_limit=100,
        ),
        now=READ_AT,
    )

    assert frame.rows == (
        (False,),
        (False,),
        (False,),
        (True,),
        (False,),
        (True,),
        (None,),
        (None,),
    )
    assert frame.column_of("running").coerce_failed == 1
