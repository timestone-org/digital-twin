"""验证空调模型创建与更新的参数校验及错误响应契约。"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from integration.ac_model_helpers import (
    MISSING_ID,
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    create_body,
    create_model,
    seed_room,
)

pytestmark = pytest.mark.requires_postgres


async def test_create_rejects_empty_and_duplicate_sets(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证创建模型拒绝空组合与重复组合。Args: app_client, db_session, sign。"""
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    empty = await app_client.post(
        f"{PREFIX}/ac-models",
        json=create_body(seeded, serving_sets=[[]]),
        headers=manager,
    )
    assert empty.status_code == 422
    assert "不能为空" in empty.json()["message"]
    doubled = await app_client.post(
        f"{PREFIX}/ac-models",
        json=create_body(
            seeded,
            serving_sets=[
                [seeded.serials[0]],
                [seeded.serials[0], seeded.serials[0]],
            ],
        ),
        headers=manager,
    )
    assert doubled.status_code == 422
    assert "重复" in doubled.json()["message"]


async def test_create_in_a_missing_room_is_404(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证在不存在的房间下创建模型返回 404。Args: app_client, sign。"""
    response = await app_client.post(
        f"{PREFIX}/ac-models",
        json={
            "room_id": MISSING_ID,
            "name": "无家可归",
            "training_pipeline_id": MISSING_ID,
            "serving_sets": [["K11"]],
        },
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == 404
    assert response.json()["code"] == 41602


async def test_patch_validates_like_create(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证更新模型校验重名、局部更新与不存在场景。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    first = await create_model(app_client, manager, seeded)
    await create_model(app_client, manager, seeded, name="第二个")
    clash = await app_client.patch(
        f"{PREFIX}/ac-models/{first['id']}",
        json={"name": "第二个"},
        headers=manager,
    )
    assert clash.status_code == 409
    described = await app_client.patch(
        f"{PREFIX}/ac-models/{first['id']}",
        json={"description": "夜班用"},
        headers=manager,
    )
    assert described.json()["data"]["description"] == "夜班用"
    assert described.json()["data"]["name"] == "早班模型"
    missing = await app_client.patch(
        f"{PREFIX}/ac-models/{MISSING_ID}",
        json={"description": "x"},
        headers=manager,
    )
    assert missing.status_code == 404
    retrain_missing = await app_client.post(
        f"{PREFIX}/ac-models/{MISSING_ID}:retrain", headers=manager
    )
    assert retrain_missing.status_code == 404
