"""任务提交、读取与下载；生成只在 worker 执行。"""

import asyncio
import hashlib
import json
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal, cast
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.db import after_commit
from lib.logging import current_traceparent
from lib.objectstore import ObjectStore
from lib.stream import StreamLike
from lib.web import CursorPage, CursorParams, decode_cursor, encode_cursor
from platform_server.apps.report.catalog import REPORT_MANAGE, REPORT_RENDER
from platform_server.apps.report.crud import renders
from platform_server.apps.report.crud import templates as template_crud
from platform_server.apps.report.errors import (
    ReportConflict,
    ReportInvalid,
    ReportNotFound,
    ReportQueueFull,
    ReportUnavailable,
)
from platform_server.apps.report.models import ReportRender
from platform_server.apps.report.schemas.common import Granularity
from platform_server.apps.report.schemas.jobs import (
    ImportResultOut,
    LatestRenderOut,
    RenderCreateIn,
    RenderDetailOut,
    RenderOut,
)
from platform_server.apps.report.schemas.preview import PreviewOut
from platform_server.apps.report.schemas.template import TemplateBody
from platform_server.apps.report.services.dispatch import (
    GROUP as REPORT_GROUP,
)
from platform_server.apps.report.services.dispatch import (
    PUBLISH_TIMEOUT_S,
    STREAM,
    initial_payload,
    message_fields,
)
from platform_server.apps.report.services.period import (
    WindowOptions,
    parse_period,
    resolve_window,
)
from platform_server.apps.report.services.template_service import (
    record_audit,
    require_template,
    require_valid,
)

CONTENT_TYPE = (
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)
GROUP = REPORT_GROUP
MAX_KEY_LENGTH = 200
MAX_PENDING_RENDERS = 100
# 文件名里放不进的字符：路径分隔、Windows 保留字符与控制字符
_UNSAFE_FILENAME = str.maketrans(
    dict.fromkeys('\\/:*?"<>|' + "".join(map(chr, range(32))), "_")
)


@dataclass(frozen=True)
class RenderContext:
    """提交者与队列。"""

    actor: str
    stream: StreamLike
    timezone: str
    idempotency_key: str | None = None


def output(row: ReportRender) -> RenderOut:
    return RenderOut.model_validate(
        {
            **{
                name: getattr(row, name)
                for name in RenderOut.model_fields
                if name != "warnings"
            },
            "warnings": row.warnings_json,
        }
    )


async def start_render(
    session: AsyncSession, payload: RenderCreateIn, context: RenderContext
) -> RenderOut:
    """冻结模板并创建幂等任务。Args: session, payload, context。"""
    cached = await cached_request(
        session, payload.model_dump(mode="json"), context, "render"
    )
    if cached is not None:
        return cached
    if await renders.active_count(session) >= MAX_PENDING_RENDERS:
        raise ReportQueueFull("报告队列繁忙，请稍后再生成")
    template = await require_template(session, payload.template_id)
    if not template.is_enabled:
        raise ReportInvalid("模板已停用")
    body = TemplateBody.model_validate(template.body_json)
    if payload.granularity:
        body.granularity = payload.granularity
    require_valid(body)
    try:
        parse_period(payload.period, body.granularity)
    except ValueError as error:
        raise ReportInvalid(str(error)) from error
    row = ReportRender(
        template_id=template.id,
        period=payload.period,
        granularity=body.granularity,
        timezone=context.timezone,
        snapshot_json=body.model_dump(),
        traceparent=current_traceparent(),
        created_by=context.actor,
        kind="render",
    )
    return await _save_request(
        session, row, payload.model_dump(mode="json"), context
    )


async def _save_request(
    session: AsyncSession,
    row: ReportRender,
    payload: dict[str, object],
    context: RenderContext,
) -> RenderOut:
    identity = request_identity(payload, context, row.kind)
    if identity is not None:
        row.request_key, row.request_hash = identity
    try:
        async with session.begin_nested():
            await renders.add(session, row)
    except IntegrityError as error:
        existing = (
            await renders.by_request(session, row.request_key)
            if row.request_key
            else None
        )
        if existing is None or existing.request_hash != row.request_hash:
            raise ReportConflict("幂等键已用于其他生成参数") from error
        return accepted_output(existing)
    record_audit(
        session,
        context.actor,
        "render_requested",
        row.id,
        (None, {"period": row.period}),
    )
    enqueue(session, row, context.stream)
    return output(row)


def accepted_output(row: ReportRender) -> RenderOut:
    return output(row).model_copy(
        update={
            "status": "pending",
            "warnings": [],
            "error": None,
            "started_at": None,
            "finished_at": None,
        }
    )


