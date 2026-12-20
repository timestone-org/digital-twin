"""验证空调模型训练执行流程的取数、拟合与结果持久化契约。"""

import uuid
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import cast

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from integration.legacy_ac_predictor import predict
from integration.legacy_ac_trainer import (
    TRAIN_RUN_FAILED,
    TRAIN_RUN_ORPHANED,
    TRAIN_RUN_TRAINED,
    load_training_inputs,
    mark_failed,
    run_training,
)
from integration.legacy_hvac.artifact import load
from lib.db import Database
from platform_server.apps.hvac.crud import (
    ac_model_artifact_crud,
    ac_model_crud,
    ac_model_prediction_crud,
)
from platform_server.apps.hvac.errors import ModelNotReady
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_FAILED,
    MODEL_STATUS_READY,
)
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcMetricLimit,
    AcModel,
    AcStartupBatch,
    AcStartupEpisode,
    AcStartupExclusion,
    AcUnit,
    Room,
    Workshop,
)
from platform_server.apps.hvac.schemas.ac_model import PredictIn
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    ExtractionRules,
)
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_TIMEOUT,
    OUTCOME_USABLE,
)

pytestmark = pytest.mark.requires_postgres

BASE = datetime(2026, 1, 5, 0, 0, tzinfo=UTC)  # 测试基准时刻
TZ = "Asia/Shanghai"  # 测试默认时区


