"""三维特效插件接口：列表、详情、导入、发布、停用、删除与包文件读取。"""

import asyncio
import base64
import binascii
import uuid
from dataclasses import dataclass
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status

from lib.auth import CallerContext
from lib.web import MAX_PAGE, ApiResponse, ok
from platform_server.apps.assets.api.assets import (
    SessionDep,
    StoreDep,
    ViewDep,
)
from platform_server.apps.assets.catalog import EFFECT_PLUGIN_MANAGE
from platform_server.apps.assets.crud.effect_plugin import PluginQuery
from platform_server.apps.assets.deps import (
    get_asset_public_base,
    get_asset_sessions,
    get_effect_plugin_esm_enabled,
    require,
)
from platform_server.apps.assets.errors import EffectPluginArchiveInvalid
from platform_server.apps.assets.schemas.effect_plugin import (
    EffectPluginDetailOut,
    EffectPluginImportIn,
    EffectPluginImportOut,
    EffectPluginListOut,
    EffectPluginOut,
    EffectPluginRefOut,
    EffectPluginThumbnailIn,
    EffectPluginVersionOut,
    PluginCategory,
    PluginRuntime,
    PluginSource,
    PluginStatus,
)
from platform_server.apps.assets.services.effect_plugin_service import (
    PluginImportRequest,
    PluginRuntimeEnv,
    PluginStatusChange,
    change_plugin_version_status,
    delete_effect_plugin,
    delete_plugin_version,
    get_effect_plugin,
    import_effect_plugin,
    list_effect_plugin_references,
    list_effect_plugins,
    publish_plugin_version,
    read_plugin_bundle_file,
    upload_effect_plugin_thumbnail,
)
from platform_server.apps.assets.services.replacement import Sessions
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/effect-plugins", tags=["asset"])
SessionsDep = Annotated[Sessions, Depends(get_asset_sessions)]
PublicBaseDep = Annotated[str, Depends(get_asset_public_base)]
EsmEnabledDep = Annotated[bool, Depends(get_effect_plugin_esm_enabled)]
PluginManageDep = Annotated[
    CallerContext, Depends(require(EFFECT_PLUGIN_MANAGE))
]


@dataclass(frozen=True)
class PluginListEnv:
    """插件列表端点所需的公开地址前缀与 ESM 开关配置。"""

    public_base: str
    esm_enabled: bool


def _build_list_env(
    public_base: PublicBaseDep,
    esm_enabled: EsmEnabledDep,
) -> PluginListEnv:
    """构造插件列表端点的轻量配置依赖。

    Args: public_base, esm_enabled。
    """
    return PluginListEnv(public_base=public_base, esm_enabled=esm_enabled)


def _build_env(
    sessions: SessionsDep,
    store: StoreDep,
    public_base: PublicBaseDep,
    esm_enabled: EsmEnabledDep,
) -> PluginRuntimeEnv:
    """构造特效插件服务运行时环境对象。

    Args: sessions, store, public_base, esm_enabled。
    """
    return PluginRuntimeEnv(
        sessions=sessions,
        store=store,
        public_base=public_base,
        esm_enabled=esm_enabled,
    )


def _build_query(
    *,
    q: str | None = None,
    category: PluginCategory | None = None,
    runtime: PluginRuntime | None = None,
    source: PluginSource | None = None,
    plugin_status: Annotated[PluginStatus | None, Query(alias="status")] = None,
    page: int = Query(default=1, ge=1, le=MAX_PAGE),
    size: int = Query(default=20, ge=1, le=200),
) -> PluginQuery:
    """构造特效插件分页检索查询条件。

    Args: q, category, runtime, source, plugin_status, page, size。
    """
    return PluginQuery(
        keyword=q.strip() if q else None,
        category=category,
        runtime=runtime,
        source=source,
        status=plugin_status,
        page=page,
        size=size,
    )


