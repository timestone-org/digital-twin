"""管理平台来源的元数据和解绑，保留已经登记的知识资料。"""

import uuid

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_server.apps.knowledge import crud
from knowledge_server.apps.knowledge.errors import (
    SourceIdentityInUse,
    SourceNotEditable,
    SourceNotFound,
)
from knowledge_server.apps.knowledge.models import KnowledgeSource
from knowledge_server.apps.knowledge.schemas import SourceOut
from knowledge_server.apps.knowledge.schemas.source_config import (
    PlatformSourceConfig,
    PlatformSourcePreview,
    check_platform_source_path,
)
from knowledge_server.apps.knowledge.schemas.source_patch import (
    SourceMetadataIn,
)
from knowledge_server.apps.knowledge.services.library_service import (
    read_base,
    source_out,
)
from knowledge_server.apps.knowledge.services.sources import (
    PLATFORM_KIND,
    PlatformSource,
    SourceUnavailable,
)
from knowledge_server.apps.knowledge.services.sources import (
    KnowledgeSource as SourceAdapter,
)
from knowledge_server.apps.knowledge.services.sync_service import Sessions
from lib.errors import ValidationFailed
from lib.utils.timeutils import utcnow


async def preview(
    sessions: Sessions,
    sources: tuple[SourceAdapter, ...],
    base_id: uuid.UUID,
    config: PlatformSourceConfig,
) -> PlatformSourcePreview:
    """确认目标知识库存在后试读平台来源样例。

    Args: sessions, sources, base_id, config。
    """
    async with sessions() as session:
        await read_base(session, base_id)
    for adapter in sources:
        if isinstance(adapter, PlatformSource):
            return await adapter.preview(config)
    raise SourceUnavailable("当前部署无法读取平台来源")


async def _platform_source(
    session: AsyncSession, source_id: uuid.UUID
) -> KnowledgeSource:
    """获取并校验可管理的平台来源记录。

    Args: session, source_id。
    """
    row = await crud.source.get_source(
        session, source_id, is_locked=True, should_include_detached=True
    )
    if row is None:
        raise SourceNotFound("平台来源不存在")
    if row.kind != PLATFORM_KIND:
        raise SourceNotEditable("上传来源随知识库管理")
    return row


def _identity(config: PlatformSourceConfig) -> tuple[str, str]:
    """提取平台来源的路径与记录标识字段。

    Args: config。
    """
    return config.path, config.id_field or "row_id"


async def update(
    session: AsyncSession,
    source_id: uuid.UUID,
    fields: SourceMetadataIn,
) -> SourceOut:
    """更新平台来源的名称及指定配置字段。Args: session, source_id, fields。"""
    row = await _platform_source(session, source_id)
    if row.detached_at is not None:
        raise SourceNotFound("平台来源已解绑")
    has_imported = source_id in await crud.source.imported_sources(
        session, [source_id]
    )
    if fields.config is not None:
        changes = fields.config.model_dump(exclude_unset=True)
        try:
            before = PlatformSourceConfig.model_validate(row.config_json)
            after = PlatformSourceConfig.model_validate(
                {**before.model_dump(), **changes}
            )
        except ValidationError as error:
            raise ValidationFailed(
                "平台来源配置无效，请检查路径与字段"
            ) from error
        check_platform_source_path(after.path)
        if _identity(before) != _identity(after) and has_imported:
            raise SourceIdentityInUse(
                "该来源已经导入资料，请新建来源以更换路径或记录标识字段"
            )
        if before != after:
            row.config_json = after.model_dump()
            row.sync_cursor = None
            row.last_error = ""
    if fields.name is not None:
        row.name = fields.name
    await session.flush()
    return source_out(row, has_imported)


async def detach(session: AsyncSession, source_id: uuid.UUID) -> None:
    """停止该来源后续同步，原文与引用仍可读。Args: session, source_id。"""
    row = await _platform_source(session, source_id)
    if row.detached_at is None:
        row.detached_at = utcnow()
        row.config_json = {"last_active_config": dict(row.config_json)}
        await session.flush()
