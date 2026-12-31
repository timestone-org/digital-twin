"""验证报告成品下载审计顺序、对象存储错误映射与连接删除模板引用保护。"""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import cast

import pytest
from sqlalchemy import (
    CheckConstraint,
    DefaultClause,
    MetaData,
    Table,
    select,
    text,
)
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from lib.errors import DependencyUnavailable
from lib.objectstore import (
    ObjectNotFound,
    ObjectStore,
    ObjectStoreError,
    ObjectStoreUnavailable,
)
from platform_server.apps.report.errors import ReportConflict, ReportNotFound
from platform_server.apps.report.models.entities import (
    ReportApiConnectionRecord,
    ReportAudit,
    ReportRender,
    ReportSchedule,
    ReportTemplate,
)
from platform_server.apps.report.services import (
    connection_service,
    render_service,
)

NOW = datetime(2026, 12, 30, 8, 0, tzinfo=UTC)  # 测试固定时间戳
REPORT_SQLITE_TABLES: tuple[Table, ...] = (  # 报告内存库建表清单
    cast("Table", ReportTemplate.__table__),
    cast("Table", ReportSchedule.__table__),
    cast("Table", ReportRender.__table__),
    cast("Table", ReportAudit.__table__),
    cast("Table", ReportApiConnectionRecord.__table__),
)


def _report_sqlite_metadata() -> MetaData:
    """将报告相关表复制到兼容 SQLite 的元数据中。"""
    metadata = MetaData()
    for table in REPORT_SQLITE_TABLES:
        copied = table.to_metadata(metadata)
        for constraint in list(copied.constraints):
            if isinstance(constraint, CheckConstraint):
                copied.constraints.remove(constraint)
        for column in copied.columns:
            default = column.server_default
            if isinstance(default, DefaultClause) and "::" in str(default.arg):
                column.server_default = DefaultClause(text("'{}'"))
    return metadata