PluginListEnvDep = Annotated[PluginListEnv, Depends(_build_list_env)]
PluginEnvDep = Annotated[PluginRuntimeEnv, Depends(_build_env)]
PluginQueryDep = Annotated[PluginQuery, Depends(_build_query)]


@router.get(
    "",
    response_model=ApiResponse[EffectPluginListOut],
    summary="特效插件列表",
)
async def list_plugins_endpoint(
    session: SessionDep,
    _viewer: ViewDep,
    env: PluginListEnvDep,
    query: PluginQueryDep,
) -> ApiResponse[EffectPluginListOut]:
    """按类型、运行时与关键词分页检索全局三维特效插件。

    Args: session, _viewer, env, query。
    """
    return ok(
        await list_effect_plugins(
            session,
            query,
            public_base=env.public_base,
            esm_enabled=env.esm_enabled,
        )
    )


@router.get(
    "/{plugin_id}",
    response_model=ApiResponse[EffectPluginDetailOut],
    summary="特效插件详情",
)
async def get_plugin_endpoint(
    session: SessionDep,
    _viewer: ViewDep,
    public_base: PublicBaseDep,
    plugin_id: uuid.UUID,
) -> ApiResponse[EffectPluginDetailOut]:
    """读取单个特效插件及其全部不可变版本。

    Args: session, _viewer, public_base, plugin_id。
    """
    return ok(
        await get_effect_plugin(session, plugin_id, public_base=public_base)
    )


@router.get(
    "/{plugin_id}/references",
    response_model=ApiResponse[list[EffectPluginRefOut]],
    summary="特效插件引用列表",
)
async def list_plugin_references_endpoint(
    session: SessionDep,
    _viewer: ViewDep,
    plugin_id: uuid.UUID,
) -> ApiResponse[list[EffectPluginRefOut]]:
    """查询引用指定特效插件的全部模型与特效方案摘要。

    Args: session, _viewer, plugin_id。
    """
    return ok(await list_effect_plugin_references(session, plugin_id))


@router.post(
    "/{plugin_id}:thumbnail",
    response_model=ApiResponse[EffectPluginOut],
    summary="更新特效插件封面图",
)
async def upload_plugin_thumbnail_endpoint(
    payload: EffectPluginThumbnailIn,
    env: PluginEnvDep,
    actor: PluginManageDep,
    plugin_id: uuid.UUID,
) -> ApiResponse[EffectPluginOut]:
    """保存捕获或上传的特效插件封面图到公开对象存储前缀。

    Args: payload, env, actor, plugin_id。
    """
    saved = await upload_effect_plugin_thumbnail(
        env, plugin_id, payload.data_url, actor=actor.username
    )
    return ok(saved, message="特效插件封面已更新")


