"""提供两季空调抽取与训练集成用例共用的受控数据与流程辅助函数。"""

import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import cast

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.ac_frozen_version_fixture import seed_workflow_version
from integration.ac_model_helpers import _workflow_fixture
from integration.legacy_ac_trainer import run_training
from integration.test_ac_model_training_flow import OneSessionDatabase
from integration.test_ac_startup_batches_api import PREFIX, bound_room
from integration.test_ac_startup_daily import StubReader
from lib.db import Database
from platform_server.apps.hvac.models import AcModel, AcUnit
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_source_reader import SourceRow
from platform_server.apps.hvac.services.ac_startup_extract import (
    ExtractionContext,
    run_shard,
)
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_service import (
    finalize_if_complete,
    request_rebuild,
)


def policy_body() -> dict[str, object]:
    """构造包含冬夏两季限值的合规策略请求体。"""
    return {
        "winter_period": {"start": "11-15", "end": "03-15"},
        "non_winter": [
            {
                "metric": "workshop_temp_avg",
                "lower_limit": "24",
                "upper_limit": "28",
            },
            {
                "metric": "workshop_humidity_avg",
                "lower_limit": "55",
                "upper_limit": "65",
            },
        ],
        "winter": [
            {
                "metric": "workshop_temp_avg",
                "lower_limit": "20",
                "upper_limit": "24",
            },
            {
                "metric": "workshop_humidity_avg",
                "lower_limit": "45",
                "upper_limit": "55",
            },
        ],
    }


def historical_rows() -> list[SourceRow]:
    """生成覆盖冬夏两季的合成历史分钟读数。"""
    return [
        SourceRow(
            ts=datetime(2026, month, day, 1, tzinfo=UTC)
            + timedelta(minutes=offset),
            values={
                "fan_frequency": 0.0 if offset < 0 else 40.0,
                "workshop_temp_avg": 22.0 if offset < 10 else 26.0,
                "workshop_humidity_avg": 50.0 if offset < 10 else 60.0,
            },
        )
        for month in (1, 7)
        for day in range(1, 21)
        for offset in range(-35, 16)
    ]


@dataclass(frozen=True)
class SeasonalModel:
    """记录已完成两季训练的模型及其关联房间与机组信息。"""

    room_id: uuid.UUID
    unit_id: uuid.UUID
    serial: str
    model_id: uuid.UUID


async def extract_seasons(
    session: AsyncSession, room_id: uuid.UUID, worker_sessions: MakerSessions
) -> None:
    """执行两季历史数据的重建与汇总校验。

    Args: session, room_id, worker_sessions。
    """
    rules = ExtractionRules()
    plan = await request_rebuild(
        session,
        room_id=room_id,
        window=TimeWindow(
            datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 8, 1, tzinfo=UTC)
        ),
        rules=rules,
        timezone="Asia/Shanghai",
    )
    context = ExtractionContext(StubReader(historical_rows()), rules, 100000)
    for message in plan.messages:
        await run_shard(worker_sessions, context, message)
    batch = await finalize_if_complete(session, plan.batch.id)
    assert batch is not None
    assert batch.is_current
    assert batch.episode_count == 40


async def train_seasons(
    client: httpx.AsyncClient,
    session: AsyncSession,
    worker_sessions: MakerSessions,
) -> SeasonalModel:
    """完成合规策略配置、两季抽取与模型训练流程。

    Args: client, session, worker_sessions。
    """
    room_id = await bound_room(session, "两季整链")
    unit = await session.scalar(select(AcUnit).where(AcUnit.room_id == room_id))
    assert unit is not None
    saved = await client.put(
        f"{PREFIX}/ac-units/{unit.id}/compliance-policies", json=policy_body()
    )
    assert saved.status_code == 200, saved.text
    await extract_seasons(session, room_id, worker_sessions)
    made = await client.post(
        f"{PREFIX}/ac-models",
        json={
            "room_id": str(room_id),
            "name": "两季模型",
            "training_pipeline_id": str(
                await _workflow_fixture(session, room_id, "startup")
            ),
            "serving_sets": [[unit.serial]],
        },
    )
    assert made.status_code == 202, made.text
    model_id = uuid.UUID(made.json()["data"]["id"])
    with ThreadPoolExecutor(max_workers=1) as executor:
        trained = await run_training(
            cast(Database, OneSessionDatabase(session)),
            executor=executor,
            timezone="Asia/Shanghai",
            model_id=model_id,
        )
    assert trained.outcome == "trained", trained.reason
    model = await session.get(AcModel, model_id)
    assert model is not None
    assert model.batch_fingerprint
    await seed_workflow_version(
        session,
        model,
        model.batch_fingerprint,
        [unit.serial],
        feature="winter_" + unit.serial,
    )
    return SeasonalModel(room_id, unit.id, unit.serial, model_id)
