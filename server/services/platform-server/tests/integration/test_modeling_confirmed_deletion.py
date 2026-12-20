"""建模确认删除的事务、归属与引用保护契约。"""

import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from conftest import AppContext, SignHeaders
from sqlalchemy.ext.asyncio import AsyncSession

from integration.modeling_helpers import PIPELINES, RUNS, data_of
from integration.modeling_management_helpers import (
    seed_rule_versions,
    seed_versions,
)
from lib.objectstore import ObjectStoreUnavailable
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelingModelVersion,
    ModelingRun,
)
from platform_server.apps.modeling.services import deleted_artifacts
from platform_server.apps.modeling.services.artifact_store import (
    model_key,
    run_prefix,
)

DEPLOYMENTS = "/api/v1/platform/modeling-deployments"  # 部署接口路径
VERSIONS = "/api/v1/platform/modeling-model-versions"  # 模型版本接口路径


async def _confirm(client: httpx.AsyncClient, path: str) -> httpx.Response:
    """预览删除影响并提交确认删除。Args: client, path。"""
    preview = data_of(await client.get(f"{path}/deletion-impact"))
    return await client.post(
        f"{path}:delete",
        json={"confirmation_token": preview["confirmation_token"]},
    )


async def _deploy(client: httpx.AsyncClient, version_id: str) -> dict:
    """为指定模型版本创建部署。Args: client, version_id。"""
    response = await client.post(
        DEPLOYMENTS,
        json={"code": "energy", "name": "能耗", "model_version_id": version_id},
    )
    assert response.status_code == 201, response.text
    return data_of(response)


async def _switch(
    client: httpx.AsyncClient, path: str, version_id: str, *, revision: int
) -> None:
    """将部署切换至目标模型版本。Args: client, path, version_id, revision。"""
    response = await client.post(
        f"{path}:switch",
        json={"expected_revision": revision, "model_version_id": version_id},
    )
    assert response.status_code == 200, response.text


