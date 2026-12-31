"""提供报告生成与导入任务的提交、查询及成品下载服务。"""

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
from lib.db import after_commit, paired_sessions_of
from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent
from lib.objectstore import ObjectNotFound, ObjectStore, ObjectStoreError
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

CONTENT_TYPE = (  # 报告成品 MIME 类型
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)
GROUP = REPORT_GROUP  # 报告任务消费组名称
MAX_KEY_LENGTH = 200  # 幂等键最大长度
MAX_PENDING_RENDERS = 100  # 允许排队的最大待处理任务数
_UNSAFE_FILENAME = str.maketrans(  # 文件名非法字符替换表
    dict.fromkeys('\\/:*?"<>|' + "".join(map(chr, range(32))), "_")
)


@dataclass(frozen=True)
class RenderContext:
    """报告任务提交的上下文信息。"""

    actor: str
    stream: StreamLike
    timezone: str
    idempotency_key: str | None = None


def output(row: ReportRender) -> RenderOut:
    """将报告生成记录转换为对外输出结构。Args: row。"""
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
    """校验模板与报告期并创建报告生成任务。Args: session, payload, context。"""
    identity = request_identity(
        payload.model_dump(mode="json"), context, "render"
    )
    cached = await _lookup_cached(session, identity)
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
    dumped = body.model_dump()
    require_valid(body, dumped=dumped)
    try:
        parse_period(payload.period, body.granularity)
    except ValueError as error:
        raise ReportInvalid(str(error)) from error
    row = ReportRender(
        template_id=template.id,
        period=payload.period,
        granularity=body.granularity,
        timezone=context.timezone,
        snapshot_json=dumped,
        traceparent=current_traceparent(),
        created_by=context.actor,
        kind="render",
    )
    return await _save_request(session, row, identity, context)


async def _save_request(
    session: AsyncSession,
    row: ReportRender,
    identity: tuple[str, str] | None,
    context: RenderContext,
) -> RenderOut:
    """持久化任务请求并安排提交后投递。

    Args: session, row, identity, context。
    """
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
    """构造任务刚受理时的初始状态输出。Args: row。"""
    return output(row).model_copy(
        update={
            "status": "pending",
            "warnings": [],
            "error": None,
            "started_at": None,
            "finished_at": None,
        }
    )


async def _lookup_cached(
    session: AsyncSession, identity: tuple[str, str] | None
) -> RenderOut | None:
    """按已计算的幂等标识查询已存在的任务请求结果。Args: session, identity。"""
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
    """根据幂等键与请求载荷计算任务唯一标识与参数摘要。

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
    """准备任务初始载荷并安排异步投递。Args: session, row, stream。"""
    fields = message_fields(row.id, row.traceparent)
    row.result_json = initial_payload(row.created_at or datetime.now(UTC))

    async def publish() -> None:
        """向任务队列投递携带 traceparent 的报告任务消息。"""
        async with asyncio.timeout(PUBLISH_TIMEOUT_S):
            await stream.publish(STREAM, fields)

    after_commit(session, publish)


async def read_render(
    session: AsyncSession, render_id: uuid.UUID, caller: CallerContext
) -> RenderDetailOut:
    """查询报告任务详情及当前调用者可见的结果。

    Args: session, render_id, caller。
    """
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
    """按标识获取报告任务记录，不存在时抛出未找到错误。

    Args: session, render_id。
    """
    row = await renders.get(session, render_id)
    if row is None:
        raise ReportNotFound("生成记录不存在")
    return row


async def list_renders(
    session: AsyncSession, template_id: uuid.UUID | None, page: CursorParams
) -> CursorPage[RenderOut]:
    """按游标分页列出报告任务记录。Args: session, template_id, page。"""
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
    """将分页游标解析为锚点时间与任务标识。Args: after。"""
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
    """可下载或在线预览的报告文件载荷与文件名。"""

    payload: bytes
    filename: str


async def _read_render_bytes(store: ObjectStore, object_key: str) -> bytes:
    """读取报告成品字节并将对象存储异常映射为业务错误。

    Args: store, object_key。
    """
    try:
        return await store.get_bytes(object_key)
    except ObjectNotFound as error:
        raise ReportNotFound("报告成品文件不存在") from error
    except ObjectStoreError as error:
        raise DependencyUnavailable(
            "报告文件存储暂不可用，请稍后重试"
        ) from error


async def download(
    session: AsyncSession, render_id: uuid.UUID, store: ObjectStore, actor: str
) -> RenderFile:
    """下载已成功生成的报告成品并记录下载审计。

    Args: session, render_id, store, actor。
    """
    row = await require_render(session, render_id)
    if row.status != "succeeded" or row.kind != "render" or not row.object_key:
        raise ReportUnavailable("报告尚未生成成功")
    row_id = row.id
    object_key = row.object_key
    filename = _filename_of(row)
    await _commit_request_sessions(session)
    payload = await _read_render_bytes(store, object_key)
    record_audit(session, actor, "render_downloaded", row_id, (None, None))
    await _commit_request_sessions(session)
    return RenderFile(payload=payload, filename=filename)


async def preview_file(
    session: AsyncSession, render_id: uuid.UUID, store: ObjectStore
) -> RenderFile:
    """读取已成功生成的报告原件用于在线预览。

    Args: session, render_id, store。
    """
    row = await require_render(session, render_id)
    if row.status != "succeeded" or row.kind != "render" or not row.object_key:
        raise ReportUnavailable("报告尚未生成成功")
    object_key = row.object_key
    filename = _filename_of(row)
    await _commit_request_sessions(session)
    payload = await _read_render_bytes(store, object_key)
    return RenderFile(payload=payload, filename=filename)


async def _commit_request_sessions(session: AsyncSession) -> None:
    """在外部存储读取前提交主会话及配对附属会话事务以释放连接。

    Args: session。
    """
    await session.commit()
    for secondary in paired_sessions_of(session):
        await secondary.commit()


def _period_sort_key(row: ReportRender) -> tuple[datetime, datetime, str]:
    """计算报告记录用于最新成品筛选的排序键。Args: row。"""
    fallback = row.finished_at or row.created_at
    if row.granularity not in ("day", "month", "quarter", "year"):
        return (fallback, fallback, str(row.id))
    try:
        zone = ZoneInfo(row.timezone)
        _, until = resolve_window(
            row.period,
            row.granularity,
            zone,
            WindowOptions(),
        )
    except (ValueError, ZoneInfoNotFoundError):
        until = fallback
    return (until, fallback, str(row.id))


def _extract_watermark(snapshot: dict[str, object]) -> str | None:
    """从模板快照中提取水印文本。Args: snapshot。"""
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
    """查询最新已成功生成的报告摘要。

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
    """生成报告成品的下载文件名。Args: row。"""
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
    """登记已校验 Word 原件的导入任务。Args: session, source_key, context。"""
    identity = request_identity({"object_key": source_key}, context, "import")
    cached = await _lookup_cached(session, identity)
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
    return await _save_request(session, row, identity, context)
