"""提供空调预测结果下发的配置查询、整份保存、解绑与立即下发接口。

口径见 docs/AC_PUBLISH_DESIGN.md §8。
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.deps import (
    WriteGate,
    get_ac_source_reader,
    get_node_writer,
    get_publish_gate,
    get_session,
    get_sessions,
    get_workflow_inference,
    require,
)
from platform_server.apps.hvac.publications import publication_kind
from platform_server.apps.hvac.schemas import (
    PublicationOut,
    PublicationPutIn,
    PublishItemOut,
    PublishOut,
    SetBindingOut,
)
from platform_server.apps.hvac.services import (
    ac_publication_service,
    ac_publish_service,
)
from platform_server.apps.hvac.services.ac_publication_service import (
    PublicationView,
)
from platform_server.apps.hvac.services.ac_publish_service import Sessions
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.opcua import NodeWriter
from platform_server.settings import API_PREFIX

router = APIRouter(prefix=API_PREFIX, tags=["ac-publications"])

SessionDep = Annotated[AsyncSession, Depends(get_session)]
InferenceDep = Annotated[WorkflowInference, Depends(get_workflow_inference)]
NodesDep = Annotated[NodeWriter, Depends(get_node_writer)]
ReaderDep = Annotated[AcSourceReader, Depends(get_ac_source_reader)]
SessionsDep = Annotated[Sessions, Depends(get_sessions)]
ViewDep = Annotated[CallerContext, Depends(require(AC_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(AC_MANAGE))]
GateDep = Annotated[WriteGate, Depends(get_publish_gate)]


class PublishDeps:
    """写权限与分析制品推理。"""

    def __init__(self, gate: GateDep, inference: InferenceDep) -> None:
        """初始化下发操作所需的权限闸门与推理依赖。

        Args: gate, inference。
        """
        self.gate = gate
        self.inference = inference


_PUBLICATION = "/ac-models/{model_id}/publication"  # 预测下发路径


@router.get(
    _PUBLICATION,
    response_model=ApiResponse[PublicationOut],
    summary="预测下发配置",
)
async def read_publication(
    model_id: uuid.UUID, session: SessionDep, _viewer: ViewDep
) -> ApiResponse[PublicationOut]:
    """查询模型的预测下发配置及最近下发状态。

    Args: model_id, session, _viewer。
    """
    view = await ac_publication_service.get_view(session, model_id)
    return ok(_present(view))


@router.put(
    _PUBLICATION,
    response_model=ApiResponse[PublicationOut],
    summary="保存预测下发配置",
)
async def put_publication(
    model_id: uuid.UUID,
    payload: PublicationPutIn,
    sessions: SessionsDep,
    nodes: NodesDep,
    manager: ManageDep,
) -> ApiResponse[PublicationOut]:
    """整份保存模型的预测下发配置并校验目标点位。

    Args: model_id, payload, sessions, nodes, manager。
    """
    view = await ac_publication_service.put_publication(
        sessions,
        nodes,
        model_id=model_id,
        payload=payload,
        actor=manager.username,
    )
    return ok(_present(view))


@router.delete(
    _PUBLICATION,
    status_code=status.HTTP_204_NO_CONTENT,
    summary="解绑预测下发",
)
async def delete_publication(
    model_id: uuid.UUID, session: SessionDep, manager: ManageDep
) -> Response:
    """幂等解绑模型的预测下发配置。

    Args: model_id, session, manager。
    """
    await ac_publication_service.delete_publication(
        session, model_id, actor=manager.username
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    f"{_PUBLICATION}:publish",
    response_model=ApiResponse[PublishOut],
    summary="立刻下发一次",
)
async def publish_now(
    model_id: uuid.UUID,
    sessions: SessionsDep,
    reader: ReaderDep,
    nodes: NodesDep,
    deps: Annotated[PublishDeps, Depends()],
) -> ApiResponse[PublishOut]:
    """幂等触发一次当前预测结果下发。

    Args: model_id, sessions, reader, nodes, deps。
    """
    out = await deps.gate.run_once(
        endpoint=f"hvac_ac_model_publish.{model_id}",
        model=PublishOut,
        action=lambda: _publish(
            sessions, reader, nodes, model_id=model_id, inference=deps.inference
        ),
    )
    return ok(out)


async def _publish(
    sessions: Sessions,
    reader: AcSourceReader,
    nodes: NodeWriter,
    *,
    model_id: uuid.UUID,
    inference: WorkflowInference,
) -> PublishOut:
    """执行单次预测下发并返回对外结果。

    Args: sessions, reader, nodes, model_id, inference。
    """
    outcome = await ac_publish_service.publish_once(
        sessions, reader, nodes, model_id=model_id, inference=inference
    )
    return _published(outcome)


def _published(outcome: ac_publish_service.PublishOutcome) -> PublishOut:
    """将下发结果转换为对外响应模型。

    Args: outcome。
    """
    return PublishOut(
        model_id=outcome.model_id,
        status=outcome.status,
        published_at=outcome.published_at,
        written_count=outcome.written_count,
        items=[
            PublishItemOut(
                kind=publication_kind(item.set_key),
                set_key=item.set_key or None,
                identifier=item.identifier,
                value=item.value,
                is_written=item.is_written,
                error=item.error,
            )
            for item in outcome.items
        ],
        error=outcome.error,
    )


def _present(view: PublicationView) -> PublicationOut:
    """将下发配置视图转换为对外响应模型。

    Args: view。
    """
    row = view.publication
    serving = set(view.serving_keys)
    shutdown = view.shutdown_binding
    return PublicationOut(
        model_id=row.model_id,
        opcua_instance_id=row.opcua_instance_id,
        recommendation_node_id=row.recommendation_node_id,
        recommendation_identifier=row.recommendation_identifier,
        shutdown_loss_node_id=shutdown.node_id if shutdown else None,
        shutdown_loss_identifier=shutdown.identifier if shutdown else None,
        is_enabled=row.is_enabled,
        is_fully_bound=view.is_fully_bound,
        unbound_set_keys=view.unbound_set_keys,
        set_bindings=[
            SetBindingOut(
                set_key=binding.set_key,
                node_id=binding.node_id,
                identifier=binding.identifier,
                is_serving=binding.set_key in serving,
            )
            for binding in view.bindings
        ],
        last_published_at=row.last_published_at,
        last_status=row.last_status,
        last_error=row.last_error,
    )