class OneSessionDatabase:
    """将单个测试会话适配为数据库会话提供器。"""

    def __init__(self, session: AsyncSession) -> None:
        """初始化会话适配对象。Args: session。"""
        self._session = session

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供测试会话上下文。"""
        yield self._session
        await self._session.flush()


async def _seed_unit(
    session: AsyncSession, *, room_id: uuid.UUID, serial: str
) -> None:
    """创建绑定数据源与温度达标范围的测试机组。

    Args: session, room_id, serial。
    """
    unit = AcUnit(serial=serial, name=serial, room_id=room_id)
    session.add(unit)
    await session.flush()
    session.add(
        AcDataBinding(
            ac_unit_id=unit.id,
            dataset="raw_minute",
            source_object=f"v_{serial}",
        )
    )
    session.add(
        AcMetricLimit(
            ac_unit_id=unit.id,
            metric="workshop_temp_avg",
            lower_limit=Decimal(18),
            upper_limit=Decimal(26),
        )
    )


@dataclass(frozen=True)
class SeededRoom:
    """保存测试房间的标识、机组编号与当前批次信息。"""

    room_id: uuid.UUID
    batch_id: uuid.UUID
    serials: tuple[str, str]


async def seed_room(session: AsyncSession, *, episodes: int) -> SeededRoom:
    """创建含两台机组、当前批次及启动事件的测试房间。

    Args: session, episodes。
    """
    suffix = uuid.uuid4().hex[:6]
    serials = (f"K11-{suffix}", f"K12-{suffix}")
    workshop = Workshop(name=f"车间{suffix}")
    session.add(workshop)
    await session.flush()
    room = Room(workshop_id=workshop.id, name="训练房")
    session.add(room)
    await session.flush()
    for serial in serials:
        await _seed_unit(session, room_id=room.id, serial=serial)
    await session.flush()
    configuration = await load_configuration(
        session, room.id, timezone="Asia/Shanghai", rules=ExtractionRules()
    )
    batch = AcStartupBatch(
        room_id=room.id,
        params_fingerprint=configuration.fingerprint(),
        configuration_snapshot=configuration.snapshot(),
        logic_version=LOGIC_VERSION,
        window_start=BASE,
        window_end=BASE + timedelta(days=400),
        status=BATCH_STATUS_READY,
        is_current=True,
        shard_total=1,
        shard_done=1,
        episode_count=episodes,
    )
    session.add(batch)
    await session.flush()
    _seed_episodes(session, batch, serials, episodes)
    await session.flush()
    return SeededRoom(room_id=room.id, batch_id=batch.id, serials=serials)


def make_model(seeded: SeededRoom) -> AcModel:
    """创建待训练的测试模型对象。Args: seeded。"""
    return AcModel(
        room_id=seeded.room_id,
        name="整链",
        serving_sets=[[seeded.serials[0]], list(seeded.serials)],
        half_life_days=180.0,
        created_by="tester",
    )


async def test_training_persists_everything_in_one_go(
    db_session: AsyncSession,
) -> None:
    """验证训练完成后持久化模型状态、指标、预测与可加载工件。

    Args: db_session。
    """
    seeded = await seed_room(db_session, episodes=40)
    model = make_model(seeded)
    db_session.add(model)
    await db_session.flush()
    with ThreadPoolExecutor(max_workers=1) as executor:
        run = await run_training(
            cast(Database, OneSessionDatabase(db_session)),
            executor=executor,
            timezone=TZ,
            model_id=model.id,
        )
    assert run.outcome == TRAIN_RUN_TRAINED
    found = await ac_model_crud.get(db_session, model.id)
    assert found is not None
    assert found.status == MODEL_STATUS_READY
    assert found.sample_count == 40
    batch = await db_session.get(AcStartupBatch, seeded.batch_id)
    assert batch is not None
    assert found.batch_fingerprint == batch.params_fingerprint
    assert found.metrics is not None
    assert found.metrics["overall"]["count"] == 33
    pair_key = "+".join(sorted(seeded.serials))
    assert found.metrics["by_set"][pair_key] is None
    solo = found.metrics["by_set"][seeded.serials[0]]
    assert solo is not None
    assert solo["count"] == 33
    assert isinstance(found.metrics["overall"]["r2"], float)
    assert isinstance(found.metrics["overall"]["hot"]["r2"], float)
    rows = await ac_model_prediction_crud.page(
        db_session, model_id=model.id, running_set=None, offset=0, limit=100
    )
    assert len(rows) == 33
    artifact = await ac_model_artifact_crud.get(db_session, model.id)
    assert artifact is not None
    bundle = load(
        artifact.payload,
        digest=artifact.digest,
        format_version=artifact.format_version,
        trained_sklearn_version=artifact.sklearn_version,
    )
    assert bundle.feature_names


async def test_manual_exclusions_are_left_out_of_training(
    db_session: AsyncSession,
) -> None:
    """验证人工排除的事件不进入训练集。Args: db_session。"""
    seeded = await seed_room(db_session, episodes=40)
    db_session.add(
        AcStartupExclusion(
            room_id=seeded.room_id,
            started_at=BASE,
            reason="手工核对有误",
            excluded_by="tester",
        )
    )
    model = make_model(seeded)
    db_session.add(model)
    await db_session.flush()
    with ThreadPoolExecutor(max_workers=1) as executor:
        run = await run_training(
            cast(Database, OneSessionDatabase(db_session)),
            executor=executor,
            timezone=TZ,
            model_id=model.id,
        )
    assert run.outcome == TRAIN_RUN_TRAINED
    found = await ac_model_crud.get(db_session, model.id)
    assert found is not None
    assert found.sample_count == 39


async def test_precomputed_batch_keeps_provenance_and_supports_inference(
    db_session: AsyncSession,
) -> None:
    """验证指定历史批次可训练试算且保留原始来源标识。Args: db_session。"""
    seeded = await seed_room(db_session, episodes=40)
    batch = await db_session.get(AcStartupBatch, seeded.batch_id)
    assert batch is not None
    batch.configuration_snapshot = None
    batch.params_fingerprint = "legacy-original"
    batch.logic_version = 1
    model = make_model(seeded)
    db_session.add(model)
    await db_session.flush()
    database = cast(Database, OneSessionDatabase(db_session))
    with ThreadPoolExecutor(max_workers=1) as executor:
        strict = await run_training(
            database, executor=executor, timezone=TZ, model_id=model.id
        )
        precomputed = await run_training(
            database,
            executor=executor,
            timezone=TZ,
            model_id=model.id,
            precomputed_batch_id=seeded.batch_id,
        )
    assert strict.outcome == TRAIN_RUN_FAILED
    assert precomputed.outcome == TRAIN_RUN_TRAINED
    assert model.precomputed_batch_id == seeded.batch_id
    assert model.batch_fingerprint == "legacy-original"
    assert model.batch_logic_version == 1
    assert batch.configuration_snapshot is None
    assert batch.params_fingerprint == "legacy-original"
    payload = PredictIn.model_validate(
        {
            "running_set": [seeded.serials[0]],
            "readings": {seeded.serials[0]: {"workshop_temp_avg": 28.0}},
        }
    )
    result = await predict(db_session, model.id, payload, timezone=TZ)
    assert result.p50 > 0
    model.configuration_snapshot = {}
    with pytest.raises(ModelNotReady):
        await predict(db_session, model.id, payload, timezone=TZ)


async def test_precomputed_screen_excludes_conflicts_without_relabeling(
    db_session: AsyncSession,
) -> None:
    """验证历史批次筛选排除冲突与外部机组且不改原标签。Args: db_session。"""
    seeded = await seed_room(db_session, episodes=0)
    compliant = {
        serial: {"workshop_temp_avg": 22.0} for serial in seeded.serials
    }
    over_limit = {seeded.serials[0]: {"workshop_temp_avg": 30.0}}
    cases = (
        (1, seeded.serials[0], compliant, 15),
        (2, seeded.serials[0], over_limit, 0),
        (3, "foreign", over_limit, 15),
        (4, seeded.serials[0], {}, 17),
    )
    for day, serial, readings, duration in cases:
        started = BASE + timedelta(days=day)
        db_session.add(
            AcStartupEpisode(
                batch_id=seeded.batch_id,
                room_id=seeded.room_id,
                started_at=started,
                running_set=[serial],
                complied_at=started + timedelta(minutes=duration),
                duration_minutes=duration,
                outcome=OUTCOME_USABLE,
                readings=readings,
                idle_minutes=100,
            )
        )
    await db_session.flush()
    inputs = await load_training_inputs(
        db_session,
        seeded.room_id,
        timezone=TZ,
        precomputed_batch_id=seeded.batch_id,
    )
    assert [sample.duration_minutes for sample in inputs.samples] == [17]


@pytest.mark.parametrize(
    "duration_minutes", [None, 61], ids=["timeout", "over-limit"]
)
async def test_out_of_scope_episodes_never_reach_the_training_set(
    db_session: AsyncSession,
    duration_minutes: int | None,
) -> None:
    """验证超时及超限事件不进入训练集。Args: db_session, duration_minutes。"""
    seeded = await seed_room(db_session, episodes=30)
    db_session.add(
        AcStartupEpisode(
            batch_id=seeded.batch_id,
            room_id=seeded.room_id,
            started_at=BASE + timedelta(days=300),
            running_set=[seeded.serials[0]],
            complied_at=(
                BASE + timedelta(days=300, minutes=duration_minutes)
                if duration_minutes is not None
                else None
            ),
            duration_minutes=duration_minutes,
            outcome=(
                OUTCOME_TIMEOUT if duration_minutes is None else OUTCOME_USABLE
            ),
            readings={seeded.serials[0]: {"workshop_temp_avg": 30.0}},
            idle_minutes=100,
        )
    )
    model = make_model(seeded)
    db_session.add(model)
    await db_session.flush()
    with ThreadPoolExecutor(max_workers=1) as executor:
        run = await run_training(
            cast(Database, OneSessionDatabase(db_session)),
            executor=executor,
            timezone=TZ,
            model_id=model.id,
        )
    assert run.outcome == TRAIN_RUN_TRAINED
    found = await ac_model_crud.get(db_session, model.id)
    assert found is not None
    assert found.sample_count == 30


async def test_too_few_samples_fail_with_a_human_reason(
    db_session: AsyncSession,
) -> None:
    """验证样本不足时训练失败并记录可读原因。Args: db_session。"""
    seeded = await seed_room(db_session, episodes=5)
    model = make_model(seeded)
    db_session.add(model)
    await db_session.flush()
    with ThreadPoolExecutor(max_workers=1) as executor:
        run = await run_training(
            cast(Database, OneSessionDatabase(db_session)),
            executor=executor,
            timezone=TZ,
            model_id=model.id,
        )
    assert run.outcome == TRAIN_RUN_FAILED
    found = await ac_model_crud.get(db_session, model.id)
    assert found is not None
    assert found.status == MODEL_STATUS_FAILED
    assert found.error is not None
    assert "30" in found.error
    assert await ac_model_artifact_crud.get(db_session, model.id) is None


async def test_a_room_without_a_current_batch_refuses_to_train(
    db_session: AsyncSession,
) -> None:
    """验证缺少当前批次时拒绝训练并提示原因。Args: db_session。"""
    workshop = Workshop(name=f"车间{uuid.uuid4().hex[:8]}")
    db_session.add(workshop)
    await db_session.flush()
    room = Room(workshop_id=workshop.id, name="空房")
    db_session.add(room)
    await db_session.flush()
    model = AcModel(
        room_id=room.id,
        name="整链",
        serving_sets=[["K11"]],
        half_life_days=180.0,
        created_by="tester",
    )
    db_session.add(model)
    await db_session.flush()
    with ThreadPoolExecutor(max_workers=1) as executor:
        run = await run_training(
            cast(Database, OneSessionDatabase(db_session)),
            executor=executor,
            timezone=TZ,
            model_id=model.id,
        )
    assert run.outcome == TRAIN_RUN_FAILED
    found = await ac_model_crud.get(db_session, model.id)
    assert found is not None
    assert found.error is not None
    assert "重算" in found.error


async def test_training_a_deleted_model_is_orphaned(
    db_session: AsyncSession,
) -> None:
    """验证训练已删除模型时按孤儿结果处理。Args: db_session。"""
    with ThreadPoolExecutor(max_workers=1) as executor:
        run = await run_training(
            cast(Database, OneSessionDatabase(db_session)),
            executor=executor,
            timezone=TZ,
            model_id=uuid.uuid4(),
        )
    assert run.outcome == TRAIN_RUN_ORPHANED


async def test_a_room_with_no_bound_units_refuses_to_train(
    db_session: AsyncSession,
) -> None:
    """验证房间无已绑定机组时拒绝训练并提示原因。Args: db_session。"""
    seeded = await seed_room(db_session, episodes=0)
    await db_session.execute(
        delete(AcDataBinding).where(
            AcDataBinding.ac_unit_id.in_(
                select(AcUnit.id).where(AcUnit.room_id == seeded.room_id)
            )
        )
    )
    model = make_model(seeded)
    db_session.add(model)
    await db_session.flush()
    with ThreadPoolExecutor(max_workers=1) as executor:
        run = await run_training(
            cast(Database, OneSessionDatabase(db_session)),
            executor=executor,
            timezone=TZ,
            model_id=model.id,
        )
    assert run.outcome == TRAIN_RUN_FAILED
    found = await ac_model_crud.get(db_session, model.id)
    assert found is not None
    assert found.error is not None
    assert "数据源" in found.error


async def test_marking_a_deleted_model_failed_is_a_noop(
    db_session: AsyncSession,
) -> None:
    """验证标记已删除模型为失败时执行空操作。Args: db_session。"""
    ghost = uuid.uuid4()
    await mark_failed(
        cast(Database, OneSessionDatabase(db_session)),
        ghost,
        reason="超时",
    )
    assert await ac_model_crud.get(db_session, ghost) is None


def _seed_episodes(
    session: AsyncSession,
    batch: AcStartupBatch,
    serials: tuple[str, str],
    episodes: int,
) -> None:
    """为指定批次写入可用启动事件样本。

    Args: session, batch, serials, episodes。
    """
    for index in range(episodes):
        over = 1.0 + (index % 6)
        session.add(
            AcStartupEpisode(
                batch_id=batch.id,
                room_id=batch.room_id,
                started_at=BASE + timedelta(days=index, minutes=index),
                running_set=[serials[0]],
                complied_at=BASE
                + timedelta(days=index, minutes=index + int(8 * over)),
                duration_minutes=int(8 * over),
                outcome=OUTCOME_USABLE,
                readings={serials[0]: {"workshop_temp_avg": 26.0 + over}},
                idle_minutes=390,
            )
        )
