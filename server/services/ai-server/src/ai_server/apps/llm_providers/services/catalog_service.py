"""构建供消费方使用的模型供应商全量目录与内容摘要。"""

import hashlib
import json
from typing import Any

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from ai_server.apps.llm_providers import crud
from ai_server.apps.llm_providers.models import LlmProvider
from ai_server.apps.llm_providers.services.provider_service import (
    models_of,
)
from lib.crypto import SecretCipher
from lib.logging import get_logger

_logger = get_logger("platform.llm_providers.catalog")

VERSION_CHARS = 16  # 目录内容摘要截断长度


class CatalogModelOut(BaseModel):
    """目录中单个模型的传输结构。"""

    model_config = ConfigDict(frozen=True)

    name: str
    kind: str
    has_vision: bool
    dimensions: int | None
    knowledge_reasoning_effort: str | None = None


class CatalogProviderOut(BaseModel):
    """目录中单个供应商的内部传输结构。"""

    model_config = ConfigDict(frozen=True)

    id: str
    name: str
    kind: str
    base_url: str  # 无端点形态为空串
    api_key: str
    is_enabled: bool
    extra_body: dict[str, Any] | None
    options: dict[str, Any] | None
    models: list[CatalogModelOut]


class CatalogAssignmentOut(BaseModel):
    """目录中单条用途分配的传输结构。"""

    model_config = ConfigDict(frozen=True)

    purpose: str
    provider_id: str
    model_name: str


class CatalogOut(BaseModel):
    """全量模型供应商目录响应结构。"""

    model_config = ConfigDict(frozen=True)

    version: str
    providers: list[CatalogProviderOut] = Field(
        default_factory=list[CatalogProviderOut]
    )
    assignments: list[CatalogAssignmentOut] = Field(
        default_factory=list[CatalogAssignmentOut]
    )


async def build_catalog(
    session: AsyncSession, *, cipher: SecretCipher | None
) -> CatalogOut:
    """构建当前全量供应商目录。Args: session, cipher。"""
    if cipher is None:
        return CatalogOut(version="")
    providers = [
        one
        for one in (
            _provider_out(row, cipher)
            for row in await crud.provider.list_all(session)
        )
        if one is not None
    ]
    assignments = [
        CatalogAssignmentOut(
            purpose=row.purpose,
            provider_id=str(row.provider_id),
            model_name=row.model_name,
        )
        for row in await crud.assignment.list_all(session)
    ]
    return CatalogOut(
        version=_version(providers, assignments),
        providers=providers,
        assignments=assignments,
    )


async def resolve_purpose_catalog(
    session: AsyncSession,
    primary: str,
    *,
    fallback: str | None = None,
    cipher: SecretCipher | None,
) -> CatalogOut:
    """按主备用途仅读取并解密所选单条分配对应的目录子集。

    Args: session, primary, fallback, cipher。
    """
    if cipher is None:
        return CatalogOut(version="")
    purposes = (primary,) if fallback is None else (primary, fallback)
    by_purpose = {
        assignment.purpose: (assignment, provider)
        for assignment, provider in await crud.assignment.for_purposes(
            session, purposes
        )
    }
    chosen = by_purpose.get(primary)
    if chosen is None and fallback is not None:
        chosen = by_purpose.get(fallback)
    if chosen is None:
        return CatalogOut(version="")
    assignment, provider = chosen
    assignments = [
        CatalogAssignmentOut(
            purpose=assignment.purpose,
            provider_id=str(assignment.provider_id),
            model_name=assignment.model_name,
        )
    ]
    if not provider.is_enabled:
        return CatalogOut(version="", providers=[], assignments=assignments)
    provider_out = _provider_out(provider, cipher)
    providers = [] if provider_out is None else [provider_out]
    return CatalogOut(
        version="",
        providers=providers,
        assignments=assignments,
    )


def _provider_out(
    row: LlmProvider, cipher: SecretCipher
) -> CatalogProviderOut | None:
    """将供应商记录转换为目录条目，密钥无法解密时忽略。Args: row, cipher。"""
    api_key = ""
    if row.api_key_enc is not None:
        decrypted = cipher.decrypt(row.api_key_enc)
        if decrypted is None:
            _logger.error(
                "llm_provider_key_undecryptable",
                "这一路的密钥解不开（换过加密密钥），本轮不下发，请重填密钥",
                provider=row.name,
            )
            return None
        api_key = decrypted
    return CatalogProviderOut(
        id=str(row.id),
        name=row.name,
        kind=row.kind,
        base_url=row.base_url or "",
        api_key=api_key,
        is_enabled=row.is_enabled,
        extra_body=row.extra_body_json,
        options=row.options_json,
        models=[
            CatalogModelOut(
                name=one.name,
                kind=one.kind,
                has_vision=one.has_vision,
                dimensions=one.dimensions,
                knowledge_reasoning_effort=one.knowledge_reasoning_effort,
            )
            for one in models_of(row)
        ],
    )


def _version(
    providers: list[CatalogProviderOut],
    assignments: list[CatalogAssignmentOut],
) -> str:
    """计算目录内容摘要（不含密钥）。Args: providers, assignments。"""
    body = {
        "providers": [one.model_dump(exclude={"api_key"}) for one in providers],
        "assignments": [one.model_dump() for one in assignments],
    }
    compact = json.dumps(body, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(compact.encode("utf-8")).hexdigest()[:VERSION_CHARS]
