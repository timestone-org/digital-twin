"""验证空调模型试算与推荐接口的功能契约与异常边界。"""

import uuid
from decimal import Decimal
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from integration import ac_model_helpers
from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    _mark_trained,
    add_unit,
    create_model,
    seed_room,
)
from platform_server.apps.hvac.catalog import AC_VIEW
from platform_server.apps.hvac.models import (
    AcMetricLimit,
    AcModelArtifact,
    AcUnit,
)
from platform_server.apps.hvac.services import ac_startup_rules

pytestmark = pytest.mark.requires_postgres


async def test_point_workflow_leaves_quantiles_empty_and_marks_extrapolation(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证试算仅返回点预测并正确标记外推与专属状态。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(
        app_client, manager, seeded, serving_sets=[[seeded.serials[0]]]
    )
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    viewer = sign([AC_VIEW])
    body = {
        "running_set": [seeded.serials[0]],
        "readings": {seeded.serials[0]: {"workshop_temp_avg": 30.0}},
        "idle_minutes": 390,
    }
    served = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:predict", json=body, headers=viewer
    )
    assert served.status_code == 200, served.text
    found = served.json()["data"]
    assert found["p10"] is None
    assert found["p90"] is None
    assert found["p50"] >= 0
    assert found["is_in_serving_sets"] is True
    assert found["is_dedicated"] is True
    assert found["reliability"] is None
    outside = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:predict",
        json={**body, "running_set": list(seeded.serials)},
        headers=viewer,
    )
    assert outside.json()["data"]["is_in_serving_sets"] is False
    assert outside.json()["data"]["is_dedicated"] is False


async def test_v3_model_survives_only_the_compatible_revision(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证旧版模型仅在兼容版本与配置下允许试算。

    Args: app_client, db_session, sign, monkeypatch。
    """
    with monkeypatch.context() as old:
        old.setattr(ac_startup_rules, "LOGIC_VERSION", 3)
        old.setattr(ac_model_helpers, "LOGIC_VERSION", 3)
        seeded = await seed_room(db_session)
        limits = await db_session.scalars(
            select(AcMetricLimit)
            .join(AcUnit)
            .where(AcUnit.room_id == seeded.room_id)
            .order_by(AcUnit.serial)
        )
        first, second = limits
        await db_session.delete(second)
        await db_session.flush()
        data = await create_model(
            app_client,
            sign(TRAIN_PERMISSIONS),
            seeded,
        )
        model_id = uuid.UUID(data["id"])
        await _mark_trained(
            db_session, model_id, running_set=[seeded.serials[0]]
        )

    async def predict() -> httpx.Response:
        """发起单次试算请求。"""
        return await app_client.post(
            f"{PREFIX}/ac-models/{model_id}:predict",
            headers=sign([AC_VIEW]),
            json={"running_set": [seeded.serials[0]]},
        )

    with monkeypatch.context() as compatible:
        compatible.setattr(ac_startup_rules, "LOGIC_VERSION", 4)
        assert (await predict()).status_code == 200
    assert (await predict()).status_code == 409
    with monkeypatch.context() as compatible:
        compatible.setattr(ac_startup_rules, "LOGIC_VERSION", 4)
        first.upper_limit = Decimal("27.00")
        await db_session.commit()
        assert (await predict()).status_code == 409


async def test_predict_before_training_is_a_conflict(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证未训练模型的试算请求返回 409 冲突。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    response = await app_client.post(
        f"{PREFIX}/ac-models/{data['id']}:predict",
        json={"running_set": [seeded.serials[0]]},
        headers=sign([AC_VIEW]),
    )
    assert response.status_code == 409
    assert response.json()["code"] == 41622


async def test_predict_rejects_an_unknown_serial(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证试算拒绝未知机组编号并返回 422。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    response = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:predict",
        json={"running_set": ["K99"]},
        headers=sign([AC_VIEW]),
    )
    assert response.status_code == 422
    assert "K99" in response.json()["message"]


async def test_point_workflow_has_no_instant_probability(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证点预测流程不返回即时达标概率。Args: app_client, db_session, sign。"""
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    response = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:predict",
        json={"running_set": [seeded.serials[0]]},
        headers=sign([AC_VIEW]),
    )
    assert response.status_code == 200, response.text
    found = response.json()["data"]
    assert found["instant_probability"] is None


async def test_predict_rejects_an_infinite_reading(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证试算拒绝非有限数值读数并返回 400。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    serial = seeded.serials[0]
    body = (
        f'{{"running_set": ["{serial}"], '
        f'"readings": {{"{serial}": {{"workshop_temp_avg": Infinity}}}}}}'
    )
    response = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:predict",
        content=body,
        headers={**sign([AC_VIEW]), "Content-Type": "application/json"},
    )
    assert response.status_code == 400, response.text


