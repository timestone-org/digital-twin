"""第三方 HTTP/HTTPS 报告连接的在线管理与运行态解析。"""

import base64
import json
import uuid
from collections.abc import Sequence
from typing import NoReturn, cast
from urllib.parse import urlsplit

from pydantic import SecretStr
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import DbErrorKind, classify_db_error, dialect_name_of
from lib.logging import get_logger
from platform_server.apps.collect.services import CredentialCipher
from platform_server.apps.report.crud import connections as connection_crud
from platform_server.apps.report.errors import (
    ReportConflict,
    ReportInvalid,
    ReportNotFound,
)
from platform_server.apps.report.models.entities import (
    ReportApiConnectionRecord,
)
from platform_server.apps.report.schemas.api_source import (
    ReportApiAuthType,
    ReportApiConnection,
    ReportApiConnectionCreateIn,
    ReportApiConnectionItemOut,
    ReportApiConnectionUpdateIn,
    ReportApiProbeIn,
    ReportApiProbeOut,
)
from platform_server.apps.report.schemas.jobs import ReportApiConnectionOut
from platform_server.apps.report.services import api_probe
from platform_server.apps.report.services.template_service import record_audit
from platform_server.settings import BDM_CONNECTION_CODE, Settings

_logger = get_logger("platform.report.connections")
_AUTH_TYPES: frozenset[str] = frozenset(  # 支持的连接认证类型集合
    {"none", "bearer", "api_key", "basic", "custom_headers"}
)


def _origin_of(url: str) -> str:
    """提取 URL 的协议、主机与非默认端口。Args: url。"""
    parsed = urlsplit(url)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    port = parsed.port
    default_port = 443 if scheme == "https" else 80
    suffix = "" if port is None or port == default_port else f":{port}"
    bracketed = f"[{host}]" if ":" in host else host
    return f"{scheme}://{bracketed}{suffix}"


def _allowed_origins(raw: str) -> frozenset[str]:
    """解析逗号分隔的允许出站源集合。Args: raw。"""
    items = [part.strip() for part in raw.split(",") if part.strip()]
    return frozenset(_origin_of(item) for item in items)


def _check_origin_allowed(base_url: str, settings: Settings) -> None:
    """校验连接地址是否符合出站白名单。Args: base_url, settings。"""
    allowed = _allowed_origins(settings.report_http_allowed_origins)
    if not allowed:
        return
    if _origin_of(base_url) not in allowed:
        raise ReportInvalid(
            "该接口地址不在允许的出站域名白名单内，请联系部署管理员"
        )


def _as_auth_type(raw: str) -> ReportApiAuthType:
    """将存储值收敛为合法认证类型。Args: raw。"""
    if raw == "bearer":
        return "bearer"
    if raw == "api_key":
        return "api_key"
    if raw == "basic":
        return "basic"
    if raw == "custom_headers":
        return "custom_headers"
    return "none"


