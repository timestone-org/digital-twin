"""供应商的读写编排。事务边界在本层：crud 只写不提交（database-standard §6）。

⚠ 密钥在这一层加密落库、只以尾巴几位出门。解不开的密文（换过加密密钥）按
「没配」处理并响亮记日志——那时目录里这一路不下发，界面上要重填一次密钥。
"""

import uuid
from collections.abc import Sequence
from typing import Any, Protocol, cast
from urllib.parse import urlsplit

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.enums import (
    PROVIDER_KIND_FUNASR,
    PurposeSpec,
    provider_kind_of,
    purpose_of,
)
from ai_server.apps.llm_providers.errors import (
    LlmProviderInUse,
    LlmProviderNameTaken,
    LlmProviderNotFound,
    LlmProviderShapeRejected,
)
from ai_server.apps.llm_providers.models import LlmProvider
from ai_server.apps.llm_providers.models.provider import (
    API_KEY_HINT_CHARS,
)
from ai_server.apps.llm_providers.rules import shape_mismatch
from ai_server.apps.llm_providers.schemas import (
    LlmModelIn,
    LlmModelOut,
    LlmProviderIn,
    LlmProviderOut,
    LlmProviderUpdateIn,
)
from lib.crypto import SecretCipher
from lib.logging import get_logger

_logger = get_logger("platform.llm_providers")

NAME_CONSTRAINT = "uq_llm_providers_name"
ASSIGNMENT_PROVIDER_FK = "fk_llm_assignments_provider_id"


class ModelLike(Protocol):
    """判一个模型配不配得上某个用途要看的三格。"""

    @property
    def name(self) -> str: ...

    @property
    def kind(self) -> str: ...

    @property
    def has_vision(self) -> bool: ...


def assignment_mismatch(
    spec: PurposeSpec,
    provider_name: str,
    models: Sequence[ModelLike],
    name: str,
) -> str | None:
    """这一路的模型清单里有没有这个模型、它配不配得上这个用途。

    ⚠ 分配与改模型清单共用这一份：只在分配时判，改清单时就能把一个已分配的
    模型改没、改种类或去掉看图能力，界面仍显示已分配而消费方悄悄回落。
    Args: spec, provider_name, models, name。
    """
    model = next((one for one in models if one.name == name), None)
    if model is None:
        return f"「{provider_name}」上没有登记模型「{name}」"
    if model.kind != spec.kind:
        return f"「{name}」是{model.kind}模型，配不上这个用途"
    if spec.is_vision_required and not model.has_vision:
        return f"「{name}」不接图，配不上看图这个用途"
    return None


def key_hint(api_key: str) -> str:
    """密钥尾巴几位，前面打码。⚠ 只够认出「是哪一把」，不够猜。

    Args: api_key。
    """
    if len(api_key) <= API_KEY_HINT_CHARS:
        return "…" + "*" * len(api_key)
    return f"…{api_key[-API_KEY_HINT_CHARS:]}"


def models_json_of(
    models: list[LlmModelIn], previous: Sequence[LlmModelOut] = ()
) -> list[dict[str, Any]]:
    """入参的模型清单摊成落库的形状。

    Args: models。
    """
    inherited = {
        one.name: one.knowledge_reasoning_effort
        for one in previous
        if one.kind == "chat"
    }
    return [
        {
            "name": one.name,
            "knowledge_reasoning_effort": (
                inherited.get(one.name)
                if one.kind == "chat"
                and "knowledge_reasoning_effort" not in one.model_fields_set
                else one.knowledge_reasoning_effort
            ),
            "kind": one.kind,
            "has_vision": one.has_vision,
            "dimensions": one.dimensions,
        }
        for one in models
    ]


def models_of(row: LlmProvider) -> list[LlmModelOut]:
    """库里那一格摊成出参。⚠ 不成形的条目跳过而不是抛：一条坏数据不该让整个
    列表 500，而写入侧已经按 schema 校验过。

    Args: row。
    """
    found: list[LlmModelOut] = []
    for item in cast("list[object]", row.models_json):
        if not isinstance(item, dict):
            continue
        fields = cast("dict[str, Any]", item)
        name = fields.get("name")
        kind = fields.get("kind")
        if not isinstance(name, str) or not isinstance(kind, str):
            continue
        dimensions = fields.get("dimensions")
        found.append(
            LlmModelOut(
                name=name,
                kind=kind,
                has_vision=bool(fields.get("has_vision", False)),
                knowledge_reasoning_effort=fields.get(
                    "knowledge_reasoning_effort"
                ),
                dimensions=dimensions if isinstance(dimensions, int) else None,
            )
        )
    return found


