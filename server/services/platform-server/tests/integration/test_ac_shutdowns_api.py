"""关机事件面、人工排除、分片抽取与历史关机预测补全的集成测试。"""

import uuid
from datetime import datetime, timedelta
from typing import cast
from urllib.parse import quote

import httpx
import pytest
from conftest import AppContext
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    TZ,
    Seeded,
    SignHeaders,
    create_model,
    seed_room,
)
from integration.hvac_workflow_helpers import (
    binding,
    seed_shutdown_episodes,
    train_graph,
)
from integration.modeling_helpers import data_of, edge, node
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.hvac.models import AcShutdownEpisode, Room, Workshop
from platform_server.apps.hvac.services.ac_shutdown_extract import (
    ShutdownExtractionContext,
    run_shutdown_shard,
)
from platform_server.apps.hvac.services.ac_shutdown_prediction_backfill import (
    run_shutdown_backfill_job,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    ShutdownExtractionRules,
)
from platform_server.apps.hvac.services.ac_shutdown_service import (
    finalize_shutdown_if_complete,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_queue import ShardMessage
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.apps.hvac.shutdowns import (
    SHUTDOWN_OUTCOME_RESTARTED,
    SHUTDOWN_OUTCOME_USABLE,
)
from platform_server.apps.hvac.startups import (
    BACKFILL_STATUS_SUCCEEDED,
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)
from platform_server.apps.modeling.services.workflow_inference import (
    FrozenRegression,
)

pytestmark = pytest.mark.requires_postgres
MISSING_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6"  # 不存在的房间 ID
_TRACEPARENT = "00-" + "1" * 32 + "-" + "2" * 16 + "-01"  # 测试用链路追踪头


class _StaticInference:
    """固定预测值推理替身，用于集成验证关机补全落库与不覆盖口径。"""

    def __init__(self, value: float) -> None:
        """初始化固定失标时长预测值。Args: value。"""
        self._value = value

    async def estimate(
        self,
        version: FrozenRegression,
        configuration: object,
        conditions: object,
    ) -> float:
        """返回预设的失标预测时长。Args: version, configuration, conditions。"""
        del version, configuration, conditions
        return self._value


def _shutdown_rows() -> list[dict[str, object]]:
    """生成 20 轮全停，每 4 轮有 1 轮复开截断，其余第 5 分钟失标。"""
    rows: list[dict[str, object]] = []
    start = datetime.fromisoformat("2026-08-01T09:00:00")
    for cycle in range(20):
        is_censored = cycle % 4 == 2
        stop = start + timedelta(hours=cycle * 6)
        rows.extend(
            {
                "CT": stop + timedelta(minutes=minute),
                "fan_frequency": (
                    25 if minute == -1 or (is_censored and minute == 2) else 0
                ),
                "workshop_temp_avg": 40 if minute == 5 else 23,
                "workshop_humidity_avg": 55,
            }
            for minute in range(-1, 3 if is_censored else 6)
        )
    return rows


def _loss_graph(room_id: uuid.UUID) -> dict[str, object]:
    """构造读取已记录关机批次的最小首次失标回归工作流。Args: room_id。"""
    return {
        "format_version": "1.0",
        "nodes": [
            node(
                "s",
                "hvac_shutdown_source",
                room_id=str(room_id),
                target="loss_minutes",
                feature_set="room",
            ),
            node(
                "p",
                "split_dataset",
                target_column="loss_minutes",
                method="time_order",
                min_test_rows=3,
            ),
            node("m", "regression_model", algorithm="ridge"),
            node("e", "regression_metrics"),
        ],
        "edges": [
            edge("e1", "s", "frame", "p", "frame"),
            edge("e2", "p", "train", "m", "train"),
            edge("e3", "p", "test", "m", "test"),
            edge("e4", "m", "scored", "e", "scored"),
        ],
    }


async def _make_empty_room(session: AsyncSession, label: str) -> uuid.UUID:
    """创建一个不含关机数据的测试房间。Args: session, label。"""
    workshop = Workshop(name=f"{label}车间{uuid.uuid4().hex[:8]}")
    session.add(workshop)
    await session.flush()
    room = Room(workshop_id=workshop.id, name=f"{label}房")
    session.add(room)
    await session.flush()
    return room.id


async def test_empty_room_and_missing_room_responses(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证空房间与不存在房间的关机事件和批次接口响应。

    Args: app_client, db_session。
    """
    room_id = await _make_empty_room(db_session, "空关机")
    episodes = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/shutdown-episodes"
    )
    assert episodes.status_code == 200
    assert episodes.json()["data"] == {
        "items": [],
        "next": None,
        "has_more": False,
    }
    batches = await app_client.get(
        f"{PREFIX}/rooms/{room_id}/shutdown-batches",
        params={"include_source_range": "false"},
    )
    assert batches.status_code == 200
    assert batches.json()["data"]["current"] is None

    missing = await app_client.get(
        f"{PREFIX}/rooms/{MISSING_ID}/shutdown-episodes"
    )
    assert missing.status_code == 404


async def _rebuild_and_finalize(
    app_context: AppContext,
    ac_source: FakeAcSource,
    room_id: uuid.UUID,
    manager: dict[str, str],
) -> None:
    """发起关机重建、执行月分片抽取并完成批次切换。

    Args: app_context, ac_source, room_id, manager。
    """
    rebuilt = await app_context.client.post(
        f"{PREFIX}/rooms/{room_id}/shutdown-batches:rebuild",
        headers={**manager, "Idempotency-Key": f"sd-{uuid.uuid4().hex}"},
        json={
            "window_start": "2026-08-01T00:00:00Z",
            "window_end": "2026-08-07T00:00:00Z",
        },
    )
    assert rebuilt.status_code == 202, rebuilt.text
    batch_id = uuid.UUID(data_of(rebuilt)["batch_id"])
    assert data_of(rebuilt)["shard_total"] == 1
    context = ShutdownExtractionContext(
        reader=AcSourceReader(source=ac_source, timezone=TZ),
        rules=ShutdownExtractionRules(),
        max_rows=60_000,
    )
    run = await run_shutdown_shard(
        app_context.sessions,
        context,
        ShardMessage(
            batch_id=batch_id,
            room_id=room_id,
            month="2026-08",
            traceparent=_TRACEPARENT,
        ),
    )
    assert run.episode_count == 20
    async with app_context.sessions.session() as write:
        promoted = await finalize_shutdown_if_complete(write, batch_id)
        assert promoted is not None


async def _verify_exclusions(
    client: httpx.AsyncClient,
    room_id: uuid.UUID,
    started_at: str,
    headers: tuple[dict[str, str], dict[str, str]],
) -> None:
    """校验关机人工排除的写入、过滤与取消流程。

    Args: client, room_id, started_at, headers。
    """
    viewer, manager = headers
    encoded = quote(started_at, safe="")
    excluded = await client.put(
        f"{PREFIX}/rooms/{room_id}/shutdown-exclusions/{encoded}",
        headers=manager,
        json={"reason": "检修停机"},
    )
    assert excluded.status_code == 200
    filtered = data_of(
        await client.get(
            f"{PREFIX}/rooms/{room_id}/shutdown-episodes",
            headers=viewer,
            params={"include_excluded": "false", "limit": 50},
        )
    )
    assert len(filtered["items"]) == 19
    restored = await client.delete(
        f"{PREFIX}/rooms/{room_id}/shutdown-exclusions/{encoded}",
        headers=manager,
    )
    assert restored.status_code == 204


async def test_rebuild_shard_extract_pagination_and_exclusions(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证关机重建、分片抽取、游标翻页、结果过滤与人工排除。

    Args: app_context, ac_source, sign。
    """
    seeded = await seed_room(app_context.session, has_startup_batch=False)
    await app_context.session.commit()
    ac_source.samples = _shutdown_rows()
    client, viewer, manager = (
        app_context.client,
        sign([AC_VIEW]),
        sign([AC_VIEW, AC_MANAGE]),
    )
    await _rebuild_and_finalize(app_context, ac_source, seeded.room_id, manager)

    url = f"{PREFIX}/rooms/{seeded.room_id}/shutdown-episodes"
    page1 = data_of(await client.get(url, headers=viewer, params={"limit": 5}))
    assert len(page1["items"]) == 5
    assert page1["has_more"] is True
    page2 = data_of(
        await client.get(
            url, headers=viewer, params={"limit": 5, "after": page1["next"]}
        )
    )
    assert page2["items"][0]["started_at"] < page1["items"][-1]["started_at"]
    restarted = data_of(
        await client.get(
            url, headers=viewer, params={"outcome": SHUTDOWN_OUTCOME_RESTARTED}
        )
    )
    assert len(restarted["items"]) == 5
    await _verify_exclusions(
        client,
        seeded.room_id,
        page1["items"][0]["started_at"],
        (viewer, manager),
    )


async def _train_and_bind_loss(
    app_context: AppContext,
    seeded: Seeded,
    ac_source: FakeAcSource,
    author: dict[str, str],
) -> tuple[uuid.UUID, uuid.UUID]:
    """训练首次失标模型并绑定到关机预测配置。

    Args: app_context, seeded, ac_source, author。
    """
    version = await train_graph(
        app_context,
        _loss_graph(seeded.room_id),
        AcSourceReader(source=ac_source, timezone=TZ),
    )
    model = await create_model(
        app_context.client,
        author,
        seeded,
        prediction_mode="shutdown",
        serving_sets=[],
    )
    saved = await app_context.client.put(
        f"{PREFIX}/ac-models/{model['id']}/workflow-bindings",
        headers=author,
        json={"bindings": [binding(None, version, kind="hvac_shutdown_loss")]},
    )
    assert saved.status_code == 200, saved.text
    return uuid.UUID(model["id"]), uuid.UUID(version)


async def _mark_recorded(
    app_context: AppContext,
    batch_id: uuid.UUID,
    started_at: datetime,
    model_id: uuid.UUID,
    version_id: uuid.UUID,
) -> None:
    """将指定关机事件标记为已记录的线上预测值。

    Args: app_context, batch_id, started_at, model_id, version_id。
    """
    async with app_context.sessions.session() as write:
        row = await write.scalar(
            select(AcShutdownEpisode).where(
                AcShutdownEpisode.batch_id == batch_id,
                AcShutdownEpisode.started_at == started_at,
            )
        )
        assert row is not None
        row.predicted_loss_minutes = 99.5
        row.predicted_model_id = model_id
        row.predicted_model_version_id = version_id
        row.prediction_source = PREDICTION_SOURCE_RECORDED
        await write.flush()


async def _assert_shutdown_summary(
    client: httpx.AsyncClient, room_id: uuid.UUID, viewer: dict[str, str]
) -> None:
    """校验关机预测对比摘要中已记录与补全口径的统计结果。

    Args: client, room_id, viewer。
    """
    summary = data_of(
        await client.get(
            f"{PREFIX}/rooms/{room_id}/shutdown-prediction-summary",
            headers=viewer,
        )
    )
    assert (summary["total_episodes"], summary["predicted_episodes"]) == (
        15,
        15,
    )
    assert summary["recorded"]["sample_count"] == 1
    assert summary["backfilled"]["sample_count"] == 14
    recorded_points = [
        p
        for p in summary["points"]
        if p["prediction_source"] == PREDICTION_SOURCE_RECORDED
    ]
    assert recorded_points[0]["predicted_loss_minutes"] == pytest.approx(99.5)
    assert any(
        p["prediction_source"] == PREDICTION_SOURCE_BACKFILLED
        for p in summary["points"]
    )


async def test_shutdown_prediction_backfill_and_summary_preserve_recorded(
    app_context: AppContext, ac_source: FakeAcSource, sign: SignHeaders
) -> None:
    """验证历史关机预测补全与对比摘要保留线上已记录预测。

    Args: app_context, ac_source, sign。
    """
    seeded = await seed_room(app_context.session, has_startup_batch=False)
    batch = await seed_shutdown_episodes(
        app_context.session, seeded, _shutdown_rows()
    )
    await app_context.session.commit()
    author, viewer = sign(TRAIN_PERMISSIONS), sign([AC_VIEW])
    model_id, version_id = await _train_and_bind_loss(
        app_context, seeded, ac_source, author
    )
    usable = data_of(
        await app_context.client.get(
            f"{PREFIX}/rooms/{seeded.room_id}/shutdown-episodes",
            headers=viewer,
            params={"outcome": SHUTDOWN_OUTCOME_USABLE, "limit": 50},
        )
    )["items"]
    assert len(usable) == 15
    await _mark_recorded(
        app_context,
        batch.id,
        datetime.fromisoformat(usable[0]["started_at"]),
        model_id,
        version_id,
    )
    queued = await app_context.client.post(
        f"{PREFIX}/rooms/{seeded.room_id}/shutdown-predictions:backfill",
        headers={**author, "Idempotency-Key": f"bf-{uuid.uuid4().hex}"},
        json={"should_recompute_backfilled": True},
    )
    assert queued.status_code == 202, queued.text
    finished = await run_shutdown_backfill_job(
        app_context.sessions,
        TZ,
        cast(WorkflowInference, _StaticInference(5.0)),
        uuid.UUID(data_of(queued)["id"]),
    )
    assert finished is not None
    assert finished.status == BACKFILL_STATUS_SUCCEEDED
    await _assert_shutdown_summary(app_context.client, seeded.room_id, viewer)