def _to_item_out(
    record: ReportApiConnectionRecord,
) -> ReportApiConnectionItemOut:
    """将连接记录转换为对外响应对象。Args: record。"""
    return ReportApiConnectionItemOut(
        id=record.id,
        code=record.code,
        name=record.name,
        description=record.description,
        base_url=record.base_url,
        auth_type=_as_auth_type(record.auth_type),
        auth_header_name=record.auth_header_name,
        username=record.username,
        has_credential=bool(record.credential_enc),
        headers=dict(record.headers_json or {}),
        is_enabled=record.is_enabled,
        origin="database",
        row_version=record.row_version,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def _env_items(settings: Settings) -> list[ReportApiConnectionItemOut]:
    """构建部署级连接的对外列表项。Args: settings。"""
    declared_codes = {item.code for item in settings.report_api_connections}
    return [
        ReportApiConnectionItemOut(
            code=item.code,
            name=item.name,
            base_url=None,
            auth_type="custom_headers" if item.headers else "none",
            has_credential=bool(item.headers),
            is_enabled=True,
            origin=(
                "bdm"
                if item.code == BDM_CONNECTION_CODE
                and item.code not in declared_codes
                else "env"
            ),
        )
        for item in settings.report_connections
    ]


def _apply_custom_headers(headers: dict[str, SecretStr], secret: str) -> None:
    """将自定义请求头 JSON 合并入请求头映射。Args: headers, secret。"""
    try:
        parsed: object = json.loads(secret)
    except ValueError:
        return
    if not isinstance(parsed, dict):
        return
    for key, value in cast(dict[object, object], parsed).items():
        if isinstance(key, str) and isinstance(value, str):
            headers[key] = SecretStr(value)


def _build_runtime_headers(
    record: ReportApiConnectionRecord, cipher: CredentialCipher
) -> dict[str, SecretStr]:
    """构建运行期出站请求头。Args: record, cipher。"""
    headers: dict[str, SecretStr] = {
        key: SecretStr(value)
        for key, value in (record.headers_json or {}).items()
    }
    if record.auth_type == "none" or not record.credential_enc:
        return headers
    secret = cipher.decrypt(record.credential_enc)
    if secret is None:
        _logger.error(
            "report_connection_credential_undecryptable",
            "报告 HTTP 连接凭据解不开，按未配置凭据执行",
            code=record.code,
        )
        return headers
    if record.auth_type == "bearer":
        headers["Authorization"] = SecretStr(f"Bearer {secret}")
    elif record.auth_type == "api_key":
        header_name = (record.auth_header_name or "X-API-Key").strip()
        headers[header_name] = SecretStr(secret)
    elif record.auth_type == "basic":
        raw_pair = f"{record.username or ''}:{secret}".encode()
        encoded = base64.b64encode(raw_pair).decode("ascii")
        headers["Authorization"] = SecretStr(f"Basic {encoded}")
    elif record.auth_type == "custom_headers":
        _apply_custom_headers(headers, secret)
    return headers


async def list_connections(
    session: AsyncSession, settings: Settings
) -> list[ReportApiConnectionItemOut]:
    """列出部署级与在线管理的全部连接，隐藏敏感凭据。

    Args: session, settings。
    """
    env = _env_items(settings)
    env_codes = {item.code for item in env}
    db_rows = await connection_crud.list_all(session)
    db_items = [
        _to_item_out(row) for row in db_rows if row.code not in env_codes
    ]
    return [*env, *db_items]


async def list_runtime_summaries(
    session: AsyncSession | None, settings: Settings
) -> list[ReportApiConnectionOut]:
    """返回供选择使用的精简连接摘要列表。Args: session, settings。"""
    env = [
        ReportApiConnectionOut(code=item.code, name=item.name)
        for item in settings.report_connections
    ]
    if session is None:
        return env
    seen = {item.code for item in env}
    db_rows = await connection_crud.list_all(session, is_enabled_only=True)
    for row in db_rows:
        if row.code not in seen:
            env.append(ReportApiConnectionOut(code=row.code, name=row.name))
            seen.add(row.code)
    return env


async def resolve_runtime_connections(
    session: AsyncSession,
    settings: Settings,
    cipher: CredentialCipher,
) -> tuple[ReportApiConnection, ...]:
    """合并部署级与数据库启用的运行时连接；部署同名项优先。

    Args: session, settings, cipher。
    """
    env = list(settings.report_connections)
    seen = {item.code for item in env}
    db_rows = await connection_crud.list_all(session, is_enabled_only=True)
    for row in db_rows:
        if row.code in seen:
            continue
        allowed = _allowed_origins(settings.report_http_allowed_origins)
        if allowed and _origin_of(row.base_url) not in allowed:
            continue
        env.append(
            ReportApiConnection(
                code=row.code,
                name=row.name,
                base_url=row.base_url,
                headers=_build_runtime_headers(row, cipher),
            )
        )
        seen.add(row.code)
    return tuple(env)


def _safe_snapshot(record: ReportApiConnectionRecord) -> dict[str, object]:
    """生成不含敏感凭据的审计快照。Args: record。"""
    return {
        "code": record.code,
        "name": record.name,
        "base_url": record.base_url,
        "auth_type": record.auth_type,
        "has_credential": bool(record.credential_enc),
        "is_enabled": record.is_enabled,
    }


async def create_connection(
    session: AsyncSession,
    payload: ReportApiConnectionCreateIn,
    *,
    actor: str,
    settings: Settings,
    cipher: CredentialCipher,
) -> ReportApiConnectionItemOut:
    """新建在线管理的第三方 HTTP/HTTPS 连接。

    Args: session, payload, actor, settings, cipher。
    """
    _check_origin_allowed(payload.base_url, settings)
    env_codes = {item.code for item in settings.report_connections}
    if payload.code in env_codes:
        raise ReportConflict("该连接编码已被系统部署连接占用，请更换编码")
    encrypted = (
        cipher.encrypt(payload.credential.get_secret_value())
        if payload.credential is not None and payload.auth_type != "none"
        else None
    )
    record = ReportApiConnectionRecord(
        code=payload.code,
        name=payload.name,
        description=payload.description,
        base_url=payload.base_url,
        auth_type=payload.auth_type,
        auth_header_name=payload.auth_header_name,
        username=payload.username,
        credential_enc=encrypted,
        headers_json=dict(payload.headers),
        is_enabled=payload.is_enabled,
        created_by=actor,
    )
    try:
        saved = await connection_crud.create(session, record)
    except DBAPIError as error:
        _raise_connection_db_error(session, error)
    record_audit(
        session,
        actor,
        "api_connection_created",
        saved.id,
        (None, _safe_snapshot(saved)),
    )
    return _to_item_out(saved)


async def update_connection(
    session: AsyncSession,
    connection_id: uuid.UUID,
    payload: ReportApiConnectionUpdateIn,
    *,
    actor: str,
    settings: Settings,
    cipher: CredentialCipher,
) -> ReportApiConnectionItemOut:
    """按乐观版本更新在线管理的连接。

    Args: session, connection_id, payload, actor, settings, cipher。
    """
    record = await connection_crud.get_by_id(
        session, connection_id, should_lock=True
    )
    if record is None:
        raise ReportNotFound("报告 API 连接不存在")
    if record.row_version != payload.expected_version:
        raise ReportConflict("连接已被他人修改，请刷新后重试")
    before = _safe_snapshot(record)
    _apply_updates(record, payload, settings, cipher)
    record.row_version += 1
    try:
        await session.flush()
    except DBAPIError as error:
        _raise_connection_db_error(session, error)
    record_audit(
        session,
        actor,
        "api_connection_updated",
        record.id,
        (before, _safe_snapshot(record)),
    )
    return _to_item_out(record)


def _apply_updates(
    record: ReportApiConnectionRecord,
    payload: ReportApiConnectionUpdateIn,
    settings: Settings,
    cipher: CredentialCipher,
) -> None:
    """将更新字段应用到连接记录并校验完整性。

    Args: record, payload, settings, cipher。
    """
    if payload.base_url is not None:
        _check_origin_allowed(payload.base_url, settings)
        record.base_url = payload.base_url
    if payload.name is not None:
        record.name = payload.name
    if "description" in payload.model_fields_set:
        record.description = payload.description
    if payload.headers is not None:
        record.headers_json = dict(payload.headers)
    if payload.is_enabled is not None:
        record.is_enabled = payload.is_enabled
    if payload.auth_type is not None:
        record.auth_type = payload.auth_type
    if "auth_header_name" in payload.model_fields_set:
        record.auth_header_name = payload.auth_header_name
    if "username" in payload.model_fields_set:
        record.username = payload.username
    if payload.auth_type == "none" or payload.should_clear_credential:
        record.credential_enc = None
    elif payload.credential is not None:
        record.credential_enc = cipher.encrypt(
            payload.credential.get_secret_value()
        )
    if record.auth_type != "none" and not record.credential_enc:
        raise ReportInvalid("所选认证方式必须提供凭据")
    if record.auth_type == "basic" and not (record.username or "").strip():
        raise ReportInvalid("Basic 认证必须填写用户名")


def _raise_connection_db_error(
    session: AsyncSession, error: DBAPIError
) -> NoReturn:
    """将报告连接写入时的数据库完整性错误映射为业务异常。

    Args: session, error。
    """
    classified = classify_db_error(error, dialect_name=dialect_name_of(session))
    if classified.kind == DbErrorKind.UNIQUE_VIOLATION:
        raise ReportConflict("报告 API 连接编码已存在") from error
    if classified.kind == DbErrorKind.CHECK_VIOLATION:
        raise ReportInvalid("报告 API 连接参数不符合约束要求") from error
    raise error


async def delete_connection(
    session: AsyncSession, connection_id: uuid.UUID, *, actor: str
) -> None:
    """删除在线管理的连接。Args: session, connection_id, actor。"""
    record = await connection_crud.get_by_id(session, connection_id)
    if record is None:
        return
    before = _safe_snapshot(record)
    await connection_crud.delete(session, record)
    record_audit(
        session, actor, "api_connection_deleted", connection_id, (before, None)
    )


def merge_connections(
    first: Sequence[ReportApiConnection], second: Sequence[ReportApiConnection]
) -> tuple[ReportApiConnection, ...]:
    """合并两组运行时连接，前组同名优先。Args: first, second。"""
    seen: set[str] = set()
    merged: list[ReportApiConnection] = []
    for item in (*first, *second):
        if item.code not in seen:
            merged.append(item)
            seen.add(item.code)
    return tuple(merged)


async def probe_connection_source(
    session: AsyncSession,
    payload: ReportApiProbeIn,
    *,
    settings: Settings,
    cipher: CredentialCipher,
) -> ReportApiProbeOut:
    """探测指定连接的数据来源配置。Args: session, payload, settings, cipher。"""
    connections = await resolve_runtime_connections(session, settings, cipher)
    await session.commit()
    return await api_probe.probe_api_source(
        payload, connections, settings.dataset_bucket_timezone
    )
