"""API 出稿的事务边界、必要数据失败与不可变映射快照。"""

import logging
import uuid
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.report.test_api_binding import api_snapshot, api_template
from unit.wiring_fakes import build_settings

from lib.crypto import SecretCipher
from platform_server.apps.report.errors import (
    ReportApiReadFailed,
    ReportInvalid,
)
from platform_server.apps.report.models import ReportRender
from platform_server.apps.report.schemas.api_source import ReportApiConnection
from platform_server.apps.report.schemas.document import MetricDef
from platform_server.apps.report.services import worker
from platform_server.apps.report.services.word_task import WordTaskResult
from platform_server.apps.report.services.worker import (
    ReportWorker,
    WorkerOptions,
)

# 测试追踪标识
TRACE = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01"


class Sessions:
    """记录活跃会话计数的异步会话提供器桩。"""

    def __init__(self):
        """初始化会话活跃计数。"""
        self.active = 0

    @asynccontextmanager
    async def session(self):
        """提供异步数据库会话并维护活跃计数。"""
        self.active += 1
        try:
            async with AsyncSession() as session:
                yield session
        finally:
            self.active -= 1


def assemble_worker(monkeypatch):
    """组装带替代依赖的出稿消费者及测试夹具。

    Args: monkeypatch。
    """
    body = api_template(
        metrics=[
            MetricDef(name="总量", table="api:energy", key="value", agg="sum")
        ]
    )
    row = ReportRender(
        id=uuid.uuid4(),
        kind="render",
        object_key=None,
        created_by="author",
        snapshot_json=body.model_dump(mode="json"),
        period="2026-09",
        timezone="UTC",
    )
    monkeypatch.setattr(worker.renders, "claim", AsyncMock(return_value=row))
    completed = AsyncMock(return_value=True)
    monkeypatch.setattr(worker.renders, "finish", completed)
    sessions = Sessions()
    store = SimpleNamespace(put_bytes=AsyncMock())
    pool = SimpleNamespace(
        run=AsyncMock(
            return_value=WordTaskResult(payload=b"document", warnings=())
        )
    )
    options = WorkerOptions(
        database=sessions,
        stream=SimpleNamespace(),
        store=store,
        consumer="test",
    )
    return ReportWorker(options, pool), row, sessions, pool, completed


async def test_worker_queries_outside_transactions_and_saves_mapped_snapshot(
    monkeypatch,
):
    """验证消费者在事务外取数并保存脱敏映射快照。

    Args: monkeypatch。
    """
    consumer, row, sessions, pool, completed = assemble_worker(monkeypatch)

    async def fetch(*_arguments):
        """断言无活跃事务后返回测试快照数据。

        Args: _arguments。
        """
        assert sessions.active == 0
        return api_snapshot()

    reader = AsyncMock(side_effect=fetch)
    monkeypatch.setattr(worker, "fetch_api_sources", reader)
    assert await consumer.execute(row.id)
    reader.assert_awaited_once()
    task = pool.run.await_args.args[0]
    assert task.preview.metrics[0].value == "0.3"
    changes = completed.await_args.args[2]
    assert changes["status"] == "succeeded"
    saved = changes["result_json"]
    assert saved["api_data"]["api:energy"]["rows"][0]["values"] == {
        "value": "0.1"
    }
    assert "connection" not in saved["api_data"]["api:energy"]
    assert "headers" not in str(saved)


async def test_missing_necessary_values_fail_before_word_generation(
    monkeypatch,
):
    """验证必要数据缺失时在文档生成前判定失败。

    Args: monkeypatch。
    """
    consumer, row, _sessions, pool, completed = assemble_worker(monkeypatch)
    monkeypatch.setattr(
        worker, "fetch_api_sources", AsyncMock(return_value=api_snapshot(0))
    )
    await consumer._handle(
        {
            "envelope_version": "1",
            "traceparent": TRACE,
            "render_id": str(row.id),
        }
    )
    pool.run.assert_not_awaited()
    changes = completed.await_args.args[2]
    assert changes["status"] == "failed"
    assert "数据检查未通过" in changes["error"]


async def test_a_data_check_failure_names_the_metric_and_is_not_an_error(
    monkeypatch, caplog
):
    """验证数据检查失败指明指标名称且不按系统错误记录。

    Args: monkeypatch, caplog。
    """
    consumer, row, _sessions, _pool, completed = assemble_worker(monkeypatch)
    monkeypatch.setattr(
        worker, "fetch_api_sources", AsyncMock(return_value=api_snapshot(0))
    )
    with caplog.at_level(logging.INFO):
        await consumer._handle(
            {
                "envelope_version": "1",
                "traceparent": TRACE,
                "render_id": str(row.id),
            }
        )
    changes = completed.await_args.args[2]
    assert any(item.startswith("总量：") for item in changes["warnings_json"])
    levels = {record.getMessage(): record.levelno for record in caplog.records}
    assert levels["report_generation_rejected"] == logging.WARNING
    assert "report_generation_failed" not in levels