async def cached_request(
    session: AsyncSession,
    payload: dict[str, object],
    context: RenderContext,
    kind: str,
) -> RenderOut | None:
    identity = request_identity(payload, context, kind)
    if identity is None:
        return None
    request_key, digest = identity
    existing = await renders.by_request(session, request_key)
    if existing is None:
        return None
    if existing.request_hash != digest:
        raise ReportConflict("幂等键已用于其他生成参数")
    return accepted_output(existing)


def request_identity(
    payload: dict[str, object], context: RenderContext, kind: str
) -> tuple[str, str] | None:
    """幂等键派生出的 (request_key, 参数摘要)；没带键给 None。

    ⚠ 只此一份：查缓存与落库各算一遍的话，两边漂开时重试拿到的是 409 或第二个
    任务。存量行的 request_key 按这条式子落的库，改式子等于废掉全部旧键。
    Args: payload, context, kind。
    """
    key = context.idempotency_key
    if key is None:
        return None
    if not 1 <= len(key) <= MAX_KEY_LENGTH:
        raise ReportInvalid("幂等键长度必须为 1 至 200")
    request_key = hashlib.sha256(
        f"{context.actor}:{kind}:{key}".encode()
    ).hexdigest()
    digest = hashlib.sha256(
        json.dumps(payload, sort_keys=True).encode()
    ).hexdigest()
    return request_key, digest


def enqueue(
    session: AsyncSession, row: ReportRender, stream: StreamLike
) -> None:
    fields = message_fields(row.id, row.traceparent)
    row.result_json = initial_payload(row.created_at or datetime.now(UTC))

    async def publish() -> None:
        """提交后投递带 traceparent 的任务信封。"""
        async with asyncio.timeout(PUBLISH_TIMEOUT_S):
            await stream.publish(STREAM, fields)

    after_commit(session, publish)


async def read_render(
    session: AsyncSession, render_id: uuid.UUID, caller: CallerContext
) -> RenderDetailOut:
    row = await require_render(session, render_id)
    details = RenderDetailOut(**output(row).model_dump())
    if row.status == "succeeded" and row.result_json:
        if (
            row.kind == "import"
            and row.created_by == str(caller.user_id)
            and REPORT_MANAGE in caller.permissions
        ):
            details.imported = ImportResultOut.model_validate(row.result_json)
        elif row.kind == "render" and caller.has_any(
            frozenset((REPORT_RENDER, REPORT_MANAGE))
        ):
            details.preview = PreviewOut.model_validate(row.result_json)
    return details


async def require_render(
    session: AsyncSession, render_id: uuid.UUID
) -> ReportRender:
    row = await renders.get(session, render_id)
    if row is None:
        raise ReportNotFound("生成记录不存在")
    return row


async def list_renders(
    session: AsyncSession, template_id: uuid.UUID | None, page: CursorParams
) -> CursorPage[RenderOut]:
    anchor = _anchor(page.after)
    rows = await renders.page(session, template_id, anchor, page.limit)
    has_more = len(rows) > page.limit
    kept = rows[: page.limit]
    next_cursor = (
        encode_cursor(
            {"at": kept[-1].created_at.isoformat(), "id": str(kept[-1].id)}
        )
        if has_more
        else None
    )
    return CursorPage[RenderOut](
        items=[output(row) for row in kept], next=next_cursor, has_more=has_more
    )


def _anchor(after: str | None) -> tuple[datetime, uuid.UUID] | None:
    if after is None:
        return None
    payload = decode_cursor(after)
    try:
        stamp = datetime.fromisoformat(payload["at"])
        if stamp.tzinfo is None:
            raise ValueError("游标时刻缺少时区")
        return stamp, uuid.UUID(payload["id"])
    except (KeyError, ValueError) as error:
        raise ReportInvalid("生成记录游标不可解析") from error


@dataclass(frozen=True)
class RenderFile:
    """一份可下载的成品：正文字节 + 给人看的文件名。"""

    payload: bytes
    filename: str


async def download(
    session: AsyncSession, render_id: uuid.UUID, store: ObjectStore, actor: str
) -> RenderFile:
    """事务外下载并写下载审计。Args: session, render_id, store, actor。"""
    row = await require_render(session, render_id)
    if row.status != "succeeded" or row.kind != "render" or not row.object_key:
        raise ReportUnavailable("报告尚未生成成功")
    object_key = row.object_key
    filename = _filename_of(row)
    record_audit(session, actor, "render_downloaded", row.id, (None, None))
    await session.commit()
    return RenderFile(
        payload=await store.get_bytes(object_key), filename=filename
    )


