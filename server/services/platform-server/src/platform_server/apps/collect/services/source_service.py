"""提供采集数据源的查询、创建、更新、删除及运行态装配能力。"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from pydantic import SecretStr
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from collectwire import READ_MODE_POLL
from collectwire.s7 import (
    MIN_S7_POLL_INTERVAL_MS,
    S7ConfigInvalid,
    S7Options,
    parse_s7_endpoint,
)
from lib.crypto import SecretCipher
from lib.db import AsyncMilvusClient, commit_before_receipt
from lib.errors.base import FieldError
from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.collect.crud import (
    point_crud,
    source_crud,
)
from platform_server.apps.collect.crud.point_semantic_milvus import (
    purge_point_embeddings_milvus,
)
from platform_server.apps.collect.crud.point_semantic_split import (
    purge_point_embeddings,
)
from platform_server.apps.collect.crud.source import DEFAULT_ORDER, SORTABLE
from platform_server.apps.collect.errors import (
    SourceCodeTaken,
    SourceInvalid,
    SourceNotEmpty,
    SourceNotFound,
)
from platform_server.apps.collect.models import CollectSource
from platform_server.apps.collect.schemas import (
    SourceCreateIn,
    SourceOut,
    SourceUpdateIn,
)
from platform_server.apps.collect.services import audit
from platform_server.apps.collect.services.changes import given_changes
from platform_server.apps.collect.services.client_certificate import (
    require_client_certificate,
)
from platform_server.apps.collect.services.command_bus import CommandBus
from platform_server.apps.collect.services.http_profile import (
    validate_http_source,
)
from platform_server.apps.collect.services.presenters import (
    text_options,
    to_runtime_out,
    to_source_out,
)
from platform_server.apps.collect.services.state_source import (
    UNKNOWN,
    SourceStateSource,
)
from platform_server.apps.collect.services.transactions import (
    release_read_transaction,
    violated_constraint,
)
from platform_server.realtime import TopicRegistrar

_logger = get_logger("platform.collect.source")
MIN_MODBUS_POLL_INTERVAL_MS = 1000  # Modbus 最小轮询周期毫秒
SOURCE_CODE_CONSTRAINT = "uq_collect_sources_code"  # 数据源编码唯一约束


@dataclass(frozen=True)
class SourceContext:
    """数据源管理操作所需的外部依赖上下文。"""

    states: SourceStateSource
    cipher: SecretCipher
    realtime: TopicRegistrar
    bus: CommandBus


async def list_sources(
    session: AsyncSession,
    context: SourceContext,
    *,
    filters: tuple[str | None, str | None, bool | None],
    page: PageParams,
    sort: str | None,
) -> Page[SourceOut]:
    """分页查询数据源列表并装配运行态。

    Args: session, context, filters, page, sort。
    """
    keyword, protocol, is_enabled = filters
    statement = source_crud.order_by_whitelist(
        source_crud.build_query(
            keyword=keyword, protocol=protocol, is_enabled=is_enabled
        ),
        sort=sort,
        allowed=dict(SORTABLE),
        default=DEFAULT_ORDER,
    )
    rows, total = await source_crud.list_page(
        session, statement=statement, offset=page.offset, limit=page.size
    )
    counts = await source_crud.point_counts(
        session, frozenset(row.id for row in rows)
    )
    items = [
        to_source_out(
            row,
            point_count=counts.get(row.id, 0),
        )
        for row in rows
    ]
    await release_read_transaction(session)
    return Page[SourceOut](
        items=await attach_runtime(context.states, items),
        page=page.page,
        size=page.size,
        total=total,
    )


async def get_source(
    session: AsyncSession, context: SourceContext, source_id: uuid.UUID
) -> SourceOut:
    """查询单个数据源详情并装配运行态。Args: session, context, source_id。"""
    source = await require_source(session, source_id)
    presented = await _present(session, source)
    await release_read_transaction(session)
    return (await attach_runtime(context.states, [presented]))[0]


async def attach_runtime(
    states: SourceStateSource, items: Sequence[SourceOut]
) -> list[SourceOut]:
    """为数据源响应列表批量装配采集运行态。Args: states, items。"""
    if not items:
        return []
    found = await states.read([item.id for item in items])
    return [
        item.model_copy(
            update={"runtime": to_runtime_out(found.get(item.id, UNKNOWN))}
        )
        for item in items
    ]


async def create_source(
    session: AsyncSession,
    context: SourceContext,
    *,
    payload: SourceCreateIn,
    actor: audit.AuditActor,
) -> SourceOut:
    """校验并创建新数据源。Args: session, context, payload, actor。"""
    if _encrypted_connection(
        payload.protocol, payload.options_json, payload.is_enabled
    ):
        await require_client_certificate(context.bus)
    _validate_plc_profile(
        payload.protocol,
        payload.endpoint,
        payload.options_json,
        payload.read_mode,
        payload.poll_interval_ms,
        payload.username,
        payload.credential is not None,
    )
    plaintext = (
        None
        if payload.credential is None
        else payload.credential.get_secret_value()
    )
    options = dict(payload.options_json)
    source = CollectSource(
        name=payload.name,
        code=payload.code,
        description=payload.description,
        protocol=payload.protocol,
        endpoint=payload.endpoint,
        username=payload.username,
        credential_enc=_encrypted(context.cipher, payload.credential),
        options_json=options,
        read_mode=payload.read_mode,
        poll_interval_ms=payload.poll_interval_ms,
        is_enabled=payload.is_enabled,
    )
    validate_http_source(
        source,
        context.cipher,
        plaintext_credential=plaintext,
        options=options,
    )
    source_crud.add(session, source)
    await _flush_new_source(session, payload.code)
    audit.record_configuration(
        session, actor, source, audit.ConfigurationChange("created")
    )
    presented = to_source_out(source, point_count=0, options=options)
    await _commit(session)
    _logger.info(
        "collect_source_created", "数据源已创建", source_id=str(source.id)
    )
    return presented


async def _flush_new_source(session: AsyncSession, code: str) -> None:
    """刷新新数据源记录并处理编码冲突。Args: session, code。"""
    try:
        await session.flush()
    except IntegrityError as error:
        if violated_constraint(error) != SOURCE_CODE_CONSTRAINT:
            raise
        raise SourceCodeTaken(f"数据源编码已被占用：{code}") from error


def _encrypted_connection(
    protocol: str, options: Mapping[str, object], is_enabled: bool
) -> bool:
    """判断配置是否启用签名加密连接。Args: protocol, options, is_enabled。"""
    return (
        is_enabled
        and protocol == "opcua"
        and options.get("security_mode") == "SignAndEncrypt"
    )


async def _source_for_update(
    session: AsyncSession,
    bus: CommandBus,
    source_id: uuid.UUID,
    payload: SourceUpdateIn,
) -> CollectSource:
    """获取待更新数据源并按需完成证书校验。

    Args: session, bus, source_id, payload。
    """
    source = await require_source(session, source_id, should_lock=True)
    options = (
        source.options_json
        if payload.options_json is None
        else payload.options_json
    )
    is_enabled = (
        source.is_enabled if payload.is_enabled is None else payload.is_enabled
    )
    if not _encrypted_connection(source.protocol, options, is_enabled):
        return source
    version = source.updated_at
    await release_read_transaction(session)
    await require_client_certificate(bus)
    current = await require_source(session, source_id, should_lock=True)
    if current.updated_at != version:
        raise SourceInvalid("数据源在检查证书时已变化，请刷新后重试")
    return current


async def update_source(
    session: AsyncSession,
    context: SourceContext,
    *,
    source_id: uuid.UUID,
    payload: SourceUpdateIn,
    actor: audit.AuditActor,
) -> SourceOut:
    """校验并更新指定数据源配置。

    Args: session, context, source_id, payload, actor。
    """
    source = await _source_for_update(session, context.bus, source_id, payload)
    before = audit.snapshot(source)
    changes = given_changes(payload)
    changes.pop("credential", None)
    plaintext: str | None = None
    if "credential" in payload.model_fields_set:
        changes["credential_enc"] = _encrypted(
            context.cipher, payload.credential
        )
        if payload.credential is not None:
            plaintext = payload.credential.get_secret_value()
    source_crud.apply_changes(source, changes)
    options = text_options(source)
    if source.protocol in ("modbus_tcp", "s7"):
        _validate_plc_profile(
            source.protocol,
            source.endpoint,
            options,
            source.read_mode,
            source.poll_interval_ms,
            source.username,
            source.credential_enc is not None,
        )
    validate_http_source(
        source,
        context.cipher,
        plaintext_credential=plaintext,
        options=options,
    )
    audit.record_update(
        session, actor, source, before, payload.model_fields_set
    )
    await session.flush()
    presented = await _present(session, source, options=options)
    await _commit(session)
    _logger.info(
        "collect_source_updated", "数据源已更新", source_id=str(source.id)
    )
    return (await attach_runtime(context.states, [presented]))[0]


async def delete_source(
    session: AsyncSession,
    *,
    source_id: uuid.UUID,
    actor: audit.AuditActor,
    is_forced: bool = False,
    vector_session: AsyncSession | None = None,
    vector_client: AsyncMilvusClient | None = None,
) -> None:
    """删除指定数据源、可选级联点位及其分库向量嵌入。

    Args: session, source_id, actor, is_forced, vector_session, vector_client。
    """
    source = await require_source(session, source_id, should_lock=True)
    point_count = await point_crud.count_by_source(session, source.id)
    if point_count > 0 and not is_forced:
        raise SourceNotEmpty("这个数据源下还有点位，请先删除点位")
    _logger.info(
        "collect_source_deleted",
        "数据源已删除",
        source_id=str(source.id),
        point_count=point_count,
        is_forced=is_forced,
    )
    cascaded_ids: list[uuid.UUID] = []
    if point_count:
        cascaded_ids = await _audit_cascaded_points(session, actor, source.id)
    audit.record_configuration(
        session, actor, source, audit.ConfigurationChange("deleted")
    )
    await source_crud.delete(session, source)
    await _commit(session)
    await _purge_source_embeddings(
        session,
        source_id,
        vector_session,
        vector_client,
        cascaded_ids,
    )


async def _purge_source_embeddings(
    session: AsyncSession,
    source_id: uuid.UUID,
    vector_session: AsyncSession | None,
    vector_client: AsyncMilvusClient | None,
    cascaded_ids: Sequence[uuid.UUID],
) -> None:
    """在独立向量库模式下尽力清理随数据源级联删除的点位嵌入。

    Args: session, source_id, vector_session, vector_client, cascaded_ids。
    """
    if not cascaded_ids:
        return
    if vector_client is not None:
        try:
            await purge_point_embeddings_milvus(vector_client, cascaded_ids)
        except Exception as error:
            _logger.warning(
                "collect_source_embeddings_purge_failed",
                "独立向量库级联点位嵌入清理失败，将在后续巡检时忽略孤儿记录",
                source_id=str(source_id),
                point_total=len(cascaded_ids),
                error_type=type(error).__name__,
            )
        return
    if vector_session is None or vector_session is session:
        return
    try:
        await purge_point_embeddings(vector_session, cascaded_ids)
        await vector_session.commit()
    except Exception as error:
        await vector_session.rollback()
        _logger.warning(
            "collect_source_embeddings_purge_failed",
            "独立向量库级联点位嵌入清理失败，将在后续巡检时忽略孤儿记录",
            source_id=str(source_id),
            point_total=len(cascaded_ids),
            error_type=type(error).__name__,
        )


async def _audit_cascaded_points(
    session: AsyncSession, actor: audit.AuditActor, source_id: uuid.UUID
) -> list[uuid.UUID]:
    """记录随数据源级联删除的点位审计日志并返回被删点位标识列表。

    Args: session, actor, source_id。
    """
    after = None
    removed: list[uuid.UUID] = []
    while points := await point_crud.lock_source_page(
        session, source_id, after
    ):
        for point in points:
            removed.append(point.id)
            audit.record_configuration(
                session, actor, point, audit.ConfigurationChange("deleted")
            )
        await session.flush()
        after = points[-1].id
    return removed


async def require_source(
    session: AsyncSession, source_id: uuid.UUID, *, should_lock: bool = False
) -> CollectSource:
    """获取指定数据源，不存在时抛出未找到错误。

    Args: session, source_id, should_lock。
    """
    source = (
        await source_crud.get_for_update(session, source_id)
        if should_lock
        else await source_crud.get(session, source_id)
    )
    if source is None:
        raise SourceNotFound("数据源不存在")
    return source


def _validate_plc_profile(
    protocol: str,
    endpoint: str,
    options: Mapping[str, str],
    read_mode: str,
    poll_interval_ms: int,
    username: str | None,
    has_credential: bool,
) -> None:
    """校验 PLC 类协议数据源的安全配置约束。

    Args: protocol, endpoint, options, read_mode, poll_interval_ms,
        username, has_credential。
    """
    if protocol == "modbus_tcp":
        if (
            read_mode != READ_MODE_POLL
            or poll_interval_ms < MIN_MODBUS_POLL_INTERVAL_MS
        ):
            raise SourceInvalid("Modbus TCP 必须轮询，周期不得小于 1000ms")
        if username is not None or has_credential:
            raise SourceInvalid("Modbus TCP 不接受账号与口令")
        return
    if protocol == "s7":
        _validate_s7_profile(
            endpoint,
            options,
            read_mode,
            poll_interval_ms,
            username,
            has_credential,
        )


def _validate_s7_profile(
    endpoint: str,
    options: Mapping[str, str],
    read_mode: str,
    poll_interval_ms: int,
    username: str | None,
    has_credential: bool,
) -> None:
    """校验西门子 S7 数据源的轮询、端点与参数约束。

    Args: endpoint, options, read_mode, poll_interval_ms,
        username, has_credential。
    """
    if (
        read_mode != READ_MODE_POLL
        or poll_interval_ms < MIN_S7_POLL_INTERVAL_MS
    ):
        raise SourceInvalid("西门子 S7 必须轮询，周期不得小于 1000ms")
    if username is not None or has_credential:
        raise SourceInvalid("西门子 S7 采集不接受账号与口令")
    try:
        parse_s7_endpoint(endpoint)
    except S7ConfigInvalid as error:
        raise SourceInvalid(
            str(error),
            details=(
                FieldError(
                    field="endpoint",
                    code="invalid_s7_endpoint",
                    message=str(error),
                ),
            ),
        ) from error
    try:
        S7Options.from_options(options)
    except S7ConfigInvalid as error:
        raise SourceInvalid(
            str(error),
            details=(
                FieldError(
                    field="options_json",
                    code="invalid_s7_options",
                    message=str(error),
                ),
            ),
        ) from error


async def _commit(session: AsyncSession) -> None:
    """提交当前数据源变更事务。Args: session。"""
    await commit_before_receipt(session)


def _encrypted(
    cipher: SecretCipher, credential: SecretStr | None
) -> str | None:
    """对传入凭据执行加密处理。Args: cipher, credential。"""
    if credential is None:
        return None
    return cipher.encrypt(credential.get_secret_value())


async def _present(
    session: AsyncSession,
    source: CollectSource,
    *,
    options: Mapping[str, str] | None = None,
) -> SourceOut:
    """装配数据源统计信息并转换为对外响应对象。

    Args: session, source, options。
    """
    counts = await source_crud.point_counts(session, frozenset({source.id}))
    return to_source_out(
        source,
        point_count=counts.get(source.id, 0),
        options=options,
    )
