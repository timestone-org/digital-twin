"""提供空调工作流测试所需的训练样本、模型工件与运行辅助函数。"""

import uuid
from collections.abc import Sequence
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from conftest import AppContext
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    BASE,
    TZ,
    Seeded,
    create_model,
    seed_room,
)
from integration.legacy_hvac.artifact import (
    ModelBundle,
    StagePair,
    seal,
)
from integration.legacy_hvac.estimators import (
    DurationForest,
    ZeroClassifier,
)
from integration.modeling_helpers import (
    PIPELINES,
    RUNS,
    create_pipeline,
    data_of,
    drive_run,
    edge,
    node,
)
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.model_statuses import MODEL_STATUS_READY
from platform_server.apps.hvac.modeling.features import (
    FEATURE_VERSION,
    feature_names,
)
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelArtifact,
    AcShutdownBatch,
    AcStartupEpisode,
)
from platform_server.apps.hvac.services.ac_room_configuration import (
    load_configuration,
)
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
    extract_shutdown_window,
    to_shutdown_episode_row,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    SHUTDOWN_LOGIC_VERSION,
    ShutdownExtractionRules,
    shutdown_fingerprint,
    shutdown_snapshot,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_rules import ExtractionRules
from platform_server.apps.hvac.services.ac_startup_shards import ExtractRange
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
)

NATIVE_P50 = 30.0  # 原生模型中位时长
SINGLE_P50 = 37.0  # 单机工况中位时长
ROOM_P50 = 46.0  # 房间通用中位时长
COMBINATION_P50 = 55.0  # 组合工况中位时长


class FixedDuration(DurationForest):
    """返回固定分位时长的测试用回归器。"""

    def __init__(self, upper_minutes: float) -> None:
        """初始化固定上限时长。Args: upper_minutes。"""
        super().__init__()
        self._upper_minutes = upper_minutes

    def quantiles_many(
        self,
        rows: Sequence[Sequence[float]],
        levels: Sequence[Sequence[float]],
    ) -> list[list[float]]:
        """按预设值返回各行分位时长。Args: rows, levels。"""
        del rows
        known = {0.1: 1.0, 0.5: NATIVE_P50, 0.9: self._upper_minutes}
        return [[known[level] for level in group] for group in levels]


def startup_training_reader() -> AcSourceReader:
    """构造提供训练前置原始读数的测试读取器。"""
    local = BASE.astimezone(ZoneInfo(TZ)).replace(tzinfo=None)
    samples: list[dict[str, object]] = [
        {
            "CT": local + timedelta(days=index, minutes=-1),
            "workshop_temp_avg": 30.0,
            "fan_frequency": 0.0,
        }
        for index in range(80)
    ]
    return AcSourceReader(source=FakeAcSource(samples=samples), timezone=TZ)


async def seed_training_episodes(session: AsyncSession, seeded: Seeded) -> None:
    """写入测试用开机训练事件批次。

    Args: session, seeded。
    """
    batch = await ac_startup_batch_crud.find_current(session, seeded.room_id)
    assert batch is not None
    batch.episode_count = 80
    for index in range(batch.episode_count):
        is_single = index % 2 == 0
        started = BASE + timedelta(days=index)
        duration = 37 if is_single else 55
        session.add(
            AcStartupEpisode(
                batch_id=batch.id,
                room_id=seeded.room_id,
                started_at=started,
                running_set=(
                    [seeded.serials[0]] if is_single else list(seeded.serials)
                ),
                complied_at=started + timedelta(minutes=duration),
                duration_minutes=duration,
                outcome=OUTCOME_USABLE,
                idle_minutes=300,
                readings={
                    serial: {"workshop_temp_avg": 30.0}
                    for serial in seeded.serials
                },
            )
        )
    await session.flush()


_SHUTDOWN_START = datetime.fromisoformat("2026-08-01T00:00:00+08:00")
_SHUTDOWN_END = datetime.fromisoformat("2026-08-07T00:00:00+08:00")