async def preview_file(
    session: AsyncSession, render_id: uuid.UUID, store: ObjectStore
) -> RenderFile:
    """只读在线预览原件，不写下载审计日志。Args: session, render_id, store。"""
    row = await require_render(session, render_id)
    if row.status != "succeeded" or row.kind != "render" or not row.object_key:
        raise ReportUnavailable("报告尚未生成成功")
    object_key = row.object_key
    filename = _filename_of(row)
    await session.commit()
    return RenderFile(
        payload=await store.get_bytes(object_key), filename=filename
    )


def _period_sort_key(row: ReportRender) -> tuple[datetime, datetime, str]:
    fallback = row.finished_at or row.created_at
    try:
        zone = ZoneInfo(row.timezone)
        gran: Granularity = (
            row.granularity
            if row.granularity in ("day", "month", "quarter", "year")
            else "month"
        )
        _, until = resolve_window(row.period, gran, zone, WindowOptions())
    except (ValueError, ZoneInfoNotFoundError):
        until = fallback
    return (until, fallback, str(row.id))


def _extract_watermark(snapshot: dict[str, object]) -> str | None:
    page = snapshot.get("page_json")
    if not isinstance(page, Mapping):
        return None
    watermark = cast(Mapping[str, object], page).get("watermark")
    if not isinstance(watermark, Mapping):
        return None
    text = cast(Mapping[str, object], watermark).get("text")
    return text.strip() if isinstance(text, str) and text.strip() else None


async def latest_render(
    session: AsyncSession,
    *,
    template_code: str | None = None,
    template_id: uuid.UUID | None = None,
    order_by: Literal["period", "created_at"] = "period",
) -> LatestRenderOut:
    """查询最新已成功生成的报告摘要（默认按报告期降序，避免补出历史期倒退）。

    Args: session, template_code, template_id, order_by。
    """
    resolved_id = template_id
    resolved_code: str | None = None
    resolved_name: str | None = None
    if template_code and template_code.strip():
        template = await template_crud.get_by_code(
            session, template_code.strip()
        )
        if template is None:
            raise ReportNotFound(f"未找到报告模板：{template_code.strip()}")
        resolved_id = template.id
        resolved_code = template.code
        resolved_name = template.name
    elif template_id is not None:
        template = await template_crud.get(session, template_id)
        if template is None:
            raise ReportNotFound("报告模板不存在")
        resolved_code = template.code
        resolved_name = template.name

    candidates = await renders.recent_succeeded(session, resolved_id, limit=50)
    if not candidates:
        return LatestRenderOut(
            render=None,
            template_id=resolved_id,
            template_code=resolved_code,
            template_name=resolved_name,
        )
    chosen = (
        max(candidates, key=_period_sort_key)
        if order_by == "period"
        else candidates[0]
    )
    if resolved_name is None and chosen.template_id is not None:
        owner = await template_crud.get(session, chosen.template_id)
        if owner is not None:
            resolved_id = owner.id
            resolved_code = owner.code
            resolved_name = owner.name
    if resolved_name is None:
        snap_name = chosen.snapshot_json.get("name")
        if isinstance(snap_name, str) and snap_name.strip():
            resolved_name = snap_name.strip()
    return LatestRenderOut(
        render=output(chosen),
        template_id=resolved_id or chosen.template_id,
        template_code=resolved_code,
        template_name=resolved_name,
        watermark_text=_extract_watermark(chosen.snapshot_json),
    )


def _filename_of(row: ReportRender) -> str:
    """「模板名-报告期.docx」；快照里取不到模板名时用记录 id。

    Args: row。
    """
    name = row.snapshot_json.get("name")
    stem = (
        f"{name}-{row.period}"
        if isinstance(name, str) and name.strip()
        else f"report-{row.id}"
    )
    return f"{stem.strip().translate(_UNSAFE_FILENAME)}.docx"


async def start_import(
    session: AsyncSession, source_key: str, context: RenderContext
) -> RenderOut:
    """登记已校验原件的导入任务。Args: session, source_key, context。"""
    cached = await cached_request(
        session, {"object_key": source_key}, context, "import"
    )
    if cached is not None:
        return cached
    if await renders.active_count(session) >= MAX_PENDING_RENDERS:
        raise ReportQueueFull("报告队列繁忙，请稍后再导入")
    row = ReportRender(
        period="",
        granularity="month",
        timezone=context.timezone,
        kind="import",
        snapshot_json={},
        traceparent=current_traceparent(),
        created_by=context.actor,
        object_key=source_key,
    )
    return await _save_request(
        session, row, {"object_key": source_key}, context
    )