async def test_confirmed_workflow_deletion_removes_deployment_and_versions(
    app_context: AppContext,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证确认删除工作流会幂等移除关联部署、版本与产物。

    Args: app_context, db_session, monkeypatch。
    """
    client = app_context.client
    identity, versions = await seed_versions(client, db_session)
    model = await db_session.get(ModelingModelVersion, uuid.UUID(versions[0]))
    assert model is not None
    run_id = model.run_id
    deployed = await _deploy(client, versions[0])
    path = f"{PIPELINES}/{identity}"
    assert (await client.delete(path)).status_code == 409

    artifact = f"{run_prefix(str(run_id))}result.parquet"
    for key in (artifact, model_key(versions[0])):
        await app_context.object_store.put_bytes(
            key, b"result", content_type="application/octet-stream"
        )
    response = await client.get(f"{path}/deletion-impact")
    assert response.status_code == 200, response.text
    preview = data_of(response)
    assert preview["run_count"] == 2
    assert preview["version_count"] == 2
    assert [item["code"] for item in preview["deployments"]] == ["energy"]
    body = {"confirmation_token": preview["confirmation_token"]}
    headers = {"Idempotency-Key": "workflow-remove-once"}
    deleted = await client.post(f"{path}:delete", json=body, headers=headers)
    assert deleted.status_code == 204, deleted.text
    repeated = await client.post(f"{path}:delete", json=body, headers=headers)
    assert repeated.status_code == 204
    assert (
        deleted.headers["Modeling-Command-Id"]
        == repeated.headers["Modeling-Command-Id"]
    )
    for gone in (
        path,
        f"{RUNS}/{run_id}",
        f"{VERSIONS}/{versions[0]}",
        f"{DEPLOYMENTS}/{deployed['id']}",
    ):
        assert (await client.get(gone)).status_code == 404
    await _verify_artifact_cleanup(
        app_context, artifact, model_key(versions[0]), monkeypatch
    )


async def _verify_artifact_cleanup(
    app_context: AppContext,
    run_artifact: str,
    version_artifact: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证产物清理在部分失败后可重试并完成删除。

    Args: app_context, run_artifact, version_artifact, monkeypatch。
    """
    store = app_context.object_store
    assert await store.stat(run_artifact) is not None
    assert await store.stat(version_artifact) is not None
    original = store.delete

    async def fail_version_artifact(key: str) -> None:
        """模拟指定版本产物删除失败。Args: key。"""
        if key == version_artifact:
            raise ObjectStoreUnavailable("临时不可达")
        await original(key)

    monkeypatch.setattr(store, "delete", fail_version_artifact)
    now = datetime.now(UTC)
    await deleted_artifacts.sweep(app_context.sessions, store, now)
    assert await store.stat(run_artifact) is None
    assert await store.stat(version_artifact) is not None
    monkeypatch.setattr(store, "delete", original)
    await deleted_artifacts.sweep(
        app_context.sessions, store, now + timedelta(minutes=5)
    )
    assert await store.stat(version_artifact) is None


async def test_deployment_added_after_preview_requires_new_confirmation(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证预览后新增部署会使旧确认令牌失效。

    Args: app_client, db_session。
    """
    identity, versions = await seed_versions(app_client, db_session)
    path = f"{PIPELINES}/{identity}"
    preview = data_of(await app_client.get(f"{path}/deletion-impact"))
    await _deploy(app_client, versions[0])
    refused = await app_client.post(
        f"{path}:delete",
        json={"confirmation_token": preview["confirmation_token"]},
    )
    assert refused.status_code == 409
    assert refused.json()["code"] == 41446
    assert (await app_client.get(path)).status_code == 200
    assert (
        await app_client.get(f"{VERSIONS}/{versions[0]}")
    ).status_code == 200


async def test_formula_binding_blocks_deletion_until_manual_unbinding(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证公式绑定在人工解绑前阻止删除工作流。

    Args: app_client, db_session。
    """
    identity, versions = await seed_versions(app_client, db_session)
    binding = ModelingBinding(
        fx_code="ledger_temp",
        model_version_id=uuid.UUID(versions[0]),
        param_map_json=[],
        param_names_snapshot=[],
    )
    db_session.add(binding)
    await db_session.commit()
    path = f"{PIPELINES}/{identity}"
    impact = data_of(await app_client.get(f"{path}/deletion-impact"))
    assert impact["formula_codes"] == ["ledger_temp"]
    refused = await app_client.post(
        f"{path}:delete",
        json={"confirmation_token": impact["confirmation_token"]},
    )
    assert refused.status_code == 409
    assert refused.json()["code"] == 41413
    assert (
        await app_client.get(f"{VERSIONS}/{versions[0]}")
    ).status_code == 200
    assert (
        await app_client.delete(
            f"/api/v1/platform/modeling-bindings/{binding.id}"
        )
    ).status_code == 204
    assert (await _confirm(app_client, path)).status_code == 204


async def test_current_version_deletion_is_blocked_by_pending_auto_publication(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证存在待完成自动发布时阻止删除当前版本。

    Args: app_client, db_session。
    """
    identity, versions = await seed_versions(app_client, db_session)
    deployment = await _deploy(app_client, versions[0])
    db_session.add(
        ModelingRun(
            pipeline_id=uuid.UUID(identity),
            status="succeeded",
            graph_snapshot={},
            trigger="api",
            auto_publish=True,
            publication_status="pending",
            publication_deployment_id=uuid.UUID(deployment["id"]),
            publication_expected_revision=1,
        )
    )
    await db_session.commit()
    path = f"{VERSIONS}/{versions[0]}"
    preview = data_of(await app_client.get(f"{path}/deletion-impact"))
    assert "发布仍在进行" in preview["blocked_reason"]
    assert (await _confirm(app_client, path)).status_code == 409
    assert (
        await app_client.get(f"{DEPLOYMENTS}/{deployment['id']}")
    ).status_code == 200


@pytest.mark.parametrize("kind", ["run", "version"])
async def test_confirmed_child_deletion_takes_down_its_active_deployment(
    app_client: httpx.AsyncClient, db_session: AsyncSession, kind: str
) -> None:
    """验证确认删除运行或版本会下线其生效部署。

    Args: app_client, db_session, kind。
    """
    identity, versions = await seed_versions(app_client, db_session)
    model = await db_session.get(ModelingModelVersion, uuid.UUID(versions[0]))
    assert model is not None
    run_path = f"{RUNS}/{model.run_id}"
    version_path = f"{VERSIONS}/{versions[0]}"
    deployment = await _deploy(app_client, versions[0])
    path = run_path if kind == "run" else version_path
    assert (await _confirm(app_client, path)).status_code == 204
    assert (await app_client.get(version_path)).status_code == 404
    assert (await app_client.get(run_path)).status_code == (
        404 if kind == "run" else 200
    )
    assert (
        await app_client.get(f"{DEPLOYMENTS}/{deployment['id']}")
    ).status_code == 404
    assert (await app_client.get(f"{PIPELINES}/{identity}")).status_code == 200
    assert (
        await app_client.get(f"{VERSIONS}/{versions[1]}")
    ).status_code == 200


async def test_removing_history_keeps_deployment_serving_new_version(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证删除历史版本不影响部署继续服务当前版本。

    Args: app_client, db_session。
    """
    _, versions = await seed_versions(app_client, db_session)
    deployment = await _deploy(app_client, versions[0])
    path = f"{DEPLOYMENTS}/{deployment['id']}"
    await _switch(app_client, path, versions[1], revision=1)
    history = data_of(await app_client.get(f"{path}/switches"))
    rolled_back = await app_client.post(
        f"{path}:rollback",
        json={"expected_revision": 2, "switch_id": history["items"][0]["id"]},
    )
    assert rolled_back.status_code == 200, rolled_back.text
    await _switch(app_client, path, versions[1], revision=3)
    target = f"{VERSIONS}/{versions[0]}"
    preview = data_of(await app_client.get(f"{target}/deletion-impact"))
    assert preview["deployments"] == []
    assert preview["switch_count"] == 3
    assert (await _confirm(app_client, target)).status_code == 204
    assert (
        data_of(await app_client.get(path))["model_version_id"] == versions[1]
    )
    assert data_of(await app_client.get(f"{path}/switches"))["items"] == []


async def test_cascade_includes_rule_versions_but_requires_publish_permission(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证级联删除覆盖规则版本且要求发布权限。

    Args: app_client, db_session, sign。
    """
    identity, _ = await seed_versions(app_client, db_session)
    versions = await seed_rule_versions(db_session, identity)
    await _deploy(app_client, versions[0])
    path = f"{PIPELINES}/{identity}"
    preview = data_of(await app_client.get(f"{path}/deletion-impact"))
    assert preview["version_count"] == 4
    denied = await app_client.post(
        f"{path}:delete",
        json={"confirmation_token": preview["confirmation_token"]},
        headers=sign(["modeling:manage", "modeling:view"]),
    )
    assert denied.status_code == 403
    assert (await _confirm(app_client, path)).status_code == 204
    assert (
        await app_client.get(f"{VERSIONS}/{versions[0]}")
    ).status_code == 404
