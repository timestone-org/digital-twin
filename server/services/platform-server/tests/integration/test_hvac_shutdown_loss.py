"""从 EMS 原始观测验证首次失标预测的 HTTP 契约与拒判条件。"""

from datetime import datetime, timedelta

import pytest
from conftest import AppContext
from sqlalchemy import delete, select
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    create_model,
    seed_room,
)
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
    AcUnit,
)

pytestmark = pytest.mark.requires_postgres
AT = "2026-06-06T14:00:00+08:00"  # 测试基准时刻


def _samples(
    day: int, minutes: int, *, is_completed: bool = True
) -> list[dict[str, object]]:
    """生成停前达标并可选择观测到首次失标的原始分钟行。

    Args: day, minutes, is_completed。"""
    start = datetime.fromisoformat(f"2026-06-{day:02d}T14:00:00")
    return [
        {
            "CT": start + timedelta(minutes=minute),
            "fan_frequency": 25 if minute < 0 else 0,
            "workshop_temp_avg": 23 if minute < minutes else 30,
            "workshop_humidity_avg": 55,
        }
        for minute in range(-1, minutes + int(is_completed))
    ]


async def test_trial_uses_completed_events_of_the_exact_running_group(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证失标试算仅匹配精确机组组合并在已失标时立即返回。

    Args: app_context, ac_source, sign。
    """
    seeded = await seed_room(app_context.session)
    client = app_context.client
    model = await create_model(
        client,
        sign(TRAIN_PERMISSIONS),
        seeded,
        prediction_mode="shutdown",
        serving_sets=[],
    )
    path = f"{PREFIX}/ac-models/{model['id']}:predict-shutdown-loss"
    readings = {
        serial: {"workshop_temp_avg": 24, "workshop_humidity_avg": 51}
        for serial in seeded.serials
    }
    body = {"running_set": list(seeded.serials), "at": AT, "readings": readings}
    ac_source.samples = (
        _samples(1, 7)
        + _samples(2, 10)
        + _samples(3, 12)
        + _samples(4, 40, is_completed=False)
    )
    response = await client.post(path, headers=sign([AC_VIEW]), json=body)
    assert response.status_code == 200, response.text
    assert response.json()["data"]["status"] == "workflow_unavailable"
    assert response.json()["data"]["predicted_loss_minutes"] is None
    other = await client.post(
        path,
        headers=sign([AC_VIEW]),
        json={**body, "running_set": [seeded.serials[0]]},
    )
    assert other.json()["data"]["status"] == "workflow_unavailable"
    assert other.json()["data"]["sample_count"] == 0
    reads_before = len(ac_source.queries)
    readings[seeded.serials[1]]["workshop_temp_avg"] = 27
    immediate = await client.post(path, headers=sign([AC_VIEW]), json=body)
    assert immediate.json()["data"]["predicted_loss_minutes"] is None
    assert immediate.json()["data"]["predicted_loss_at"] is None
    assert len(ac_source.queries) == reads_before


async def test_as_of_trial_accepts_only_complete_measured_group(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证指定时刻试算校验机组完整度、输入合法性与权限。

    Args: app_context, ac_source, sign。
    """
    seeded = await seed_room(app_context.session)
    client = app_context.client
    model = await create_model(
        client,
        sign(TRAIN_PERMISSIONS),
        seeded,
        prediction_mode="shutdown",
        serving_sets=[],
    )
    path = f"{PREFIX}/ac-models/{model['id']}:predict-shutdown-loss"
    body = {"running_set": list(seeded.serials), "at": AT}
    row = _samples(6, 1)[0]
    ac_source.samples = [{**row, "workshop_temp_avg": 27}]
    response = await client.post(path, headers=sign([AC_VIEW]), json=body)
    assert response.json()["data"]["predicted_loss_minutes"] is None
    assert ac_source.queries[-1][1]["range_end"] == datetime.fromisoformat(
        "2026-06-06T14:00:00"
    )
    ac_source.samples = [{**row, "fan_frequency": -1}]
    missing = await client.post(path, headers=sign([AC_VIEW]), json=body)
    assert missing.json()["data"]["status"] == "missing_readings"
    invalid = await client.post(
        path, headers=sign([AC_VIEW]), json={**body, "running_set": ["foreign"]}
    )
    assert invalid.status_code == 422
    forbidden = await client.post(path, headers=sign([AC_MANAGE]), json=body)
    assert forbidden.status_code == 403


async def test_loss_reports_missing_inputs_before_loading_history(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证输入缺失、重复、配置缺口与未绑定时提前拒绝加载历史。

    Args: app_context, ac_source, sign。
    """
    client, session = app_context.client, app_context.session
    seeded = await seed_room(session)
    model = await create_model(
        client,
        sign(TRAIN_PERMISSIONS),
        seeded,
        prediction_mode="shutdown",
        serving_sets=[],
    )
    path = f"{PREFIX}/ac-models/{model['id']}:predict-shutdown-loss"
    body = {"running_set": list(seeded.serials), "at": AT, "readings": {}}
    incomplete = await client.post(path, headers=sign([AC_VIEW]), json=body)
    assert incomplete.json()["data"]["status"] == "missing_readings"
    duplicated = await client.post(
        path,
        headers=sign([AC_VIEW]),
        json={**body, "running_set": [seeded.serials[0]] * 2},
    )
    assert duplicated.status_code == 400
    absent = await client.post(
        f"{PREFIX}/ac-models/00000000-0000-0000-0000-000000000001:predict-shutdown-loss",
        headers=sign([AC_VIEW]),
        json=body,
    )
    assert absent.status_code == 404
    units = select(AcUnit.id).where(AcUnit.room_id == seeded.room_id)
    await session.execute(
        delete(AcMetricLimit).where(AcMetricLimit.ac_unit_id.in_(units))
    )
    unconfigured = await client.post(path, headers=sign([AC_VIEW]), json=body)
    assert unconfigured.json()["data"]["status"] == "no_compliance"
    await session.execute(
        delete(AcDataBinding).where(AcDataBinding.ac_unit_id.in_(units))
    )
    unbound = await client.post(path, headers=sign([AC_VIEW]), json=body)
    assert unbound.json()["data"]["status"] == "incomplete_sources"
    assert not ac_source.queries


async def test_future_trials_require_readings_and_reject_extreme_dates(
    app_context: AppContext,
    ac_source: FakeAcSource,
    sign: SignHeaders,
) -> None:
    """验证未来时刻试算要求提供读数并拒绝极端日期。

    Args: app_context, ac_source, sign。
    """
    client = app_context.client
    seeded = await seed_room(app_context.session)
    model = await create_model(
        client,
        sign(TRAIN_PERMISSIONS),
        seeded,
        prediction_mode="shutdown",
        serving_sets=[],
    )
    path = f"{PREFIX}/ac-models/{model['id']}:predict-shutdown-loss"
    body = {"at": "2080-01-01T08:00:00Z", "running_set": seeded.serials}
    real = await client.post(path, headers=sign([AC_VIEW]), json=body)
    assert real.json()["data"]["status"] == "missing_readings"
    assert not ac_source.queries
    readings = {
        serial: {"workshop_temp_avg": 30, "workshop_humidity_avg": 50}
        for serial in seeded.serials
    }
    trial = await client.post(
        path, headers=sign([AC_VIEW]), json={**body, "readings": readings}
    )
    assert trial.json()["data"]["predicted_loss_at"] is None
    for at in ("0001-01-01T00:00:00+08:00", "9999-12-31T23:59:59Z"):
        invalid = await client.post(
            path, headers=sign([AC_VIEW]), json={**body, "at": at}
        )
        assert invalid.status_code == 400