async def _demote_current_shutdown_batch(
    session: AsyncSession, room_id: uuid.UUID
) -> None:
    await session.execute(
        update(AcShutdownBatch)
        .where(
            AcShutdownBatch.room_id == room_id,
            AcShutdownBatch.is_current.is_(True),
        )
        .values(is_current=False)
    )


async def seed_shutdown_episodes(
    session: AsyncSession,
    seeded: Seeded,
    rows: list[dict[str, object]],
    *,
    window_start: datetime = _SHUTDOWN_START,
    window_end: datetime = _SHUTDOWN_END,
) -> AcShutdownBatch:
    """用真实关机抽取规则从原始分钟行种出当前关机批次与事件。

    Args: session, seeded, rows, window_start, window_end。
    """
    rules = ShutdownExtractionRules()
    config = await load_configuration(
        session, seeded.room_id, timezone=TZ, rules=ExtractionRules()
    )
    context = ShutdownExtractionContext(
        reader=AcSourceReader(source=FakeAcSource(samples=rows), timezone=TZ),
        rules=rules,
        max_rows=60_000,
        configuration=config,
    )
    window = ExtractRange(
        write_start=window_start,
        write_end=window_end,
        read_start=window_start - timedelta(minutes=10),
        read_end=window_end + timedelta(minutes=rules.loss_cap_minutes + 1),
    )
    episodes = await extract_shutdown_window(context, window=window)
    await _demote_current_shutdown_batch(session, seeded.room_id)
    batch = AcShutdownBatch(
        room_id=seeded.room_id,
        params_fingerprint=shutdown_fingerprint(config, rules),
        configuration_snapshot=shutdown_snapshot(config, rules),
        logic_version=SHUTDOWN_LOGIC_VERSION,
        window_start=window_start,
        window_end=window_end,
        status=BATCH_STATUS_READY,
        is_current=True,
        shard_total=1,
        shard_done=1,
        episode_count=len(episodes),
    )
    session.add(batch)
    await session.flush()
    session.add_all([to_shutdown_episode_row(batch, item) for item in episodes])
    await session.flush()
    return batch


async def seed_native_artifact(
    session: AsyncSession,
    model_id: str,
    seeded: Seeded,
    *,
    upper_minutes: float = 59.0,
) -> None:
    """写入测试用原生空调模型工件与指标。

    Args: session, model_id, seeded, upper_minutes。
    """
    config = await load_configuration(
        session, seeded.room_id, timezone=TZ, rules=ExtractionRules()
    )
    units = tuple(bound.unit for bound in config.units)
    bundle = ModelBundle(
        feature_version=FEATURE_VERSION,
        feature_names=feature_names(units),
        units=units,
        timezone=TZ,
        half_life_days=180.0,
        pooled=StagePair(ZeroClassifier(), FixedDuration(upper_minutes)),
        by_set={},
    )
    stored = seal(bundle)
    model = await session.get(AcModel, uuid.UUID(model_id))
    assert model is not None
    model.status = MODEL_STATUS_READY
    model.trained_at = BASE
    model.metrics = {
        "overall": {
            "count": 30,
            "mae": 2.0,
            "medae": 2.0,
            "rmse": 2.5,
            "coverage": 1.0,
            "mean_width": 58.0,
        },
        "by_set": {},
    }
    model.feature_version = FEATURE_VERSION
    model.batch_fingerprint = config.fingerprint()
    model.configuration_snapshot = config.snapshot()
    session.add(
        AcModelArtifact(
            model_id=model.id,
            payload=stored.payload,
            digest=stored.digest,
            format_version=stored.format_version,
            sklearn_version=stored.sklearn_version,
        )
    )
    await session.flush()