async def test_api_read_failure_is_visible_and_does_not_generate_word(
    monkeypatch,
):
    """验证接口读取失败时错误信息可见且中止文档生成。

    Args: monkeypatch。
    """
    consumer, row, _sessions, pool, completed = assemble_worker(monkeypatch)
    monkeypatch.setattr(
        worker,
        "fetch_api_sources",
        AsyncMock(
            side_effect=ReportApiReadFailed("API 接口连接失败，请检查授权")
        ),
    )
    await consumer._handle(
        {
            "envelope_version": "1",
            "traceparent": TRACE,
            "render_id": str(row.id),
        }
    )
    pool.run.assert_not_awaited()
    assert (
        completed.await_args.args[2]["error"] == "API 接口连接失败，请检查授权"
    )


async def test_mapping_failure_propagates_from_execute(monkeypatch):
    """验证数据映射失败时异常从执行入口透传且不生成文档。

    Args: monkeypatch。
    """
    consumer, row, _sessions, pool, _completed = assemble_worker(monkeypatch)
    monkeypatch.setattr(
        worker,
        "fetch_api_sources",
        AsyncMock(side_effect=ReportInvalid("API 字段缺失")),
    )
    with pytest.raises(ReportInvalid, match="字段缺失"):
        await consumer.execute(row.id)
    pool.run.assert_not_awaited()


async def test_a_db_outage_on_the_failure_write_keeps_the_consumer(
    monkeypatch, caplog
):
    """验证失败落库时数据库故障不会崩溃消费者并记录故障事件。

    Args: monkeypatch, caplog。
    """
    consumer, row, _sessions, pool, _completed = assemble_worker(monkeypatch)
    monkeypatch.setattr(
        worker.renders, "claim", AsyncMock(side_effect=OSError("db down"))
    )
    monkeypatch.setattr(
        worker.renders, "finish", AsyncMock(side_effect=OSError("db down"))
    )
    with caplog.at_level(logging.ERROR):
        await consumer._handle(
            {
                "envelope_version": "1",
                "traceparent": TRACE,
                "render_id": str(row.id),
            }
        )
    pool.run.assert_not_awaited()
    events = [record.getMessage() for record in caplog.records]
    assert "report_failure_record_failed" in events


async def test_worker_invokes_api_fetch_even_when_template_has_no_api_sources(
    monkeypatch,
):
    """验证无 API 来源模板仍走统一取数入口。

    Args: monkeypatch。
    """
    consumer, row, _sessions, pool, _completed = assemble_worker(monkeypatch)
    row.snapshot_json = {"name": "空源月报", "granularity": "month"}
    reader = AsyncMock(return_value={})
    monkeypatch.setattr(worker, "fetch_api_sources", reader)
    assert await consumer.execute(row.id)
    reader.assert_awaited_once()
    pool.run.assert_awaited_once()


async def test_worker_resolves_db_connections_lazily_without_double_merge(
    monkeypatch,
):
    """验证 worker 仅在存在 API 来源时解析连接，且空静态连接时不重复合并。

    Args: monkeypatch。
    """
    settings = build_settings()
    cipher = SecretCipher("unit-test-secret-key-for-fernet-32b", label="test")
    db_conn = ReportApiConnection(
        code="ems", name="DB EMS", base_url="https://ems.example.com"
    )
    resolve = AsyncMock(return_value=(db_conn,))
    merge_spy = MagicMock()
    monkeypatch.setattr(
        worker.connection_service, "resolve_runtime_connections", resolve
    )
    monkeypatch.setattr(
        worker.connection_service,
        "merge_connections",
        lambda first, second: (merge_spy(first, second), (*first, *second))[1],
    )

    consumer, row, _sessions, _pool, _completed = assemble_worker(monkeypatch)
    consumer._options = WorkerOptions(
        database=consumer._options.database,
        stream=consumer._options.stream,
        store=consumer._options.store,
        consumer="test",
        settings=settings,
        cipher=cipher,
    )
    row.snapshot_json = {"name": "无源月报", "granularity": "month"}
    monkeypatch.setattr(worker, "fetch_api_sources", AsyncMock(return_value={}))
    assert await consumer.execute(row.id)
    resolve.assert_not_awaited()

    body = api_template(
        metrics=[
            MetricDef(name="总量", table="api:energy", key="value", agg="sum")
        ]
    )
    row.snapshot_json = body.model_dump(mode="json")
    seen_conns: list[tuple[ReportApiConnection, ...]] = []

    async def capture_fetch(_sources, conns, *_rest):
        """记录传入的连接元组。Args: _sources, conns, _rest。"""
        seen_conns.append(tuple(conns))
        return api_snapshot()

    monkeypatch.setattr(worker, "fetch_api_sources", capture_fetch)
    assert await consumer.execute(row.id)
    resolve.assert_awaited_once()
    assert seen_conns[-1] == (db_conn,)
    merge_spy.assert_not_called()

    extra = ReportApiConnection(
        code="extra", name="Extra", base_url="https://extra.example.com"
    )
    consumer._options = WorkerOptions(
        database=consumer._options.database,
        stream=consumer._options.stream,
        store=consumer._options.store,
        consumer="test",
        connections=(extra,),
        settings=settings,
        cipher=cipher,
    )
    assert await consumer.execute(row.id)
    assert seen_conns[-1] == (extra, db_conn)
    merge_spy.assert_called_once()