def provider_out(row: LlmProvider, assigned: list[str]) -> LlmProviderOut:
    """一行摊成出参。⚠ 密钥不在里面，也永远不该在。

    Args: row, assigned（指着它的用途码）。
    """
    return LlmProviderOut(
        id=row.id,
        name=row.name,
        kind=row.kind,
        # ⚠ 没有端点的那些形态在库里是 NULL，对外摊成空串：出参的形状不随
        # 形态变，前端才不必为一格地址写两条分支
        base_url=row.base_url or "",
        api_key_hint=row.api_key_hint,
        is_enabled=row.is_enabled,
        extra_body=row.extra_body_json,
        options=row.options_json,
        models=models_of(row),
        notes=row.notes,
        assigned_purposes=assigned,
        updated_by=row.updated_by,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


async def list_providers(
    session: AsyncSession, *, offset: int, limit: int
) -> tuple[list[LlmProviderOut], int]:
    """列一页供应商与总数。

    Args: session, offset, limit。
    """
    rows, total = await crud.provider.list_page(
        session, offset=offset, limit=limit
    )
    assigned = _assigned_map(await crud.assignment.list_all(session))
    return [provider_out(one, assigned.get(one.id, [])) for one in rows], total


async def read_provider(
    session: AsyncSession, provider_id: uuid.UUID
) -> LlmProviderOut:
    """取一路供应商。

    Args: session, provider_id。
    """
    row = await _row(session, provider_id)
    return provider_out(
        row, await crud.assignment.purposes_of(session, provider_id)
    )


async def create_provider(
    session: AsyncSession,
    body: LlmProviderIn,
    *,
    cipher: SecretCipher,
    actor: str,
) -> LlmProviderOut:
    """建一路供应商。名字撞了给 409。

    Args: session, body, cipher, actor。
    """
    if await crud.provider.by_name(session, body.name) is not None:
        raise LlmProviderNameTaken(f"已经有一路叫「{body.name}」的供应商")
    secret = None if body.api_key is None else body.api_key.get_secret_value()
    row = crud.provider.add(
        session,
        LlmProvider(
            name=body.name,
            kind=body.kind,
            base_url=_stored_url(body.kind, body.base_url),
            api_key_enc=None if secret is None else cipher.encrypt(secret),
            api_key_hint="" if secret is None else key_hint(secret),
            is_enabled=body.is_enabled,
            extra_body_json=body.extra_body,
            options_json=body.options,
            models_json=models_json_of(body.models),
            notes=body.notes,
            updated_by=actor,
        ),
    )
    # ⚠ flush 不 commit：事务由依赖注入收口，提前 commit 取 id
    # 会把一次写拆成两段
    await _flush_named(session, body.name)
    _logger.info("llm_provider_created", "新建了一路模型供应商", actor=actor)
    return provider_out(row, [])


async def update_provider(
    session: AsyncSession,
    provider_id: uuid.UUID,
    body: LlmProviderUpdateIn,
    *,
    cipher: SecretCipher,
    actor: str,
) -> LlmProviderOut:
    """改一路供应商。只动带了的字段。

    Args: session, provider_id, body, cipher, actor。
    """
    row = await _row(session, provider_id)
    rejected = _shape_rejected(row, body)
    if rejected is not None:
        raise LlmProviderShapeRejected(rejected)
    if (
        body.base_url is not None
        and row.api_key_enc is not None
        and body.api_key is None
        and _origin_changed(row.base_url, _stored_url(row.kind, body.base_url))
    ):
        raise LlmProviderShapeRejected(
            "修改供应商端点源站时必须重新填写 API 密钥"
        )
    if body.name is not None and body.name != row.name:
        if await crud.provider.by_name(session, body.name) is not None:
            raise LlmProviderNameTaken(f"已经有一路叫「{body.name}」的供应商")
        row.name = body.name
    if body.models is not None:
        await _raise_if_orphaning(session, row, body.models)
    _apply_plain_fields(row, body)
    if body.api_key is not None:
        secret = body.api_key.get_secret_value()
        row.api_key_enc = cipher.encrypt(secret)
        row.api_key_hint = key_hint(secret)
    row.updated_by = actor
    await _flush_named(session, row.name)
    _logger.info("llm_provider_updated", "改了一路模型供应商", actor=actor)
    return provider_out(
        row, await crud.assignment.purposes_of(session, provider_id)
    )


async def _raise_if_orphaning(
    session: AsyncSession, row: LlmProvider, models: Sequence[ModelLike]
) -> None:
    """新的模型清单会不会让指着这一路的用途落空；会就 409。

    ⚠ 只拦这次改出来的落空：表单每次都整份带上模型清单，存量里本就指空的
    分配也拦的话，这一路连换密钥、改名都存不进去。
    Args: session, row, models（新清单）。
    """
    current = models_of(row)
    for assigned in await crud.assignment.for_provider(session, row.id):
        spec = purpose_of(assigned.purpose)
        if spec is None:
            continue
        rejected = assignment_mismatch(
            spec, row.name, models, assigned.model_name
        )
        was_valid = (
            assignment_mismatch(spec, row.name, current, assigned.model_name)
            is None
        )
        if rejected is not None and was_valid:
            raise LlmProviderInUse(
                f"用途「{spec.label}」指着「{assigned.model_name}」，"
                f"改完后{rejected}——先把这个用途改指别处"
            )


async def delete_provider(
    session: AsyncSession, provider_id: uuid.UUID, *, actor: str
) -> None:
    """删一路供应商。还被用途指着就 409——先把用途改指别处。

    Args: session, provider_id, actor。
    """
    row = await _row(session, provider_id)
    if await crud.assignment.count_for(session, provider_id) > 0:
        raise LlmProviderInUse("这一路还被某个用途指着，先把那些用途改指别处")
    await crud.provider.delete(session, row)
    # ⚠ 必须显式 flush 并捕获外键冲突：否则并发分配后会在提交阶段抛 500，
    # 且删除日志会误记为成功。
    try:
        await session.flush()
    except IntegrityError as error:
        if _constraint_name(error) != ASSIGNMENT_PROVIDER_FK:
            raise
        raise LlmProviderInUse(
            "这一路还被某个用途指着，先把那些用途改指别处"
        ) from error
    _logger.info("llm_provider_deleted", "删了一路模型供应商", actor=actor)


async def stored_api_key(
    session: AsyncSession, provider_id: uuid.UUID, *, cipher: SecretCipher
) -> tuple[str, str, str]:
    """取一路的端点与解开的密钥，给「按已存的密钥探一次」用。

    ⚠ 只给探测这一条路用，绝不摊进任何出参。解不开时给空串，探测会如实报
    「拒绝了这把密钥」。
    ⚠ 取完就放掉只读事务：调用方接着要等上游探测，不能握着连接等
    （database-standard §6）。

    Args: session, provider_id, cipher。
    """
    row = await _row(session, provider_id)
    if row.base_url is None or (
        row.api_key_enc is None and row.kind != PROVIDER_KIND_FUNASR
    ):
        raise LlmProviderShapeRejected("这一路没有端点，探不了")
    key = "" if row.api_key_enc is None else cipher.decrypt(row.api_key_enc)
    if key is None and row.kind == PROVIDER_KIND_FUNASR:
        raise LlmProviderShapeRejected("密钥无法解密，请重新填写 API 密钥")
    stored = row.kind, row.base_url, key or ""
    await session.rollback()
    return stored


def _constraint_name(error: IntegrityError) -> str | None:
    cause = getattr(error.orig, "__cause__", None)
    found = getattr(cause, "constraint_name", None)
    if isinstance(found, str):
        return found
    direct = getattr(error.orig, "constraint_name", None)
    return direct if isinstance(direct, str) else None


async def _flush_named(session: AsyncSession, name: str) -> None:
    """落这一路。并发撞上同名按 409 收敛：查重那一步挡不住同时到的请求。

    Args: session, name。
    """
    try:
        await session.flush()
    except IntegrityError as error:
        if _constraint_name(error) != NAME_CONSTRAINT:
            raise
        raise LlmProviderNameTaken(f"已经有一路叫「{name}」的供应商") from error


def _apply_plain_fields(row: LlmProvider, body: LlmProviderUpdateIn) -> None:
    """把不涉及密钥的几格盖到行上。

    Args: row, body。
    """
    if body.base_url is not None:
        row.base_url = _stored_url(row.kind, body.base_url)
    if "options" in body.model_fields_set:
        row.options_json = body.options
    if body.is_enabled is not None:
        row.is_enabled = body.is_enabled
    if "extra_body" in body.model_fields_set:
        row.extra_body_json = body.extra_body
    if body.models is not None:
        row.models_json = models_json_of(body.models, models_of(row))
    if body.notes is not None:
        row.notes = body.notes


_DEFAULT_PLAINTEXT_PORT = 80
_DEFAULT_TLS_PORT = 443
_DEFAULT_PORTS: dict[str, int] = {
    "http": _DEFAULT_PLAINTEXT_PORT,
    "https": _DEFAULT_TLS_PORT,
    "ws": _DEFAULT_PLAINTEXT_PORT,
    "wss": _DEFAULT_TLS_PORT,
}
_TLS_UPGRADE_PAIRS: frozenset[tuple[str, str]] = frozenset(
    {("http", "https"), ("ws", "wss")}
)


def _origin_of(url: str | None) -> tuple[str, str, int] | None:
    """提取 URL 的归一化源站三元组 `(scheme, host, port)`。Args: url。"""
    if not url:
        return None
    parsed = urlsplit(url)
    scheme = parsed.scheme.casefold()
    port = parsed.port or _DEFAULT_PORTS.get(scheme, 0)
    return (scheme, (parsed.hostname or "").casefold(), port)


def _origin_changed(old_url: str | None, new_url: str | None) -> bool:
    """判断是否跨源变更；同主机默认端口升 TLS（http→https / ws→wss）放行。

    Args: old_url, new_url。
    """
    old_origin = _origin_of(old_url)
    new_origin = _origin_of(new_url)
    if old_origin == new_origin:
        return False
    if old_origin is None or new_origin is None:
        return True
    old_scheme, old_host, old_port = old_origin
    new_scheme, new_host, new_port = new_origin
    # ⚠ 同主机默认明文端口升级到默认 TLS 端口严格增强传输安全，保留原密钥；
    # 换主机、换端口或 TLS 降级一律按跨源拦截。
    return not (
        old_host == new_host
        and old_host != ""
        and (old_scheme, new_scheme) in _TLS_UPGRADE_PAIRS
        and old_port == _DEFAULT_PLAINTEXT_PORT
        and new_port == _DEFAULT_TLS_PORT
    )


def _stored_url(kind: str, url: str | None) -> str | None:
    """保留 WebSocket 完整路径，规范化 HTTP 端点根。Args: kind, url。"""
    return (
        url if url is None or kind == PROVIDER_KIND_FUNASR else url.rstrip("/")
    )


def _shape_rejected(row: LlmProvider, body: LlmProviderUpdateIn) -> str | None:
    """改完之后这一路还配不配得上它的形态。

    ⚠ 按**改完的样子**判而不是按传进来的几格：只传 models 的那一次也可能
    让一路 Codex 上多出一个嵌入模型，而那个模型没有任何一侧读得到。

    Args: row, body。
    """
    spec = provider_kind_of(row.kind)
    # pragma 理由：库里那一格由 CHECK 约束拦着
    if spec is None:  # pragma: no cover
        return None
    models = models_of(row) if body.models is None else body.models
    options = (
        body.options if "options" in body.model_fields_set else row.options_json
    )
    return shape_mismatch(
        spec,
        base_url=body.base_url or row.base_url,
        has_api_key=body.api_key is not None or row.api_key_enc is not None,
        model_kinds=[one.kind for one in models],
        options=options,
        models=models,
    )


async def _row(session: AsyncSession, provider_id: uuid.UUID) -> LlmProvider:
    row = await crud.provider.get(session, provider_id)
    if row is None:
        raise LlmProviderNotFound("没有这一路供应商")
    return row


def _assigned_map(rows: list[Any]) -> dict[uuid.UUID, list[str]]:
    """按供应商 id 归拢指着它的用途码。

    Args: rows（分配行）。
    """
    found: dict[uuid.UUID, list[str]] = {}
    for one in rows:
        found.setdefault(one.provider_id, []).append(one.purpose)
    return found