def workflow_graph(
    room_id: uuid.UUID,
    scope: str | Sequence[str] | None,
    kind: str,
    *,
    precomputed_batch: uuid.UUID | None = None,
) -> dict[str, object]:
    """构造空调回归训练工作流图定义。

    Args: room_id, scope, kind, precomputed_batch。
    """
    target = "hold_minutes" if kind == "hvac_shutdown" else "duration_minutes"
    return {
        "format_version": "1.0",
        "nodes": [
            node(
                "source",
                f"{kind}_source",
                room_id=str(room_id),
                **_source_scope(scope),
                **(
                    {"precomputed_batch_id": str(precomputed_batch)}
                    if precomputed_batch is not None
                    else {}
                ),
            ),
            node(
                "columns",
                "select_columns",
                columns=["mean_temp", target],
            ),
            node(
                "split",
                "split_dataset",
                target_column=target,
                method="time_order",
            ),
            node("fit", "linear_regression"),
            node("evaluation", "regression_metrics"),
        ],
        "edges": [
            edge("read", "source", "frame", "columns", "frame"),
            edge("split-data", "columns", "frame", "split", "frame"),
            edge("train-fit", "split", "train", "fit", "train"),
            edge("test-fit", "split", "test", "fit", "test"),
            edge("score-evaluation", "fit", "scored", "evaluation", "scored"),
        ],
    }


def _source_scope(
    scope: str | Sequence[str] | None,
) -> dict[str, str | list[str]]:
    """生成数据源节点的作用域过滤配置。Args: scope。"""
    if scope is None:
        return {}
    if isinstance(scope, str):
        return {"serial": scope}
    return {"running_set": list(scope)}


async def train_version(
    context: AppContext,
    seeded: Seeded,
    scope: str | Sequence[str] | None,
    *,
    kind: str = "hvac_startup",
    hvac_reader: AcSourceReader | None = None,
) -> str:
    """触发空调工作流训练并返回产出的模型版本标识。

    Args: context, seeded, scope, kind, hvac_reader。
    """
    return await train_graph(
        context, workflow_graph(seeded.room_id, scope, kind), hvac_reader
    )


async def train_graph(
    context: AppContext,
    graph: dict[str, object],
    hvac_reader: AcSourceReader | None = None,
) -> str:
    """提交并执行指定工作流图并返回模型版本标识。

    Args: context, graph, hvac_reader。
    """
    client = context.client
    pipeline = await create_pipeline(
        client, f"hvac-{uuid.uuid4().hex[:8]}", graph
    )
    queued = await client.post(
        f"{PIPELINES}/{pipeline['id']}:run",
        json={"trigger": "manual"},
    )
    assert queued.status_code == 202, queued.text
    run_id = uuid.UUID(data_of(queued)["id"])
    await drive_run(
        context.sessions,
        run_id,
        context.object_store,
        hvac_reader=hvac_reader or startup_training_reader(),
    )
    run = data_of(await client.get(f"{RUNS}/{run_id}"))
    assert run["status"] == "succeeded", run
    assert run["published_version_id"] is not None, run
    return str(run["published_version_id"])


def binding(
    serial: str | None, version: str, *, kind: str = "hvac_startup"
) -> dict[str, str | None]:
    """构造模型版本绑定请求体。Args: serial, version, kind。"""
    return {
        "kind": kind,
        "serial": serial,
        "model_version_id": version,
    }


async def calibrated_room(
    context: AppContext, author: dict[str, str]
) -> tuple[Seeded, str, str, str]:
    """准备包含原生模型与工作流版本的已校准测试房间。

    Args: context, author。
    """
    client, session = context.client, context.session
    seeded = await seed_room(session)
    await seed_training_episodes(session, seeded)
    first, second = seeded.serials
    model = await create_model(
        client, author, seeded, serving_sets=[[first], [first, second]]
    )
    model_id = str(model["id"])
    await seed_native_artifact(session, model_id, seeded)
    startup = await train_version(context, seeded, first)
    pooled = await train_version(context, seeded, None)
    return seeded, model_id, startup, pooled
