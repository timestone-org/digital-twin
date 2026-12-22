"""提供空调模型面集成用例共用的房间夹具、模型创建与训练准备辅助能力。"""

import asyncio
import json
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from integration.ac_frozen_version_fixture import seed_workflow_version
from integration.legacy_hvac.training import train
from lib.db import dialect_name_of, json_text
from platform_server.apps.hvac.model_statuses import (
    MODEL_STATUS_READY,
)
from platform_server.apps.hvac.modeling.features import (
    EpisodeSample,
    StartConditions,
)
from platform_server.apps.hvac.models import (
    AcDataBinding,
    AcDispatch,
    AcMetricLimit,
    AcModel,
    AcModelArtifact,
    AcModelPrediction,
    AcShutdownBatch,
    AcShutdownExclusion,
    AcShutdownPrediction,
    AcShutdownPredictionBackfill,
    AcStartupBatch,
    AcStartupExclusion,
    AcStartupPrediction,
    AcStartupPredictionBackfill,
    AcUnit,
    Room,
    RoomShutdownModelHistory,
    RoomStartupModelHistory,
    Workshop,
)
from platform_server.apps.hvac.rooms import (
    MetricBand,
    RoomUnit,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_startup_rules import (
    LOGIC_VERSION,
    ExtractionRules,
)
from platform_server.apps.hvac.startups import BATCH_STATUS_READY
from platform_server.apps.modeling.models import ModelingPipeline
from platform_server.apps.modeling.schemas.pipeline import PipelineCreateIn
from platform_server.apps.modeling.services.pipeline_service import (
    Actor,
    create_pipeline,
)

PREFIX = "/api/v1/platform"  # 平台接口前缀
BASE = datetime(2026, 1, 5, tzinfo=UTC)  # 测试基准时刻
MISSING_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 不存在的资源标识
TZ = "Asia/Shanghai"  # 测试默认时区
TRAIN_PERMISSIONS = (  # 模型训练相关权限集合
    "ac:manage",
    "ac:view",
    "modeling:view",
    "modeling:run",
    "modeling:publish",
)

# 认证请求头构造器类型
SignHeaders = Callable[..., dict[str, str]]


class Seeded:
    """一个可建模的房间及其两台已绑定数据源的机组。"""

    def __init__(
        self,
        room_id: uuid.UUID,
        serials: tuple[str, str],
        workflows: dict[str, uuid.UUID],
    ) -> None:
        """初始化已播种房间信息。Args: room_id, serials, workflows。"""
        self.room_id = room_id
        self.serials = serials
        self.workflows = workflows


_GRAPH_FIXTURE = (  # 工作流模板测试数据路径
    Path(__file__).resolve().parents[5]
    / "web/app/tests/pages/Modeling/fixtures/hvacDurationGraphs.json"
)


async def _workflow_fixture(
    session: AsyncSession, room_id: uuid.UUID, mode: str
) -> uuid.UUID:
    """基于模板创建房间验证工作流。Args: session, room_id, mode。"""
    template = "hvac_startup" if mode == "startup" else "hvac_shutdown_loss"
    graph = json.loads(await asyncio.to_thread(_GRAPH_FIXTURE.read_text))[
        template
    ]
    graph["nodes"][0]["config"]["room_id"] = str(room_id)
    return (
        await create_pipeline(
            session,
            payload=PipelineCreateIn.model_validate(
                {
                    "code": f"room.{mode}.{room_id.hex}",
                    "name": "验证用房间工作流",
                    "graph": graph,
                }
            ),
            actor=Actor(user_id="fixture", name="测试员"),
        )
    ).id


async def seed_room(
    session: AsyncSession, *, has_startup_batch: bool = True
) -> Seeded:
    """创建房间、机组及数据源绑定，按需附带开机批次。

    Args: session, has_startup_batch。
    """
    suffix = uuid.uuid4().hex[:6]
    serials = (f"K11-{suffix}", f"K12-{suffix}")
    workshop = Workshop(name=f"车间{suffix}")
    session.add(workshop)
    await session.flush()
    room = Room(workshop_id=workshop.id, name="建模房")
    session.add(room)
    await session.flush()
    for serial in serials:
        await _seed_bound_unit(session, room.id, serial)
    await session.flush()
    seeded = Seeded(
        room.id,
        serials,
        {
            mode: await _workflow_fixture(session, room.id, mode)
            for mode in ("startup", "shutdown")
        },
    )
    if not has_startup_batch:
        return seeded
    configuration = await load_configuration(
        session, room.id, timezone=TZ, rules=ExtractionRules()
    )
    session.add(
        AcStartupBatch(
            room_id=room.id,
            params_fingerprint=configuration.fingerprint(),
            configuration_snapshot=configuration.snapshot(),
            logic_version=LOGIC_VERSION,
            window_start=BASE,
            window_end=BASE + timedelta(days=200),
            status=BATCH_STATUS_READY,
            is_current=True,
            shard_total=1,
            shard_done=1,
        )
    )
    await session.flush()
    return seeded


_ROOM_DEPENDENTS = (
    AcStartupPredictionBackfill,
    AcShutdownPredictionBackfill,
    RoomStartupModelHistory,
    RoomShutdownModelHistory,
    AcStartupPrediction,
    AcShutdownPrediction,
    AcStartupExclusion,
    AcShutdownExclusion,
    AcModel,
    AcStartupBatch,
    AcShutdownBatch,
    AcUnit,
)


async def cleanup_committed_room(session: AsyncSession, room: Seeded) -> None:
    """清理房间夹具已提交的关联数据。Args: session, room。"""
    workshop_id = await session.scalar(
        select(Room.workshop_id).where(Room.id == room.room_id)
    )
    models = await session.scalars(
        select(AcModel.id).where(AcModel.room_id == room.room_id)
    )
    startup_batches = await session.scalars(
        select(AcStartupBatch.id).where(AcStartupBatch.room_id == room.room_id)
    )
    shutdown_batches = await session.scalars(
        select(AcShutdownBatch.id).where(
            AcShutdownBatch.room_id == room.room_id
        )
    )
    all_batches = [str(b) for b in (*startup_batches, *shutdown_batches)]
    dialect_name = dialect_name_of(session)
    await session.execute(
        delete(AcDispatch).where(
            json_text(
                AcDispatch.fields, "model_id", dialect_name=dialect_name
            ).in_([str(m) for m in models])
            | json_text(
                AcDispatch.fields, "batch_id", dialect_name=dialect_name
            ).in_(all_batches)
        )
    )
    units = select(AcUnit.id).where(AcUnit.room_id == room.room_id)
    for dependent in (AcDataBinding, AcMetricLimit):
        await session.execute(
            delete(dependent).where(dependent.ac_unit_id.in_(units))
        )
    for model in _ROOM_DEPENDENTS:
        await session.execute(
            delete(model).where(model.room_id == room.room_id)
        )
    await session.execute(
        delete(ModelingPipeline).where(
            ModelingPipeline.id.in_(tuple(room.workflows.values()))
        )
    )
    await session.execute(delete(Room).where(Room.id == room.room_id))
    await session.execute(delete(Workshop).where(Workshop.id == workshop_id))


async def add_unit(
    session: AsyncSession, room_id: uuid.UUID, serial: str
) -> str:
    """向指定房间新增未参与训练的机组。Args: session, room_id, serial。"""
    suffix = uuid.uuid4().hex[:6]
    named = f"{serial}-{suffix}"
    session.add(AcUnit(serial=named, name=named, room_id=room_id))
    await session.flush()
    return named


def create_body(seeded: Seeded, **over: Any) -> dict[str, Any]:
    """构造合法的模型创建请求体。Args: seeded, over。"""
    body: dict[str, Any] = {
        "room_id": str(seeded.room_id),
        "name": "早班模型",
        "serving_sets": [[seeded.serials[0]], list(seeded.serials)],
    }
    if not any(
        k in over
        for k in ("startup_workflow_version_id", "shutdown_workflow_version_id")
    ):
        body["training_pipeline_id"] = str(
            seeded.workflows[
                (
                    "shutdown"
                    if over.get("prediction_mode") == "shutdown"
                    else "startup"
                )
            ]
        )
    body.update(over)
    return body


async def create_model(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    seeded: Seeded,
    **over: Any,
) -> dict[str, Any]:
    """通过接口创建模型并返回响应数据。Args: client, headers, seeded, over。"""
    response = await client.post(
        f"{PREFIX}/ac-models", json=create_body(seeded, **over), headers=headers
    )
    assert response.status_code == 202, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


async def _mark_trained(
    session: AsyncSession,
    model_id: uuid.UUID,
    *,
    running_set: list[str],
    prediction_count: int = 2,
) -> None:
    """将指定模型置为已训练就绪状态并补齐评估记录。

    Args: session, model_id, running_set, prediction_count。
    """
    model = await session.get(AcModel, model_id)
    assert model is not None
    trained = train(
        [_sample(index, running_set) for index in range(30)],
        units=await _trained_units(session, model),
        timezone=TZ,
        half_life_days=180.0,
        serving_sets=[list(item) for item in model.serving_sets],
    )
    session.add(
        AcModelArtifact(
            model_id=model_id,
            payload=trained.artifact.payload,
            digest=trained.artifact.digest,
            format_version=trained.artifact.format_version,
            sklearn_version=trained.artifact.sklearn_version,
        )
    )
    _seed_outcome(model, running_set, prediction_count)
    configuration = await load_configuration(
        session, model.room_id, timezone=TZ, rules=ExtractionRules()
    )
    if model.training_pipeline_id:
        await seed_workflow_version(
            session, model, configuration.fingerprint(), running_set
        )
    model.batch_fingerprint = configuration.fingerprint()
    model.configuration_snapshot = configuration.snapshot()
    for row in _seed_predictions(model_id, running_set, prediction_count):
        session.add(row)
    await session.flush()


async def _trained_units(
    session: AsyncSession, model: AcModel
) -> list[RoomUnit]:
    """读取房间内全部机组及其指标限值。Args: session, model。"""
    rows = await session.execute(
        select(AcUnit.serial).where(AcUnit.room_id == model.room_id)
    )
    band = MetricBand(lower=Decimal(18), upper=Decimal(26))
    return [
        RoomUnit(serial=serial, bands={"workshop_temp_avg": band})
        for serial in sorted(rows.scalars().all())
    ]


def _seed_outcome(
    model: AcModel, running_set: list[str], prediction_count: int
) -> None:
    """写入模型就绪状态与评估指标。

    Args: model, running_set, prediction_count。
    """
    del running_set
    model.status = MODEL_STATUS_READY
    model.trained_at = BASE
    model.feature_version = 1
    model.sample_count = 30
    model.metrics = {
        "overall": {
            "count": prediction_count,
            "mae": 2.0,
            "medae": 2.0,
            "rmse": 2.5,
            "coverage": 1.0,
            "mean_width": 15.0,
        },
        "by_set": {},
    }


def _seed_predictions(
    model_id: uuid.UUID, running_set: list[str], count: int
) -> list[AcModelPrediction]:
    """生成指定数量的折外预测记录。Args: model_id, running_set, count。"""
    return [
        AcModelPrediction(
            model_id=model_id,
            started_at=BASE + timedelta(hours=index),
            running_set=sorted(running_set),
            actual_minutes=20 + index,
            p10=15.0,
            p50=22.0,
            p90=30.0,
            fold=0,
        )
        for index in range(count)
    ]


def _sample(index: int, running_set: list[str]) -> EpisodeSample:
    """生成单条合成训练样本。Args: index, running_set。"""
    over = 1.0 + (index % 5)
    return EpisodeSample(
        conditions=StartConditions(
            started_at=BASE + timedelta(days=index),
            running_set=tuple(sorted(running_set)),
            idle_minutes=300,
            readings={running_set[0]: {"workshop_temp_avg": 26.0 + over}},
        ),
        duration_minutes=int(8 * over),
    )


async def _seed_bound_unit(
    session: AsyncSession, room_id: uuid.UUID, serial: str
) -> None:
    """创建机组及其数据源绑定与指标限值。Args: session, room_id, serial。"""
    unit = AcUnit(serial=serial, name=serial, room_id=room_id)
    session.add(unit)
    await session.flush()
    session.add(
        AcDataBinding(
            ac_unit_id=unit.id,
            dataset="raw_minute",
            source_object=f"v_{serial.replace('-', '_')}",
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