def _decode_archive_base64(raw: str) -> bytes:
    """解码并校验 Base64 编码的特效插件压缩包内容。

    Args: raw。
    """
    cleaned = "".join(raw.split())
    try:
        return base64.b64decode(cleaned, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise EffectPluginArchiveInvalid("插件包 Base64 编码不合法") from exc


@router.post(
    ":import",
    response_model=ApiResponse[EffectPluginImportOut],
    status_code=status.HTTP_201_CREATED,
    summary="导入特效插件包",
)
async def import_plugin_endpoint(
    payload: EffectPluginImportIn,
    env: PluginEnvDep,
    actor: PluginManageDep,
) -> ApiResponse[EffectPluginImportOut]:
    """上传、静态安检并导入 `.dtefx.zip` 特效插件包。

    Args: payload, env, actor。
    """
    archive_bytes = await asyncio.to_thread(
        _decode_archive_base64, payload.archive_base64
    )
    import_request = PluginImportRequest(
        archive_bytes=archive_bytes,
        actor=actor.username,
        should_auto_publish=payload.should_auto_publish,
        release_notes=payload.release_notes,
    )
    return ok(
        await import_effect_plugin(env, import_request),
        message="特效插件已导入",
    )


@router.post(
    "/{plugin_id}/versions/{version}:publish",
    response_model=ApiResponse[EffectPluginVersionOut],
    summary="发布特效插件版本",
)
async def publish_version_endpoint(
    env: PluginEnvDep,
    actor: PluginManageDep,
    plugin_id: uuid.UUID,
    version: str,
) -> ApiResponse[EffectPluginVersionOut]:
    """将草稿版本发布到公开前缀，允许模型与大屏绑定使用。

    Args: env, actor, plugin_id, version。
    """
    saved = await publish_plugin_version(
        env, plugin_id, version, actor=actor.username
    )
    return ok(saved, message="插件版本已发布")


@router.post(
    "/{plugin_id}/versions/{version}:deprecate",
    response_model=ApiResponse[EffectPluginVersionOut],
    summary="弃用特效插件版本",
)
async def deprecate_version_endpoint(
    session: SessionDep,
    actor: PluginManageDep,
    public_base: PublicBaseDep,
    plugin_id: uuid.UUID,
    version: str,
) -> ApiResponse[EffectPluginVersionOut]:
    """将插件版本标记为弃用，存量继续运行但不再推荐新选。

    Args: session, actor, public_base, plugin_id, version。
    """
    change = PluginStatusChange(
        plugin_id=plugin_id,
        version=version,
        target_status="deprecated",
        actor=actor.username,
    )
    saved = await change_plugin_version_status(
        session, change, public_base=public_base
    )
    return ok(saved, message="插件版本已弃用")


@router.post(
    "/{plugin_id}/versions/{version}:disable",
    response_model=ApiResponse[EffectPluginVersionOut],
    summary="停用特效插件版本",
)
async def disable_version_endpoint(
    session: SessionDep,
    actor: PluginManageDep,
    public_base: PublicBaseDep,
    plugin_id: uuid.UUID,
    version: str,
) -> ApiResponse[EffectPluginVersionOut]:
    """停用插件版本，禁止新建模型特效引用。

    Args: session, actor, public_base, plugin_id, version。
    """
    change = PluginStatusChange(
        plugin_id=plugin_id,
        version=version,
        target_status="disabled",
        actor=actor.username,
    )
    saved = await change_plugin_version_status(
        session, change, public_base=public_base
    )
    return ok(saved, message="插件版本已停用")


@router.delete(
    "/{plugin_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除特效插件",
)
async def delete_plugin_endpoint(
    env: PluginEnvDep,
    actor: PluginManageDep,
    plugin_id: uuid.UUID,
) -> Response:
    """删除无引用的非内置特效插件及其全部版本与对象存储字节。

    Args: env, actor, plugin_id。
    """
    await delete_effect_plugin(env, plugin_id, actor=actor.username)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/{plugin_id}/versions/{version}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除特效插件版本",
)
async def delete_version_endpoint(
    env: PluginEnvDep,
    actor: PluginManageDep,
    plugin_id: uuid.UUID,
    version: str,
) -> Response:
    """删除无引用的非内置插件版本并清理对象存储字节。

    Args: env, actor, plugin_id, version。
    """
    await delete_plugin_version(env, plugin_id, version, actor=actor.username)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/{plugin_id}/versions/{version}/files/{file_path:path}",
    summary="读取插件包文件",
)
async def get_plugin_file_endpoint(
    session: SessionDep,
    store: StoreDep,
    _viewer: ViewDep,
    plugin_id: uuid.UUID,
    version: str,
    file_path: str,
) -> Response:
    """受保护读取草稿或正式版本的插件包内文件，供素材库试演。

    Args: session, store, _viewer, plugin_id, version, file_path。
    """
    payload, content_type = await read_plugin_bundle_file(
        session, store, plugin_id, version, file_path
    )
    return Response(
        content=payload,
        media_type=content_type,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
