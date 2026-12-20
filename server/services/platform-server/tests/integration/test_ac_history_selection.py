"""验证历史择模仅使用同房间、已达标且对齐预测的历史样本契约。"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from conftest import AppContext
from sqlalchemy.ext.asyncio import AsyncSession

from integration.ac_model_helpers import seed_room
from integration.hvac_workflow_helpers import (
    seed_native_artifact,
    seed_training_episodes,
    train_version,
)
from integration.legacy_hvac.selection import prefer_recent
from platform_server.apps.hvac.crud import ac_selection, ac_startup_batch_crud
from platform_server.apps.hvac.models import (
    AcModel,
    AcSelectionPolicy,
    AcStartupEpisode,
)
from platform_server.apps.hvac.models.workflow_binding import AcWorkflowBinding
from platform_server.apps.hvac.startups import OUTCOME_USABLE

NOW = datetime(2026, 12, 9, 2, tzinfo=UTC)  # 测试固定基准时间
pytestmark = pytest.mark.requires_postgres


async def make_policy(
    context: AppContext,
) -> tuple[AcSelectionPolicy, uuid.UUID, uuid.UUID]:
    """创建包含候选模型及对应版本的择模策略夹具。

    Args: context。
    """
    session = context.session
    seeded = await seed_room(session)
    await seed_training_episodes(session, seeded)
    await session.commit()
    balanced_version = uuid.UUID(await train_version(context, seeded, None))
    recent_version = uuid.UUID(await train_version(context, seeded, None))
    serial = seeded.serials[0]
    owner, balanced, recent = await _models(session, seeded.room_id, serial)
    for model in [owner, balanced, recent]:
        await seed_native_artifact(session, str(model.id), seeded)
    batch = await ac_startup_batch_crud.find_current(session, seeded.room_id)
    assert batch is not None
    policy = AcSelectionPolicy(
        model_id=owner.id,
        balanced_id=balanced.id,
        recent_id=recent.id,
        balanced_version=balanced_version,
        recent_version=recent_version,
        balanced_trained_at=balanced.trained_at,
        recent_trained_at=recent.trained_at,
        serial=serial,
        min_temp=23,
        max_temp=27,
        humidity_limit=53,
        fingerprint=batch.params_fingerprint,
    )
    session.add(policy)
    for candidate, version_id in [
        (balanced, balanced_version),
        (recent, recent_version),
    ]:
        session.add(
            AcWorkflowBinding(
                model_id=candidate.id,
                kind="hvac_startup",
                serial="",
                model_version_id=version_id,
                updated_by="test",
            )
        )
    await session.flush()
    return policy, seeded.room_id, batch.id


async def test_evidence_uses_only_prior_observable_pairs(
    app_context: AppContext,
) -> None:
    """验证择模证据仅汇总有效时间点之前的对齐预测对。

    Args: app_context。
    """
    db_session = app_context.session
    policy, room, batch = await make_policy(app_context)
    assert await ac_selection.candidates_match(db_session, policy)
    for offset in range(15):
        at = NOW - timedelta(days=offset)
        db_session.add(
            AcStartupEpisode(
                batch_id=batch,
                room_id=room,
                started_at=at,
                complied_at=at + timedelta(minutes=15),
                duration_minutes=15,
                running_set=[policy.serial],
                outcome=OUTCOME_USABLE,
                readings={
                    policy.serial: {
                        "workshop_temp_avg": 25,
                        "workshop_humidity_avg": 50,
                    }
                },
            )
        )
        await ac_selection.record(
            db_session,
            policy,
            at,
            at + timedelta(minutes=16 if offset == 1 else 1),
            (9, 14),
        )
        await ac_selection.record(
            db_session, policy, at, at + timedelta(minutes=2), (99, 99)
        )
    await db_session.flush()
    pairs = await ac_selection.completed_pairs(db_session, policy, NOW)
    assert len(pairs) == 13
    assert set(pairs) == {(15.0, 9.0, 14.0)}
    assert prefer_recent(pairs)
    assert await _unbound_trial_status(app_context, policy) == 409
    candidate = await db_session.get(AcModel, policy.recent_id)
    assert candidate is not None
    candidate.trained_at = NOW
    await db_session.flush()
    assert not await ac_selection.candidates_match(db_session, policy)


def test_minimum_count_error_ties_and_humidity_threshold() -> None:
    """验证择模样本数下限、误差平局处理与湿度判定阈值。"""
    policy = AcSelectionPolicy(min_temp=23, max_temp=27, humidity_limit=53)
    assert ac_selection.qualifies(policy, 23, 51)
    assert not ac_selection.qualifies(policy, 25, 51.01)
    assert not ac_selection.qualifies(policy, 28, 49)
    assert not ac_selection.qualifies(policy, 25, None)
    assert not prefer_recent([(15, 10, 14)] * 11)
    assert prefer_recent([(15, 10, 14)] * 12)
    assert not prefer_recent([(15, 11, 11)] * 12)
    assert not prefer_recent([(15, 13, 15)] * 11 + [(15, 13, 24)])


async def _models(
    session: AsyncSession, room_id: uuid.UUID, serial: str
) -> list[AcModel]:
    """在指定房间内创建正式、均衡与近期三个测试模型记录。

    Args: session, room_id, serial。
    """
    models = [
        AcModel(
            room_id=room_id,
            name=name,
            serving_sets=[[serial]],
            half_life_days=30,
            created_by="test",
            trained_at=NOW - timedelta(days=120),
            metrics={},
            status="ready",
        )
        for name in ["正式", "均衡", "近期"]
    ]
    session.add_all(models)
    await session.flush()

    return models


async def _unbound_trial_status(
    context: AppContext, policy: AcSelectionPolicy
) -> int:
    """同一组样本下试算及推荐走同一候选。Args: context, policy。"""
    from_url = f"/api/v1/platform/ac-models/{policy.model_id}"
    trial = await context.client.post(
        from_url + ":predict",
        json={
            "at": NOW.isoformat(),
            "running_set": [policy.serial],
            "readings": {
                policy.serial: {
                    "workshop_temp_avg": 25,
                    "workshop_humidity_avg": 50,
                }
            },
        },
    )
    return trial.status_code


async def test_unused_selection_policy_does_not_supply_a_prediction(
    app_context: AppContext,
) -> None:
    """验证未绑定的择模策略不会直接提供预测结果。

    Args: app_context。
    """
    policy, _, _ = await make_policy(app_context)
    assert await _unbound_trial_status(app_context, policy) == 409
