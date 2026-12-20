"""构建全量采集计划并计算内容摘要版本号。"""

import hashlib
import json
from contextlib import aclosing
from typing import TYPE_CHECKING

from sqlalchemy.ext.asyncio import AsyncSession

from collectwire import CollectPlan, PlanSource
from platform_server.apps.collect.crud import point_crud, source_crud
from platform_server.apps.collect.models import CollectSource
from platform_server.apps.collect.services.credentials import CredentialCipher
from platform_server.apps.collect.services.presenters import (
    to_plan_point,
    to_plan_source,
)
from platform_server.apps.runtime_params.services import param_service

if TYPE_CHECKING:
    from uuid import UUID

    from collectwire import PlanPoint

PlanParams = dict[str, dict[str, bool | int | float]]


async def build_plan(
    session: AsyncSession, *, cipher: CredentialCipher
) -> CollectPlan:
    """构建已启用数据源的全量采集计划。Args: session, cipher。"""
    sources = await source_crud.list_all(session, is_enabled=True)
    grouped: dict[UUID, list[PlanPoint]] = {source.id: [] for source in sources}
    async with aclosing(
        point_crud.iter_for_plan(session, source_ids=grouped.keys())
    ) as rows:
        async for row in rows:
            grouped[row.source_id].append(to_plan_point(row))
    rendered = [
        to_plan_source(
            source,
            points=grouped.pop(source.id),
            password=_password_of(cipher, source),
        )
        for source in sources
    ]
    params = await param_service.overrides_for_plan(session)
    return CollectPlan(
        version=plan_version(rendered, params),
        sources=tuple(rendered),
        params=params,
    )


def _password_of(cipher: CredentialCipher, source: CollectSource) -> str | None:
    """解密数据源口令，未配置或不可用时返回 None。Args: cipher, source。"""
    if source.credential_enc is None:
        return None
    return cipher.decrypt(source.credential_enc)


def plan_version(sources: list[PlanSource], params: PlanParams) -> str:
    """根据计划内容与运行参数计算版本号摘要。Args: sources, params。"""
    payload = {
        "sources": [item.model_dump(mode="json") for item in sources],
        "params": params,
    }
    body = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(body.encode("utf-8")).hexdigest()
