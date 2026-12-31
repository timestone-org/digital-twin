"""模型版本文件夹与发布模型共用鉴权，且按文件夹进行服务端分页。"""

import uuid

import httpx
import pytest
from conftest import SignHeaders
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.modeling_helpers import data_of
from integration.test_modeling_open_api import DEPLOYMENTS, _served

pytestmark = pytest.mark.requires_postgres
VERSIONS = "/api/v1/platform/modeling-model-versions"  # 模型版本接口路径
FOLDERS = f"{VERSIONS}/folders"  # 模型版本文件夹接口路径


async def test_move_and_unfile_keep_deployment_attached(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证移入移出文件夹不影响已关联部署。

    Args: app_client, db_session, worker_sessions。
    """
    deployment, _key = await _served(
        app_client, db_session, worker_sessions, "folder-unfile"
    )
    created = await app_client.post(FOLDERS, json={"name": " 空调模型 "})
    assert created.status_code == 201
    folder = data_of(created)
    renamed = await app_client.patch(
        f"{FOLDERS}/{folder['id']}", json={"name": "北区空调"}
    )
    assert data_of(renamed)["name"] == "北区空调"
    version_id = deployment["model_version_id"]
    variant = f"{VERSIONS}/{version_id}"
    changed = await app_client.patch(variant, json={"folder_id": folder["id"]})
    assert changed.status_code == 200, changed.text
    assert data_of(changed)["folder_id"] == folder["id"]
    selected = data_of(
        await app_client.get(VERSIONS, params={"folder_id": folder["id"]})
    )
    assert [row["id"] for row in selected["items"]] == [version_id]
    assert selected["total"] == 1
    root = data_of(await app_client.get(VERSIONS, params={"is_unfiled": True}))
    assert root["total"] == 0
    unfiled = await app_client.patch(variant, json={"folder_id": None})
    assert data_of(unfiled)["folder_id"] is None
    attached = data_of(
        await app_client.get(f"{DEPLOYMENTS}/{deployment['id']}")
    )
    assert attached["model_version_id"] == version_id


async def test_folder_actions_check_permissions_and_resolve_conflicts(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证文件夹操作权限、重名冲突与无效筛选校验。Args: app_client, sign。"""
    viewer = sign(("modeling:view",))
    assert (await app_client.get(FOLDERS, headers=viewer)).status_code == 200
    denied = await app_client.post(
        FOLDERS, json={"name": "空调模型"}, headers=viewer
    )
    assert denied.status_code == 403
    assert (
        await app_client.post(FOLDERS, json={"name": "空调模型"})
    ).status_code == 201
    duplicate = await app_client.post(FOLDERS, json={"name": "空调模型"})
    assert duplicate.status_code == 409
    absent = await app_client.patch(
        f"{FOLDERS}/{uuid.uuid4()}", json={"name": "任意名称"}
    )
    assert absent.status_code == 404
    incompatible = await app_client.get(
        VERSIONS,
        params={"is_unfiled": True, "folder_id": str(uuid.uuid4())},
    )
    assert incompatible.status_code == 400
