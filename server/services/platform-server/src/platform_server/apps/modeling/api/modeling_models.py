"""提供模型版本管理与公式绑定接口。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.objectstore import ObjectStore
from lib.web import ApiResponse, CursorPage, Page, ok
from platform_server.apps.modeling.api.deletion import confirm
from platform_server.apps.modeling.catalog import (
    DATASET_MANAGE,
    MODELING_PUBLISH,
    MODELING_VIEW,
)
from platform_server.apps.modeling.deps import (
    WriteGate,
    get_object_store,
    get_publish_context,
    get_run_publication_context,
    get_session,
    require,
)
from platform_server.apps.modeling.schemas import (
    ModelBindingCreateIn,
    ModelBindingImpactOut,
    ModelBindingOut,
    ModelBindingUpdateIn,
    ModelFormulaOut,
    ModelFormulaRegisterIn,
    ModelVersionCreateIn,
    ModelVersionOut,
    ModelVersionSummaryOut,
    ModelVersionUpdateIn,
)
from platform_server.apps.modeling.schemas.command import CommandResourceOut
from platform_server.apps.modeling.schemas.deletion import (
    DeletionTarget,
    ModelingDeletionImpactOut,
    ModelingDeletionIn,
)
from platform_server.apps.modeling.schemas.management import (
    BindingListQuery,
    VersionListQuery,
)
from platform_server.apps.modeling.services import (
    Actor,
    deletion,
    management_queries,
    model_service,
)
from platform_server.apps.modeling.services.binding_service import (
    BindingDraft,
    delete_binding,
)
from platform_server.apps.modeling.services.command_gate import (
    DurableModelingGate,
)
from platform_server.apps.modeling.services.workflow_publication import (
    PublicationContext,
    VersionPublicationCommand,
)
from platform_server.settings import API_PREFIX

versions = APIRouter(
    prefix=f"{API_PREFIX}/modeling-model-versions", tags=["modeling-model"]
)
bindings = APIRouter(
    prefix=f"{API_PREFIX}/modeling-bindings", tags=["modeling-binding"]
)

SessionDep = Annotated[AsyncSession, Depends(get_session)]
ViewDep = Annotated[CallerContext, Depends(require(MODELING_VIEW))]
PublishDep = Annotated[DurableModelingGate, Depends(get_publish_context)]
PublicationDep = Annotated[
    PublicationContext, Depends(get_run_publication_context)
]
StoreDep = Annotated[ObjectStore, Depends(get_object_store)]
RegisterDep = Annotated[
    CallerContext, Depends(require(MODELING_PUBLISH, DATASET_MANAGE))
]


@versions.get(
    "",
    response_model=ApiResponse[
        Page[ModelVersionSummaryOut] | CursorPage[ModelVersionSummaryOut]
    ],
    summary="模型版本列表",
)
async def list_versions(
    session: SessionDep,
    _viewer: ViewDep,
    query: Annotated[VersionListQuery, Query()],
) -> ApiResponse[
    Page[ModelVersionSummaryOut] | CursorPage[ModelVersionSummaryOut]
]:
    """分页列出模型版本摘要。Args: session, _viewer, query。"""
    return ok(await management_queries.list_versions(session, query))


@versions.post(
    "",
    response_model=ApiResponse[ModelVersionOut],
    status_code=status.HTTP_201_CREATED,
    summary="发布模型版本",
)
async def publish_version(
    payload: ModelVersionCreateIn,
    response: Response,
    write: PublishDep,
    publication: PublicationDep,
) -> ApiResponse[ModelVersionOut]:
    """发布模型版本。Args: payload, response, write, publication。"""
    command = VersionPublicationCommand(write.session, payload, publication)
    created = await command.run(write)
    response.headers["Location"] = (
        f"{API_PREFIX}/modeling-model-versions/{created.id}"
    )
    return ok(created)


@versions.post(
    "/{version_id}:register-formula",
    response_model=ApiResponse[ModelFormulaOut],
    status_code=status.HTTP_201_CREATED,
    summary="注册为公式",
)
async def register_formula(
    version_id: uuid.UUID,
    payload: ModelFormulaRegisterIn,
    session: SessionDep,
    response: Response,
    caller: RegisterDep,
) -> ApiResponse[ModelFormulaOut]:
    """将模型版本注册为公式条目并建立绑定。

    Args: version_id, payload, session, response, caller。
    """
    created = await model_service.register_formula(
        session,
        version_id=version_id,
        fx_code=payload.fx_code,
        actor=Actor(user_id=str(caller.user_id), name=caller.username),
    )
    response.status_code = status.HTTP_201_CREATED
    return ok(created)


@versions.get(
    "/{version_id}",
    response_model=ApiResponse[ModelVersionOut],
    summary="模型版本详情",
)
async def get_version(
    version_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[ModelVersionOut]:
    """查询指定模型版本详情。Args: version_id, session, _viewer。"""
    return ok(await model_service.get_version(session, version_id))


@versions.patch(
    "/{version_id}",
    response_model=ApiResponse[ModelVersionOut],
    summary="修改模型展示信息",
)
async def update_version_metadata(
    version_id: uuid.UUID,
    payload: ModelVersionUpdateIn,
    session: SessionDep,
    write: PublishDep,
) -> ApiResponse[ModelVersionOut]:
    """更新模型版本展示信息与所属文件夹。

    Args: version_id, payload, session, write。
    """
    return ok(
        await write.run_once(
            endpoint=f"modeling.update_version.{version_id}",
            model=ModelVersionOut,
            action=lambda: model_service.update_version_metadata(
                session, version_id=version_id, payload=payload
            ),
        )
    )


@versions.get(
    "/{version_id}/deletion-impact",
    response_model=ApiResponse[ModelingDeletionImpactOut],
    summary="预览删除影响",
)
async def preview_deletion(
    version_id: uuid.UUID, session: SessionDep, caller: ViewDep
) -> ApiResponse[ModelingDeletionImpactOut]:
    """预览删除模型版本的影响范围。Args: version_id, session, caller。"""
    return ok(
        await deletion.preview(
            session, DeletionTarget("version", version_id), caller
        )
    )


@versions.post("/{version_id}:delete", status_code=204, summary="确认删除")
async def confirm_deletion(
    version_id: uuid.UUID,
    payload: ModelingDeletionIn,
    write: PublishDep,
) -> None:
    """确认删除指定模型版本。Args: version_id, payload, write。"""
    await confirm(write, DeletionTarget("version", version_id), payload)


@versions.delete(
    "/{version_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="退役模型版本",
)
async def retire_version(
    version_id: uuid.UUID,
    session: SessionDep,
    write: PublishDep,
    response: Response,
    store: StoreDep,
) -> None:
    """退役指定模型版本。Args: version_id, session, write, response, store。"""
    await write.run_once(
        endpoint=f"modeling.retire_version.{version_id}",
        model=CommandResourceOut,
        action=lambda: model_service.retire_version_command(
            session, version_id, store
        ),
    )
    response.status_code = status.HTTP_204_NO_CONTENT


@bindings.get(
    "",
    response_model=ApiResponse[list[ModelBindingOut] | Page[ModelBindingOut]],
    summary="绑定列表",
)
async def list_bindings(
    session: SessionDep,
    _viewer: ViewDep,
    query: Annotated[BindingListQuery, Query()],
) -> ApiResponse[list[ModelBindingOut] | Page[ModelBindingOut]]:
    """查询模型公式绑定列表。Args: session, _viewer, query。"""
    return ok(await management_queries.list_bindings(session, query))


@bindings.post(
    "",
    response_model=ApiResponse[ModelBindingOut],
    status_code=status.HTTP_201_CREATED,
    summary="绑定模型到公式条目",
)
async def create_binding(
    payload: ModelBindingCreateIn,
    session: SessionDep,
    response: Response,
    write: PublishDep,
) -> ApiResponse[ModelBindingOut]:
    """创建模型版本与公式条目的绑定。

    Args: payload, session, response, write。
    """
    created = await model_service.bind(
        session,
        draft=BindingDraft(
            fx_code=payload.fx_code,
            model_version_id=payload.model_version_id,
        ),
        actor=_actor(write),
    )
    response.status_code = status.HTTP_201_CREATED
    return ok(created)


@bindings.patch(
    "/{binding_id}",
    response_model=ApiResponse[ModelBindingImpactOut],
    summary="换版本或启停",
)
async def update_binding(
    binding_id: uuid.UUID,
    payload: ModelBindingUpdateIn,
    session: SessionDep,
    write: PublishDep,
) -> ApiResponse[ModelBindingImpactOut]:
    """切换绑定版本或启停状态并返回影响范围。

    Args: binding_id, payload, session, write。
    """
    return ok(
        await model_service.update_binding(
            session, binding_id=binding_id, payload=payload, actor=_actor(write)
        )
    )


@bindings.delete(
    "/{binding_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除绑定",
)
async def remove_binding(
    binding_id: uuid.UUID, session: SessionDep, write: PublishDep
) -> Response:
    """删除指定的模型公式绑定。Args: binding_id, session, write。"""
    await delete_binding(session, binding_id, _actor(write))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _actor(write: WriteGate) -> Actor:
    """提取当前写操作者身份信息。Args: write。"""
    return Actor(user_id=str(write.caller.user_id), name=write.caller.username)
