"""从真实房间创建不同用途的预测配置，并核对开机训练投递。"""

import uuid
from unittest.mock import AsyncMock

import pytest
from conftest import AppContext

from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    create_body,
    seed_room,
)
from platform_server.apps.hvac.catalog import AC_VIEW
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.models import AcModel
from platform_server.apps.hvac.services import ac_model_query, ac_model_service

pytestmark = pytest.mark.requires_postgres
MODELS = f"{PREFIX}/ac-models"  # 空调模型接口前缀


async def test_shutdown_queries_stay_available_without_startup_batch_reads(
    app_context: AppContext, sign: SignHeaders, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证停机模式创建与查询不依赖开机训练数据。

    Args: app_context, sign, monkeypatch。
    """
    client = app_context.client
    room = await seed_room(app_context.session, has_startup_batch=False)
    unavailable = AsyncMock(side_effect=AssertionError("意外查询开机训练数据"))
    monkeypatch.setattr(ac_startup_batch_crud, "find_current", unavailable)
    monkeypatch.setattr(
        ac_model_service, "current_batch_identities", unavailable
    )
    monkeypatch.setattr(ac_model_query, "load_configurations", unavailable)
    payload = create_body(room, prediction_mode="shutdown", serving_sets=[])
    response = await client.post(
        MODELS,
        headers=sign(TRAIN_PERMISSIONS),
        json=payload,
    )
    assert response.status_code == 202, response.text
    data = response.json()["data"]
    viewer = sign([AC_VIEW])
    detail = await client.get(f"{MODELS}/{data['id']}", headers=viewer)
    listing = await client.get(
        MODELS, params={"room_id": str(room.room_id)}, headers=viewer
    )
    assert detail.json()["data"] == data
    assert listing.json()["data"] == [data]
    unavailable.assert_not_awaited()


async def test_unbound_creation_rejects_both_prediction_kinds(
    app_context: AppContext,
) -> None:
    """验证未绑定训练工作流时拒绝创建各模式模型。Args: app_context。"""
    room = await seed_room(app_context.session)
    for mode in ("startup", "shutdown", "both"):
        body = create_body(room, prediction_mode=mode)
        body.pop("training_pipeline_id")
        rejected = await app_context.client.post(MODELS, json=body)
        assert rejected.status_code == 400
        assert "工作流" in rejected.text


@pytest.mark.parametrize("mode", [None, "startup"])
async def test_startup_creation_queues_training_and_reports_legacy_mode(
    app_context: AppContext, sign: SignHeaders, mode: str | None
) -> None:
    """验证开机模式创建会触发训练入队并兼容历史模式展示。

    Args: app_context, sign, mode。
    """
    client, session = app_context.client, app_context.session
    room = await seed_room(session)
    body = create_body(room)
    if mode is not None:
        body["prediction_mode"] = mode
    manager = sign(TRAIN_PERMISSIONS)
    created = await client.post(MODELS, headers=manager, json=body)
    assert created.status_code == 202, created.text
    data = created.json()["data"]
    assert data["prediction_mode"] == (mode or "startup")
    assert data["status"] == "queued"
    row = await session.get(AcModel, uuid.UUID(data["id"]))
    assert row is not None
    assert row.training_dispatch_id is not None
    if mode is None:
        row.prediction_mode = None
        await session.flush()
        response = await client.get(
            f"{MODELS}/{row.id}", headers=sign([AC_VIEW])
        )
        assert response.json()["data"]["prediction_mode"] == "both"


@pytest.mark.parametrize("mode", ["startup"])
async def test_startup_requires_a_serving_set_and_a_startup_batch(
    app_context: AppContext, sign: SignHeaders, mode: str
) -> None:
    """验证开机模式创建必须具备服务组合与开机批次。

    Args: app_context, sign, mode。
    """
    client, room = (
        app_context.client,
        await seed_room(app_context.session, has_startup_batch=False),
    )
    manager = sign(TRAIN_PERMISSIONS)
    body = create_body(room, prediction_mode=mode)
    no_batch = await client.post(MODELS, headers=manager, json=body)
    assert no_batch.status_code == 409
    no_groups = await client.post(
        MODELS, headers=manager, json={**body, "serving_sets": []}
    )
    assert no_groups.status_code == 400
    assert "服务组合" in no_groups.text