async def test_an_implausible_temperature_counts_as_missing(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证越界温度按缺测口径处理并保持预测一致。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    serial = seeded.serials[0]
    path = f"{PREFIX}/ac-models/{model_id}:predict"
    viewer = sign([AC_VIEW])
    results: list[dict[str, Any]] = []
    for readings in (
        {serial: {"workshop_temp_avg": -265.5, "workshop_humidity_avg": 50}},
        {serial: {"workshop_humidity_avg": 50}},
    ):
        response = await app_client.post(
            path,
            json={"running_set": [serial], "readings": readings},
            headers=viewer,
        )
        assert response.status_code == 200, response.text
        found = response.json()["data"]
        results.append({key: found[key] for key in ("p10", "p50", "p90")})
    assert results[0] == results[1]


async def test_recommend_ranks_every_serving_set(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证推荐接口返回并排序全部服务组合。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    response = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:recommend",
        json={"readings": {seeded.serials[0]: {"workshop_temp_avg": 30.0}}},
        headers=sign([AC_VIEW]),
    )
    assert response.status_code == 200, response.text
    found = response.json()["data"]
    items = found["items"]
    assert len(items) == 2
    keys = [(item["p50"], item["p90"]) for item in items]
    assert keys == sorted(keys)
    assert [item["is_recommended"] for item in items].count(True) == 1
    assert items[0]["is_recommended"] is True
    by_key = {item["set_key"]: item for item in items}
    assert by_key[seeded.serials[0]]["is_dedicated"] is True
    assert by_key["+".join(sorted(seeded.serials))]["is_dedicated"] is False
    for item in items:
        assert item["instant_probability"] is None
        assert item["running_set"] == sorted(item["running_set"])


async def test_compare_room_combinations_without_changing_recommendation(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证对比房间组合不影响正式推荐结果。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    single = [seeded.serials[0]]
    data = await create_model(
        app_client,
        sign(TRAIN_PERMISSIONS),
        seeded,
        serving_sets=[single],
    )
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=single)
    path = f"{PREFIX}/ac-models/{model_id}:recommend"
    viewer = sign([AC_VIEW])
    response = await app_client.post(
        path, headers=viewer, json={"comparison_units": list(seeded.serials)}
    )
    assert response.status_code == 200, response.text
    rows = response.json()["data"]["items"]
    assert len(rows) == 3
    assert [row["running_set"] for row in rows if row["is_recommended"]] == [
        single
    ]
    assert [
        row["running_set"] for row in rows if row["is_in_serving_sets"]
    ] == [single]
    assert all(
        row["p10"] is None and row["p90"] is None and row["p50"] >= 0
        for row in rows
    )
    regular = await app_client.post(path, headers=viewer, json={})
    assert len(regular.json()["data"]["items"]) == 1
    invalid = await app_client.post(
        path, headers=viewer, json={"comparison_units": ["other-room"]}
    )
    assert invalid.status_code == 422


async def test_recommend_before_training_is_a_conflict(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证未训练模型的推荐请求返回 409 冲突。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    response = await app_client.post(
        f"{PREFIX}/ac-models/{data['id']}:recommend",
        json={},
        headers=sign([AC_VIEW]),
    )
    assert response.status_code == 409
    assert response.json()["code"] == 41622


async def test_membership_changes_require_reextract_and_retrain(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证成员变更后拒绝按旧配置推荐并要求重训。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    newcomer = await add_unit(db_session, seeded.room_id, "K13-new")
    patched = await app_client.patch(
        f"{PREFIX}/ac-models/{model_id}",
        json={"serving_sets": [[seeded.serials[0]], [newcomer]]},
        headers=manager,
    )
    assert patched.status_code == 200, patched.text
    response = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:recommend",
        json={},
        headers=sign([AC_VIEW]),
    )
    assert response.status_code == 409
    assert "重训" in response.json()["message"]
    only_new = await app_client.patch(
        f"{PREFIX}/ac-models/{model_id}",
        json={"serving_sets": [[newcomer]]},
        headers=manager,
    )
    assert only_new.status_code == 200
    refused = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:recommend",
        json={},
        headers=sign([AC_VIEW]),
    )
    assert refused.status_code == 409
    assert refused.json()["code"] == 41622


async def test_corrupt_historical_room_artifact_does_not_override_bound_version(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
    """验证历史损坏工件不会覆盖当前已绑定版本的试算。

    Args: app_client, db_session, sign。
    """
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    data = await create_model(app_client, manager, seeded)
    model_id = uuid.UUID(data["id"])
    await _mark_trained(db_session, model_id, running_set=[seeded.serials[0]])
    artifact = await db_session.get(AcModelArtifact, model_id)
    assert artifact is not None
    artifact.digest = "f" * 64
    await db_session.flush()
    response = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:predict",
        json={"running_set": [seeded.serials[0]]},
        headers=sign([AC_VIEW]),
    )
    assert response.status_code == 200
    assert response.json()["data"]["workflow_model_version_id"] is not None
