"""提供实例会话、服务器证书、凭据与信任证书 HTTP 路由。"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status

from lib.auth import CallerContext
from lib.web import ApiResponse, ok
from opcua_server.apps.instance.deps import (
    PERM_MANAGE,
    PERM_VIEW,
    get_container,
    require,
)
from opcua_server.apps.instance.schemas import (
    CredentialCreatedOut,
    CredentialCreateIn,
    CredentialOut,
    SessionOut,
    TrustedCertificateCreateIn,
    TrustedCertificateOut,
)
from opcua_server.container import Container
from opcua_server.settings import API_PREFIX

router = APIRouter(
    prefix=f"{API_PREFIX}/instances/{{instance_id}}", tags=["security"]
)

ContainerDep = Annotated[Container, Depends(get_container)]
ViewDep = Annotated[CallerContext, Depends(require(PERM_VIEW))]
ManageDep = Annotated[CallerContext, Depends(require(PERM_MANAGE))]


@router.get(
    "/sessions",
    response_model=ApiResponse[list[SessionOut]],
    summary="在线会话",
)
async def list_sessions(
    instance_id: uuid.UUID, container: ContainerDep, _viewer: ViewDep
) -> ApiResponse[list[SessionOut]]:
    """查询实例当前在线会话列表。

    Args: instance_id, container, _viewer。
    """
    return ok(await container.security.list_sessions(instance_id))


_CERTIFICATE_TYPE = "application/pkix-cert"  # 服务器证书响应媒体类型


@router.get(
    "/server-certificates/current",
    response_class=Response,
    responses={
        200: {
            "content": {
                _CERTIFICATE_TYPE: {
                    "schema": {"type": "string", "format": "binary"}
                }
            }
        },
        404: {"description": "实例或服务器证书不存在"},
        503: {"description": "当前服务器证书尚不可读取"},
    },
    summary="下载公开服务器证书",
)
async def read_server_certificate(
    instance_id: uuid.UUID, container: ContainerDep, _viewer: ViewDep
) -> Response:
    """下载当前公开服务器证书。Args: instance_id, container, _viewer。"""
    certificate = await container.security.download_server_certificate(
        instance_id
    )
    filename = f"opcua-{instance_id}.der"
    return Response(
        content=certificate,
        media_type=_CERTIFICATE_TYPE,
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )


@router.get(
    "/credentials",
    response_model=ApiResponse[list[CredentialOut]],
    summary="实例凭据列表",
)
async def list_credentials(
    instance_id: uuid.UUID, container: ContainerDep, _manager: ManageDep
) -> ApiResponse[list[CredentialOut]]:
    """查询实例凭据列表。

    Args: instance_id, container, _manager。
    """
    return ok(await container.security.list_credentials(instance_id))


@router.post(
    "/credentials",
    response_model=ApiResponse[CredentialCreatedOut],
    status_code=status.HTTP_201_CREATED,
    summary="创建实例凭据",
)
async def create_credential(
    instance_id: uuid.UUID,
    payload: CredentialCreateIn,
    container: ContainerDep,
    _manager: ManageDep,
) -> ApiResponse[CredentialCreatedOut]:
    """创建实例凭据。

    Args: instance_id, payload, container, _manager。
    """
    created = await container.security.create_credential(instance_id, payload)
    return ok(created, message="凭据已创建，请立即保存口令")


@router.delete(
    "/credentials/{credential_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="删除实例凭据",
)
async def delete_credential(
    instance_id: uuid.UUID,
    credential_id: uuid.UUID,
    container: ContainerDep,
    _manager: ManageDep,
) -> Response:
    """删除指定实例凭据。

    Args: instance_id, credential_id, container, _manager。
    """
    await container.security.delete_credential(instance_id, credential_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/trusted-certificates",
    response_model=ApiResponse[list[TrustedCertificateOut]],
    summary="信任证书列表",
)
async def list_certificates(
    instance_id: uuid.UUID, container: ContainerDep, _manager: ManageDep
) -> ApiResponse[list[TrustedCertificateOut]]:
    """查询实例信任证书列表。

    Args: instance_id, container, _manager。
    """
    return ok(await container.security.list_certificates(instance_id))


@router.post(
    "/trusted-certificates",
    response_model=ApiResponse[TrustedCertificateOut],
    status_code=status.HTTP_201_CREATED,
    summary="登记信任证书",
)
async def add_certificate(
    instance_id: uuid.UUID,
    payload: TrustedCertificateCreateIn,
    container: ContainerDep,
    _manager: ManageDep,
) -> ApiResponse[TrustedCertificateOut]:
    """登记实例信任证书。

    Args: instance_id, payload, container, _manager。
    """
    created = await container.security.add_certificate(instance_id, payload)
    return ok(created, message="证书已登记")


@router.delete(
    "/trusted-certificates/{certificate_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="撤销信任证书",
)
async def delete_certificate(
    instance_id: uuid.UUID,
    certificate_id: uuid.UUID,
    container: ContainerDep,
    _manager: ManageDep,
) -> Response:
    """撤销指定信任证书。

    Args: instance_id, certificate_id, container, _manager。
    """
    await container.security.delete_certificate(instance_id, certificate_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