@asynccontextmanager
async def _report_sqlite_session() -> AsyncGenerator[AsyncSession, None]:
    """创建包含报告模板、连接与审计表的内存 SQLite 异步会话。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        execution_options={"schema_translate_map": {"platform": None}},
    )
    async with engine.begin() as conn:
        await conn.run_sync(_report_sqlite_metadata().create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with maker() as session:
            yield session
    finally:
        await engine.dispose()


class _RecordingStore:
    """记录读取时机与行为的对象存储测试替身。"""

    def __init__(
        self,
        *,
        payload: bytes | None = None,
        error: Exception | None = None,
        events: list[str] | None = None,
        session: AsyncSession | None = None,
    ) -> None:
        """初始化对象存储测试替身。

        Args: payload, error, events, session。
        """
        self._payload = payload
        self._error = error
        self._events = events if events is not None else []
        self._session = session
        self.observed_in_tx: list[bool] = []

    async def get_bytes(self, key: str) -> bytes:
        """模拟读取成品字节并记录调用顺序与事务状态。Args: key。"""
        self._events.append(f"get_bytes:{key}")
        if self._session is not None:
            self.observed_in_tx.append(self._session.in_transaction())
        if self._error is not None:
            raise self._error
        assert self._payload is not None
        return self._payload


def _succeeded_render(render_id: uuid.UUID) -> ReportRender:
    """构造测试用已成功报告渲染记录。Args: render_id。"""
    return ReportRender(
        id=render_id,
        period="2026-11",
        granularity="month",
        timezone="Asia/Shanghai",
        kind="render",
        status="succeeded",
        snapshot_json={"name": "能效月报"},
        warnings_json=[],
        object_key=f"reports/{render_id}.docx",
        traceparent="00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
        created_by="user-1",
        created_at=NOW,
        updated_at=NOW,
    )


async def test_download_reads_object_before_audit_and_maps_missing_to_404() -> (
    None
):
    """验证下载遇到对象缺失返回 404 且不产生虚假下载审计记录。"""
    async with _report_sqlite_session() as session:
        render_id = uuid.uuid4()
        session.add(_succeeded_render(render_id))
        await session.flush()

        store = _RecordingStore(
            error=ObjectNotFound("missing.docx"), session=session
        )
        with pytest.raises(ReportNotFound) as caught:
            await render_service.download(
                session,
                render_id,
                cast("ObjectStore", store),
                "actor-404",
            )
        assert caught.value.http_status == 404
        assert store.observed_in_tx == [False]
        audits = (await session.scalars(select(ReportAudit))).all()
        assert audits == []


@pytest.mark.parametrize(
    "error",
    [ObjectStoreUnavailable("minio down"), ObjectStoreError("s3 io error")],
)
async def test_download_maps_object_store_error_to_503_without_audit(
    error: Exception,
) -> None:
    """验证下载遇到对象存储异常返回 503 且不写入下载审计。Args: error。"""
    async with _report_sqlite_session() as session:
        render_id = uuid.uuid4()
        session.add(_succeeded_render(render_id))
        await session.flush()

        store = _RecordingStore(error=error, session=session)
        with pytest.raises(DependencyUnavailable) as caught:
            await render_service.download(
                session,
                render_id,
                cast("ObjectStore", store),
                "actor-503",
            )
        assert caught.value.http_status == 503
        assert store.observed_in_tx == [False]
        audits = (await session.scalars(select(ReportAudit))).all()
        assert audits == []


async def test_download_writes_audit_only_after_object_read_succeeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证下载先释放只读事务并成功读取对象，再写下载审计并提交。

    Args: monkeypatch。
    """
    events: list[str] = []
    original_record_audit = render_service.record_audit

    def tracked_record_audit(
        session: AsyncSession,
        actor: str,
        action: str,
        target: uuid.UUID,
        changes: tuple[dict[str, object] | None, dict[str, object] | None],
    ) -> None:
        """记录审计写入时机并委托原始实现。

        Args: session, actor, action, target, changes。
        """
        events.append(f"audit:{action}")
        original_record_audit(session, actor, action, target, changes)

    monkeypatch.setattr(render_service, "record_audit", tracked_record_audit)

    async with _report_sqlite_session() as session:
        render_id = uuid.uuid4()
        row = _succeeded_render(render_id)
        session.add(row)
        await session.flush()

        store = _RecordingStore(
            payload=b"docx-bytes", events=events, session=session
        )
        result = await render_service.download(
            session, render_id, cast("ObjectStore", store), "actor-ok"
        )
        assert result.payload == b"docx-bytes"
        assert result.filename == "能效月报-2026-11.docx"
        assert store.observed_in_tx == [False]
        assert events == [
            f"get_bytes:reports/{render_id}.docx",
            "audit:render_downloaded",
        ]
        assert session.in_transaction() is False
        audits = (await session.scalars(select(ReportAudit))).all()
        assert len(audits) == 1
        assert audits[0].action == "render_downloaded"
        assert audits[0].actor_id == "actor-ok"
        assert audits[0].target_id == render_id


async def test_preview_file_maps_object_store_errors_to_404_and_503() -> None:
    """验证预览原件将对象缺失映射为 404，将存储错误映射为 503。"""
    async with _report_sqlite_session() as session:
        render_id = uuid.uuid4()
        session.add(_succeeded_render(render_id))
        await session.flush()

        missing_store = _RecordingStore(
            error=ObjectNotFound("missing"), session=session
        )
        with pytest.raises(ReportNotFound) as not_found:
            await render_service.preview_file(
                session, render_id, cast("ObjectStore", missing_store)
            )
        assert not_found.value.http_status == 404
        assert missing_store.observed_in_tx == [False]

        broken_store = _RecordingStore(
            error=ObjectStoreError("storage timeout"), session=session
        )
        with pytest.raises(DependencyUnavailable) as unavailable:
            await render_service.preview_file(
                session, render_id, cast("ObjectStore", broken_store)
            )
        assert unavailable.value.http_status == 503
        assert broken_store.observed_in_tx == [False]

        ok_store = _RecordingStore(payload=b"preview-bytes", session=session)
        previewed = await render_service.preview_file(
            session, render_id, cast("ObjectStore", ok_store)
        )
        assert previewed.payload == b"preview-bytes"
        assert ok_store.observed_in_tx == [False]

        audits = (await session.scalars(select(ReportAudit))).all()
        assert audits == []


