"""三维模型特效文件接口：列出、上传、更新与删除挂在模型下的声明式特效包。"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Response, status

from lib.web import ApiResponse, ok
from platform_server.apps.assets.api.assets import (
    ManageDep,
    SessionDep,
    StoreDep,
    ViewDep,
)
from platform_server.apps.assets.catalog import ASSET_MANAGE
from platform_server.apps.assets.deps import get_asset_sessions, require
from platform_server.apps.assets.schemas.effect import (
    ModelEffectCreateIn,
    ModelEffectOut,
    ModelEffectUpdateIn,
)
from platform_server.apps.assets.services.model_effect import (
    create_model_effect,
    delete_model_effect,
    list_model_effects,
    read_model_effect,
    read_model_effect_definition,
    update_model_effect,
)
from platform_server.apps.assets.services.replacement import Sessions
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=f"{API_PREFIX}/assets", tags=["asset"])
SessionsDep = Annotated[Sessions, Depends(get_asset_sessions)]
_REQUIRE_MANAGE = [Depends(require(ASSET_MANAGE))]  # 素材管理权限依赖


@router.get(
    "/{asset_id}/effects",
    response_model=ApiResponse[list[ModelEffectOut]],
    summary="模型特效列表",
)
async def list_effects(
    session: SessionDep, _viewer: ViewDep, asset_id: uuid.UUID
) -> ApiResponse[list[ModelEffectOut]]:
    """列出三维模型下挂载的全部特效包。

    Args: session, _viewer, asset_id。
    """
    return ok(await list_model_effects(session, asset_id))


@router.get(
    "/{asset_id}/effects/{effect_id}",
    response_model=ApiResponse[ModelEffectOut],
    summary="模型特效详情",
)
async def get_effect(
    session: SessionDep,
    _viewer: ViewDep,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
) -> ApiResponse[ModelEffectOut]:
    """读取单份模型特效元信息。

    Args: session, _viewer, asset_id, effect_id。
    """
    return ok(await read_model_effect(session, asset_id, effect_id))


@router.get(
    "/{asset_id}/effects/{effect_id}/definition",
    response_model=ApiResponse[dict[str, Any]],
    summary="模型特效定义正文",
)
async def get_effect_definition(
    session: SessionDep,
    store: StoreDep,
    _viewer: ViewDep,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
) -> ApiResponse[dict[str, Any]]:
    """读取单份模型特效完整定义 JSON，供可视化编辑器加载。

    Args: session, store, _viewer, asset_id, effect_id。
    """
    data = await read_model_effect_definition(
        session, store, asset_id, effect_id
    )
    return ok(data)


@router.post(
    "/{asset_id}/effects",
    response_model=ApiResponse[ModelEffectOut],
    status_code=status.HTTP_201_CREATED,
    summary="上传模型特效",
)
async def create_effect(
    sessions: SessionsDep,
    store: StoreDep,
    actor: ManageDep,
    asset_id: uuid.UUID,
    body: ModelEffectCreateIn,
) -> ApiResponse[ModelEffectOut]:
    """上传并校验一份模型特效包。

    Args: sessions, store, actor, asset_id, body。
    """
    saved = await create_model_effect(
        sessions, store, asset_id, body, actor.username
    )
    return ok(saved, message="特效文件已上传")


@router.patch(
    "/{asset_id}/effects/{effect_id}",
    response_model=ApiResponse[ModelEffectOut],
    dependencies=_REQUIRE_MANAGE,
    summary="更新模型特效",
)
async def patch_effect(
    sessions: SessionsDep,
    store: StoreDep,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
    body: ModelEffectUpdateIn,
) -> ApiResponse[ModelEffectOut]:
    """修改特效名称、说明或替换定义正文。

    Args: sessions, store, asset_id, effect_id, body。
    """
    saved = await update_model_effect(
        sessions, store, asset_id, effect_id, body
    )
    return ok(saved, message="特效文件已更新")


@router.delete(
    "/{asset_id}/effects/{effect_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=_REQUIRE_MANAGE,
    summary="删除模型特效",
)
async def remove_effect(
    sessions: SessionsDep,
    store: StoreDep,
    asset_id: uuid.UUID,
    effect_id: uuid.UUID,
) -> Response:
    """删除模型特效与对象存储字节。

    Args: sessions, store, asset_id, effect_id。
    """
    await delete_model_effect(sessions, store, asset_id, effect_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
