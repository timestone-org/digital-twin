"""验证模型管理接口的创建、查询、更新、重训、删除与预测分页契约。"""

import uuid
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from integration.ac_model_helpers import (
    MISSING_ID,
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    _mark_trained,
    _workflow_fixture,
    create_body,
    create_model,
    seed_room,
)
from platform_server.apps.hvac.catalog import AC_VIEW
from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.model_statuses import MODEL_STATUS_READY
from platform_server.apps.hvac.models import Room, Workshop

pytestmark = pytest.mark.requires_postgres


async def test_create_queues_training_and_normalizes_sets(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证创建模型返回 202 并规范化服务组合。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(
        app_client,
        manager,
        seeded,
        serving_sets=[[seeded.serials[1], seeded.serials[0]]],
    )
    assert data["status"] == "queued"
    assert data["serving_sets"] == [sorted(seeded.serials)]
    assert data["room"]["name"] == "建模房"
    assert data["metrics"] is None
    assert data["is_batch_stale"] is False


async def test_create_rejects_a_foreign_serial(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证服务组合包含非本房间机组编号时返回 422。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    response = await app_client.post(
        f"{PREFIX}/ac-models",
        json=create_body(seeded, serving_sets=[["K99"]]),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == 422
    assert response.json()["code"] == 41620
    assert "K99" in response.json()["message"]


async def test_create_requires_a_current_batch(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证未生成当前批次数据的房间创建模型返回 409。

    Args: app_client, db_session, sign。
    """
    workshop = Workshop(name=f"车间{uuid.uuid4().hex[:8]}")
    db_session.add(workshop)
    await db_session.flush()
    room = Room(workshop_id=workshop.id, name="没数据房")
    db_session.add(room)
    await db_session.flush()
    response = await app_client.post(
        f"{PREFIX}/ac-models",
        json={
            "room_id": str(room.id),
            "training_pipeline_id": str(
                await _workflow_fixture(db_session, room.id, "startup")
            ),
            "name": "空转",
            "serving_sets": [["K11"]],
        },
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == 409
    assert response.json()["code"] == 41621


async def test_create_rejects_a_duplicate_name_in_the_room(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证同房间下重复模型名称返回 409。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    await create_model(app_client, manager, seeded)
    response = await app_client.post(
        f"{PREFIX}/ac-models", json=create_body(seeded), headers=manager
    )
    assert response.status_code == 409
    assert response.json()["code"] == 41619


async def test_a_racing_duplicate_create_is_409_not_500(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证创建同名模型不走重名预检而由唯一约束直接返回 409。

    Args: app_client, db_session, sign, monkeypatch。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    await create_model(app_client, manager, seeded)
    precheck = AsyncMock(side_effect=AssertionError("不应执行重名预检"))
    monkeypatch.setattr(ac_model_crud, "get_by_name", precheck)
    response = await app_client.post(
        f"{PREFIX}/ac-models", json=create_body(seeded), headers=manager
    )
    assert response.status_code == 409, response.text
    assert response.json()["code"] == 41619
    precheck.assert_not_awaited()


async def test_a_racing_duplicate_rename_is_409_not_500(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证改名为同名模型不走重名预检而由唯一约束直接返回 409。

    Args: app_client, db_session, sign, monkeypatch。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    await create_model(app_client, manager, seeded)
    other = await create_model(app_client, manager, seeded, name="另一个")
    precheck = AsyncMock(side_effect=AssertionError("不应执行重名预检"))
    monkeypatch.setattr(ac_model_crud, "get_by_name", precheck)
    response = await app_client.patch(
        f"{PREFIX}/ac-models/{other['id']}",
        json={"name": "早班模型"},
        headers=manager,
    )
    assert response.status_code == 409, response.text
    assert response.json()["code"] == 41619
    precheck.assert_not_awaited()


async def test_an_overlong_description_is_rejected(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证超长模型描述会被校验拒绝。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    response = await app_client.post(
        f"{PREFIX}/ac-models",
        json=create_body(seeded, description="长" * 501),
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == 400, response.text


async def test_patching_an_empty_description_clears_it(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证提交空白描述会将其清空为空值。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded, description="试用")
    response = await app_client.patch(
        f"{PREFIX}/ac-models/{data['id']}",
        json={"description": "  "},
        headers=manager,
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["description"] is None


async def test_the_list_filters_by_room(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证模型列表接口支持按房间过滤并仅需查看权限。

    Args: app_client, db_session, sign。
    """
    manager = sign(TRAIN_PERMISSIONS)
    first = await seed_room(db_session)
    second = await seed_room(db_session)
    await create_model(app_client, manager, first)
    await create_model(app_client, manager, second, name="另一个")
    listing = await app_client.get(
        f"{PREFIX}/ac-models",
        params={"room_id": str(first.room_id)},
        headers=sign([AC_VIEW]),
    )
    assert listing.status_code == 200
    items = listing.json()["data"]
    assert [item["name"] for item in items] == ["早班模型"]


async def test_patching_serving_sets_resummarizes_in_place(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证更新服务组合会就地重算分组指标而不触发重训。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    solo = [seeded.serials[0]]
    await _mark_trained(db_session, model_id, running_set=solo)
    manager = sign(TRAIN_PERMISSIONS)
    response = await app_client.patch(
        f"{PREFIX}/ac-models/{model_id}",
        json={"serving_sets": [solo, list(seeded.serials)]},
        headers=manager,
    )
    assert response.status_code == 200
    metrics = response.json()["data"]["metrics"]
    assert metrics is not None
    assert metrics["by_set"][seeded.serials[0]]["count"] == 2
    assert metrics["by_set"]["+".join(sorted(seeded.serials))] is None
    assert response.json()["data"]["status"] == MODEL_STATUS_READY


async def test_a_legacy_evaluation_keeps_its_metrics_and_reads_r2_as_null(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证旧版评估记录保留现有指标并将缺失的决定系数读为空值。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    response = await app_client.get(
        f"{PREFIX}/ac-models/{model_id}", headers=sign([AC_VIEW])
    )
    assert response.status_code == 200, response.text
    overall = response.json()["data"]["metrics"]["overall"]
    assert overall["r2"] is None
    assert overall["count"] == 2
    assert overall["mae"] == 2.0
    assert overall["mean_width"] == 15.0
    assert overall["reliability"] == "reliable"


async def test_resummarizing_computes_r2_for_the_new_grouping(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证更新服务组合重汇总时会计算新分组的决定系数。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    solo = [seeded.serials[0]]
    await _mark_trained(db_session, model_id, running_set=solo)
    response = await app_client.patch(
        f"{PREFIX}/ac-models/{model_id}",
        json={"serving_sets": [solo]},
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == 200, response.text
    block = response.json()["data"]["metrics"]["by_set"][seeded.serials[0]]
    assert isinstance(block["r2"], float)


async def test_retrain_conflicts_while_queued(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证模型处于排队中时重复触发重训返回 409。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    response = await app_client.post(
        f"{PREFIX}/ac-models/{data['id']}:retrain", headers=manager
    )
    assert response.status_code == 409
    assert response.json()["code"] == 41623


async def test_retrain_requeues_a_trained_model(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证已训练模型发起重训会返回 202 并重新进入排队态。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    response = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:retrain",
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == 202
    assert response.json()["data"]["status"] == "queued"


async def test_delete_is_idempotent(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证重复删除同一模型均返回 204。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    first = await app_client.delete(
        f"{PREFIX}/ac-models/{data['id']}", headers=manager
    )
    second = await app_client.delete(
        f"{PREFIX}/ac-models/{data['id']}", headers=manager
    )
    assert first.status_code == 204
    assert second.status_code == 204


async def test_prediction_pages_walk_by_page_number(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证预测明细按页码分页无重复且拒绝超大页尺寸。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(
        db_session,
        model_id,
        running_set=[seeded.serials[0]],
        prediction_count=5,
    )
    viewer = sign([AC_VIEW])
    url = f"{PREFIX}/ac-models/{model_id}/predictions"
    first = await app_client.get(url, params={"size": 2}, headers=viewer)
    assert first.status_code == 200
    page = first.json()["data"]
    assert len(page["items"]) == 2
    assert page["total"] == 5
    assert page["page"] == 1
    second = await app_client.get(
        url, params={"size": 2, "page": 2}, headers=viewer
    )
    stamps = [
        item["started_at"]
        for item in page["items"] + second.json()["data"]["items"]
    ]
    assert stamps == sorted(stamps, reverse=True)
    assert len(set(stamps)) == 4
    oversized = await app_client.get(
        url, params={"size": 100000}, headers=viewer
    )
    assert oversized.status_code == 400


async def test_a_missing_model_is_404_everywhere(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证查询不存在模型的详情与预测明细均返回 404。

    Args: app_client, sign。
    """
    viewer = sign([AC_VIEW])
    for url in (
        f"{PREFIX}/ac-models/{MISSING_ID}",
        f"{PREFIX}/ac-models/{MISSING_ID}/predictions",
    ):
        response = await app_client.get(url, headers=viewer)
        assert response.status_code == 404
        assert response.json()["code"] == 41618


async def test_predictions_filter_by_running_set(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证预测明细支持按运行组合筛选结果。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    hit = await app_client.get(
        f"{PREFIX}/ac-models/{model_id}/predictions",
        params={"running_set": seeded.serials[0]},
        headers=sign([AC_VIEW]),
    )
    assert len(hit.json()["data"]["items"]) == 2
    miss = await app_client.get(
        f"{PREFIX}/ac-models/{model_id}/predictions",
        params={"running_set": ",".join(seeded.serials)},
        headers=sign([AC_VIEW]),
    )
    assert miss.json()["data"]["items"] == []