async def test_delete_connection_blocks_when_referenced_by_templates() -> None:
    """验证删除仍被报告模板 api_sources 引用的在线连接时抛 409 并列出模板名。"""
    async with _report_sqlite_session() as session:
        conn = ReportApiConnectionRecord(
            id=uuid.uuid4(),
            code="mes_api",
            name="MES 连接",
            base_url="https://mes.example.com",
            auth_type="none",
            headers_json={},
            is_enabled=True,
            row_version=1,
            created_by="admin",
            created_at=NOW,
            updated_at=NOW,
        )
        tpl_alpha = ReportTemplate(
            id=uuid.uuid4(),
            code="tpl_alpha",
            name="生产日报",
            granularity="day",
            is_enabled=True,
            row_version=1,
            body_json={
                "name": "生产日报",
                "api_sources": [{"code": "s1", "connection": "mes_api"}],
            },
            created_at=NOW,
            updated_at=NOW,
        )
        tpl_beta = ReportTemplate(
            id=uuid.uuid4(),
            code="tpl_beta",
            name="能效月报",
            granularity="month",
            is_enabled=True,
            row_version=1,
            body_json={
                "name": "能效月报",
                "api_sources": [
                    {"code": "s1", "connection": "other_api"},
                    {"code": "s2", "connection": "mes_api"},
                ],
            },
            created_at=NOW,
            updated_at=NOW,
        )
        tpl_other = ReportTemplate(
            id=uuid.uuid4(),
            code="tpl_other",
            name="无关周报",
            granularity="day",
            is_enabled=True,
            row_version=1,
            body_json={
                "name": "无关周报",
                "api_sources": [{"code": "s1", "connection": "erp_api"}],
            },
            created_at=NOW,
            updated_at=NOW,
        )
        session.add_all([conn, tpl_alpha, tpl_beta, tpl_other])
        await session.flush()

        with pytest.raises(ReportConflict) as caught:
            await connection_service.delete_connection(
                session, conn.id, actor="admin"
            )
        assert caught.value.http_status == 409
        assert "生产日报" in caught.value.message
        assert "能效月报" in caught.value.message
        assert "无关周报" not in caught.value.message
        assert await session.get(ReportApiConnectionRecord, conn.id) is not None
        assert (await session.scalars(select(ReportAudit))).all() == []


async def test_delete_connection_succeeds_when_unreferenced_by_templates() -> (
    None
):
    """验证未被任何报告模板引用的在线连接可正常删除并写审计。"""
    async with _report_sqlite_session() as session:
        conn = ReportApiConnectionRecord(
            id=uuid.uuid4(),
            code="unused_api",
            name="闲置连接",
            base_url="https://unused.example.com",
            auth_type="none",
            headers_json={},
            is_enabled=True,
            row_version=1,
            created_by="admin",
            created_at=NOW,
            updated_at=NOW,
        )
        tpl = ReportTemplate(
            id=uuid.uuid4(),
            code="tpl_clean",
            name="纯台账报告",
            granularity="month",
            is_enabled=True,
            row_version=1,
            body_json={"name": "纯台账报告"},
            created_at=NOW,
            updated_at=NOW,
        )
        session.add_all([conn, tpl])
        await session.flush()

        await connection_service.delete_connection(
            session, conn.id, actor="admin"
        )
        assert await session.get(ReportApiConnectionRecord, conn.id) is None
        audits = (await session.scalars(select(ReportAudit))).all()
        assert len(audits) == 1
        assert audits[0].action == "api_connection_deleted"
        assert audits[0].target_id == conn.id
