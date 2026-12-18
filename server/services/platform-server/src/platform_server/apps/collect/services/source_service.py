"""数据源管理面。事务边界在这一层：crud 不提交，api 不写业务。

⚠ 采集运行态一律在**事务外**补：它来自 collect schema 的另一条只读连接，
在业务事务里读它就是「事务内做外部 IO」（database-standard §6）。
"""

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
from lib.db import commit_before_receipt
from lib.errors.base import FieldError
from lib.logging import get_logger
from lib.web import Page, PageParams
from platform_server.apps.collect.crud import (
    point_crud,
    source_crud,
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
from platform_server.apps.collect.services.credentials import CredentialCipher
from platform_server.apps.collect.services.http_profile import (
    validate_http_source,
)
from platform_server.apps.collect.services.presenters import (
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
MIN_MODBUS_POLL_INTERVAL_MS = 1000
SOURCE_CODE_CONSTRAINT = "uq_collect_sources_code"


@dataclass(frozen=True)
class SourceContext:
    """数据源面的旁路依赖：运行态读侧与口令加解密器。"""

    states: SourceStateSource
    cipher: CredentialCipher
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
    """数据源列表。点位计数批量查，不逐行发查询。

    Args: session, context, filters（关键字、协议、启用态）, page, sort。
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
    """数据源详情。

    Args: session, context, source_id。
    """
    source = await require_source(session, source_id)
    presented = await _present(session, source)
    await release_read_transaction(session)
    return (await attach_runtime(context.states, [presented]))[0]


async def attach_runtime(
    states: SourceStateSource, items: Sequence[SourceOut]
) -> list[SourceOut]:
    """把采集运行态贴到一批出参上。读不到的一律「还不知道」。

    ⚠ 只在事务外调用：它打的是 collect schema 的另一条连接。
    Args: states, items。
    """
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
    """建数据源。编码撞了就 409，不静默改名。

    Args: session, context, payload, actor。
    """
    if _encrypted_connection(
        payload.protocol, payload.options_json, payload.is_enabled
    ):
        await require_client_certificate(context.bus)
    if await source_crud.get_by_code(session, payload.code) is not None:
        raise SourceCodeTaken(f"数据源编码已被占用：{payload.code}")
    _validate_plc_profile(
        payload.protocol,
        payload.endpoint,
        payload.options_json,
        payload.read_mode,
        payload.poll_interval_ms,
        payload.username,
        payload.credential is not None,
    )
    source = CollectSource(
        name=payload.name,
        code=payload.code,
        description=payload.description,
        protocol=payload.protocol,
        endpoint=payload.endpoint,
        username=payload.username,
        credential_enc=_encrypted(context.cipher, payload.credential),
        options_json=dict(payload.options_json),
        read_mode=payload.read_mode,
        poll_interval_ms=payload.poll_interval_ms,
        is_enabled=payload.is_enabled,
    )
    validate_http_source(source, context.cipher)
    source_crud.add(session, source)
    await _flush_new_source(session, payload.code)
    audit.record_configuration(
        session, actor, source, audit.ConfigurationChange("created")
    )
    presented = await _present(session, source)
    await _commit(session)
    _logger.info(
        "collect_source_created", "数据源已创建", source_id=str(source.id)
    )
    return (await attach_runtime(context.states, [presented]))[0]


async def _flush_new_source(session: AsyncSession, code: str) -> None:
    """落新数据源。并发撞上同编码按 409 收敛：查重那一步挡不住同时到的请求。

    Args: session, code。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        if violated_constraint(error) != SOURCE_CODE_CONSTRAINT:
            raise
        raise SourceCodeTaken(f"数据源编码已被占用：{code}") from error


def _encrypted_connection(
    protocol: str, options: Mapping[str, object], is_enabled: bool
) -> bool:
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
    """检查客户端证书前释放行锁。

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
    """改数据源。缺省的字段不动。

    Args: session, context, source_id, payload, actor。
    """
    source = await _source_for_update(session, context.bus, source_id, payload)
    before = audit.snapshot(source)
    changes = given_changes(payload)
    credential = changes.pop("credential", None)
    if "credential" in payload.model_fields_set:
        changes["credential_enc"] = _encrypted(context.cipher, credential)
    source_crud.apply_changes(source, changes)
    _validate_plc_profile(
        source.protocol,
        source.endpoint,
        {str(key): str(value) for key, value in source.options_json.items()},
        source.read_mode,
        source.poll_interval_ms,
        source.username,
        source.credential_enc is not None,
    )
    validate_http_source(source, context.cipher)
    audit.record_update(
        session, actor, source, before, payload.model_fields_set
    )
    await session.flush()
    presented = await _present(session, source)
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
) -> None:
    """删数据源。下面还有点位时拒绝；`is_forced` 连点位一起删。

    ⚠ 默认不级联删点位：点位一走，绑着它的大屏就悄悄失去数据源，而删除操作
    本身看起来完全成功。点位要一条条删，每条都过绑定检查。
    ⚠ `is_forced` 是显式跳过这道守卫：点位随外键 CASCADE 一起删，仍绑着它们
    的大屏引用就此失效——界面要在二次确认里把这句话说出来。
    Args: session, source_id, actor, is_forced。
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
    if point_count:
        await _audit_cascaded_points(session, actor, source.id)
    audit.record_configuration(
        session, actor, source, audit.ConfigurationChange("deleted")
    )
    await source_crud.delete(session, source)
    await _commit(session)


async def _audit_cascaded_points(
    session: AsyncSession, actor: audit.AuditActor, source_id: uuid.UUID
) -> None:
    """按主键分页记录待级联删除的点位。Args: session, actor, source_id。"""
    after = None
    while points := await point_crud.lock_source_page(
        session, source_id, after
    ):
        for point in points:
            audit.record_configuration(
                session, actor, point, audit.ConfigurationChange("deleted")
            )
        await session.flush()
        after = points[-1].id


async def require_source(
    session: AsyncSession, source_id: uuid.UUID, *, should_lock: bool = False
) -> CollectSource:
    """取数据源，取不到即 404。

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
    """拒绝会误导现场或超过 PLC 安全下限的配置。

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
    """校验西门子 S7 数据源的安全轮询下限、端点和参数。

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
    """就地提交。

    ⚠ 不能等依赖退出时再提交：计划变更通知紧跟在路由函数里发出，而 FastAPI 把
    「发响应」放在 yield 依赖的退出栈**里面**——不就地提交，collector 收到通知
    时重拉到的还是旧配置，而它不会再拉第二次。
    Args: session。
    """
    await commit_before_receipt(session)


def _encrypted(cipher: CredentialCipher, credential: object) -> str | None:
    """口令入库前加密；没给或清空就是 None。

    Args: cipher, credential（`SecretStr` 或 None）。
    """
    if not isinstance(credential, SecretStr):
        return None
    return cipher.encrypt(credential.get_secret_value())


async def _present(session: AsyncSession, source: CollectSource) -> SourceOut:
    counts = await source_crud.point_counts(session, frozenset({source.id}))
    return to_source_out(
        source,
        point_count=counts.get(source.id, 0),
    )
