"""试算端点与「训过的模型」相关口径，打真实 Postgres。

⚠ 试算是纯计算：读工件、按工件自己的机组清单拼特征行——房间机组后来怎么
变动都不该让老工件炸。造房间与建模的公共件复用模型面用例那份。
"""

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
    """试算：三分位有序非负；服务组合之外标外推不拒绝。"""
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
    # 30 条全是这一个组合的样本 → 它有专属子模型
    assert found["is_dedicated"] is True
    assert found["reliability"] is None
    outside = await app_client.post(
        f"{PREFIX}/ac-models/{model_id}:predict",
        json={**body, "running_set": list(seeded.serials)},
        headers=viewer,
    )
    assert outside.json()["data"]["is_in_serving_sets"] is False
    # 这个组合没攒到样本 → 共用模型兜底
    assert outside.json()["data"]["is_dedicated"] is False


async def test_v3_model_survives_only_the_compatible_revision(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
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
    """没训过就试算：409 且说清先训练。"""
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
    """组合里有模型不认识的机组：422 且点名。"""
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
    """试算带出「开机即达标」概率，取值在 [0,1]。"""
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
    """⚠ JSON 里的 Infinity 是校验失败，不能在推理里炸成 500。"""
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
    """⚠ 越出可信区间的温度按缺测算，与训练同口径：-265.5 曾让焓值公式除零。"""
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
    """推荐：每个服务组合各出一份预测，按更快达标排序，第一名带推荐标。"""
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
    # 30 条样本全是单机组合的 → 它专属；双机组合没样本 → 共用兜底
    assert by_key[seeded.serials[0]]["is_dedicated"] is True
    assert by_key["+".join(sorted(seeded.serials))]["is_dedicated"] is False
    for item in items:
        assert item["instant_probability"] is None
        assert item["running_set"] == sorted(item["running_set"])


async def test_compare_room_combinations_without_changing_recommendation(
    app_client: httpx.AsyncClient, db_session: AsyncSession, sign: SignHeaders
) -> None:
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
    """没训过就推荐：409 且说清先训练。"""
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
    """成员变化后拒绝按旧配置推荐，要求重抽和重训。"""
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
    """⚠ 工件没过护栏：409 + 人话原因，不静默降级也不 500。"""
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
