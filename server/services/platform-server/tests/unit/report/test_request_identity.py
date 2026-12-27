"""验证幂等键派生的确定性、单次计算复用、空键忽略与超长拒绝契约。"""

import hashlib
import json
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import cast
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.source_fakes import InMemoryStream

from platform_server.apps.report.errors import ReportConflict, ReportInvalid
from platform_server.apps.report.models import ReportRender, ReportTemplate
from platform_server.apps.report.schemas.jobs import RenderCreateIn
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services import render_service
from platform_server.apps.report.services.render_service import (
    RenderContext,
    request_identity,
    start_import,
    start_render,
)


def context(key: str | None) -> RenderContext:
    """构造带指定幂等键的渲染上下文。

    Args: key。
    """
    return RenderContext(
        actor="author",
        stream=InMemoryStream(),
        timezone="UTC",
        idempotency_key=key,
    )


def test_the_identity_is_pinned_to_the_stored_formula() -> None:
    """验证幂等键与摘要的派生结果符合既定公式。"""
    payload: dict[str, object] = {"period": "2026-08", "template_id": "t"}
    identity = request_identity(payload, context("k1"), "render")
    assert identity == (
        hashlib.sha256(b"author:render:k1").hexdigest(),
        hashlib.sha256(
            json.dumps(payload, sort_keys=True).encode()
        ).hexdigest(),
    )


def test_no_key_means_no_identity() -> None:
    """验证未提供幂等键时不生成请求标识。"""
    assert request_identity({}, context(None), "render") is None


def test_an_overlong_key_is_refused() -> None:
    """验证超长幂等键会被拒绝。"""
    with pytest.raises(ReportInvalid):
        request_identity({}, context("x" * 201), "import")


class _StubSession:
    """用于验证渲染与导入提交路径的轻量异步会话桩。"""

    def __init__(self) -> None:
        """初始化记录容器。"""
        self.added: list[object] = []

    @asynccontextmanager
    async def begin_nested(self):
        """模拟嵌套事务上下文。"""
        yield

    def add(self, item: object) -> None:
        """记录添加的对象。Args: item。"""
        self.added.append(item)


async def test_start_render_and_import_compute_identity_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证发起渲染与导入时仅计算一次幂等身份并正确处理命中与冲突。

    Args: monkeypatch。
    """
    calls = 0
    original = render_service.request_identity

    def spy(
        payload: dict[str, object], request_context: RenderContext, kind: str
    ) -> tuple[str, str] | None:
        """记录幂等身份计算调用次数。Args: payload, request_context, kind。"""
        nonlocal calls
        calls += 1
        return original(payload, request_context, kind)

    monkeypatch.setattr(render_service, "request_identity", spy)
    monkeypatch.setattr(
        render_service.renders, "active_count", AsyncMock(return_value=0)
    )
    monkeypatch.setattr(
        render_service.renders, "by_request", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(render_service, "enqueue", lambda *_args: None)
    monkeypatch.setattr(render_service, "record_audit", lambda *_args: None)

    async def fake_add(_session: object, row: ReportRender) -> ReportRender:
        """补齐任务主键与时间戳。Args: _session, row。"""
        row.id = uuid.uuid4()
        row.status = "pending"
        row.warnings_json = []
        row.created_at = datetime(2026, 8, 1, tzinfo=UTC)
        return row

    monkeypatch.setattr(render_service.renders, "add", fake_add)
    template = ReportTemplate(
        id=uuid.uuid4(),
        code="monthly",
        name="月报",
        granularity="month",
        is_enabled=True,
        body_json=TemplateBody(name="月报").model_dump(),
    )
    monkeypatch.setattr(
        render_service,
        "require_template",
        AsyncMock(return_value=template),
    )

    session = cast(AsyncSession, _StubSession())
    payload = RenderCreateIn(template_id=template.id, period="2026-08")
    created = await start_render(session, payload, context("k-render"))
    assert created.status == "pending"
    assert calls == 1

    imported = await start_import(
        session, "reports/imports/author/file.docx", context("k-import")
    )
    assert imported.kind == "import"
    assert calls == 2

    identity = original({"object_key": "k"}, context("k-hit"), "import")
    assert identity is not None
    existing = ReportRender(
        id=uuid.uuid4(),
        period="",
        granularity="month",
        timezone="UTC",
        kind="import",
        status="succeeded",
        snapshot_json={},
        warnings_json=[],
        request_key=identity[0],
        request_hash=identity[1],
        traceparent="",
        created_by="author",
        created_at=datetime(2026, 8, 1, tzinfo=UTC),
    )
    monkeypatch.setattr(
        render_service.renders, "by_request", AsyncMock(return_value=existing)
    )
    replayed = await start_import(session, "k", context("k-hit"))
    assert replayed.id == existing.id
    assert replayed.status == "pending"

    with pytest.raises(ReportConflict):
        await start_import(session, "different-key", context("k-hit"))


def test_period_sort_key_guards_unknown_granularity_without_raising() -> None:
    """验证未知粒度记录排序时安全回退至时间键且不抛出异常。"""
    stamp = datetime(2026, 12, 1, tzinfo=UTC)
    row = ReportRender(
        id=uuid.uuid4(),
        period="2026-11",
        granularity="weekly",
        timezone="Asia/Shanghai",
        kind="render",
        status="succeeded",
        snapshot_json={},
        warnings_json=[],
        traceparent="",
        created_by="tester",
        created_at=stamp,
        finished_at=stamp,
    )
    assert render_service._period_sort_key(row) == (stamp, stamp, str(row.id))
