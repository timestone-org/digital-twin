"""验证异步建模执行的入队、并发互斥、取消、重投递与保留期语义。"""

import uuid
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession
from unit.database_fakes import MakerSessions

from integration.modeling_helpers import (
    HTTP_ACCEPTED,
    HTTP_CONFLICT,
    PIPELINES,
    RUNS,
    code_of,
    create_pipeline,
    data_of,
    drive_run,
    linear_graph,
)
from integration.test_modeling_api import _seed_ledger
from platform_server.apps.modeling.crud import node_run_crud, run_crud
from platform_server.apps.modeling.services import run_dispatch
from platform_server.apps.modeling.services.retention import (
    LEFTOVER_REASONS,
    RetentionOptions,
    converge_pipeline,
    reap_stale,
    sweep_expired,
)
from platform_server.apps.modeling.services.run_dispatch import (
    INTERRUPTED_REASON,
    RUN_INTERRUPTED,
    RUN_ORPHANED,
)

pytestmark = pytest.mark.requires_postgres

RUN_ALREADY_ACTIVE = 41406  # 流水线已有运行任务错误码
STALE_MINUTES = 30  # 在途任务判定陈旧的分钟数


async def _start(client: httpx.AsyncClient, pipeline_id: str) -> dict[str, Any]:
    """发起流水线运行但不驱动执行。Args: client, pipeline_id。"""
    response = await client.post(
        f"{PIPELINES}/{pipeline_id}:run", json={"trigger": "manual"}
    )
    assert response.status_code == HTTP_ACCEPTED, response.text
    return dict(data_of(response))


async def test_starting_a_run_only_enqueues_it(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证发起运行仅入队并返回待执行状态。Args: app_client, db_session。"""
    await _seed_ledger(app_client, db_session, "energy_q1")
    created = await create_pipeline(app_client, "q1", linear_graph("energy_q1"))
    run = await _start(app_client, created["id"])
    assert run["status"] == "pending"
    assert run["nodes"] == []
    assert run["started_at"] is None


async def _beyond_keep(
    sessions: MakerSessions, pipeline_id: str, keep: int
) -> list[uuid.UUID]:
    """查询超出保留数量上限的运行标识列表。

    Args: sessions, pipeline_id, keep。
    """
    async with sessions.session() as session:
        return await run_crud.ids_beyond_keep(
            session,
            pipeline_id=uuid.UUID(pipeline_id),
            keep=keep,
            exclude=frozenset(),
            leftover_reasons=LEFTOVER_REASONS,
        )


async def test_a_second_run_is_rejected_by_the_database(
    app_client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    """验证同一流水线存在在途运行时拒绝重复发起。

    Args: app_client, db_session。
    """
    await _seed_ledger(app_client, db_session, "energy_q2")
    created = await create_pipeline(app_client, "q2", linear_graph("energy_q2"))
    await _start(app_client, created["id"])
    response = await app_client.post(
        f"{PIPELINES}/{created['id']}:run", json={"trigger": "manual"}
    )
    assert response.status_code == HTTP_CONFLICT
    assert code_of(response) == RUN_ALREADY_ACTIVE


async def test_a_finished_run_frees_the_pipeline_again(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证前次运行完成后可再次发起运行。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_q3")
    created = await create_pipeline(app_client, "q3", linear_graph("energy_q3"))
    first = await _start(app_client, created["id"])
    await drive_run(worker_sessions, uuid.UUID(first["id"]))
    second = await _start(app_client, created["id"])
    assert second["id"] != first["id"]


async def test_cancelling_before_the_worker_picks_it_up(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证认领前取消的运行直接终止为已取消状态。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_q4")
    created = await create_pipeline(app_client, "q4", linear_graph("energy_q4"))
    run = await _start(app_client, created["id"])
    cancelled = data_of(await app_client.post(f"{RUNS}/{run['id']}:cancel"))
    assert cancelled["status"] == "cancelling"
    await drive_run(worker_sessions, uuid.UUID(run["id"]))
    detail = data_of(await app_client.get(f"{RUNS}/{run['id']}"))
    assert detail["status"] == "cancelled"
    assert {item["status"] for item in detail["nodes"]} == {"skipped"}


async def test_a_redelivered_run_is_marked_interrupted_not_replayed(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证重投递的运行标记为中断失败而非重放执行。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_q5")
    created = await create_pipeline(app_client, "q5", linear_graph("energy_q5"))
    run = await _start(app_client, created["id"])
    run_id = uuid.UUID(run["id"])
    async with worker_sessions.session() as session:
        row = await run_crud.get(session, run_id)
        assert row is not None
        row.attempt = 1
    report = await drive_run(worker_sessions, run_id)
    assert report.outcome == RUN_INTERRUPTED
    detail = data_of(await app_client.get(f"{RUNS}/{run['id']}"))
    assert detail["status"] == "failed"
    assert detail["error_text"] == INTERRUPTED_REASON


async def test_a_vanished_run_is_orphaned_not_an_error(
    worker_sessions: MakerSessions,
) -> None:
    """验证不存在的运行消息按孤儿丢弃处理。Args: worker_sessions。"""
    report = await drive_run(worker_sessions, uuid.uuid4())
    assert report.outcome == RUN_ORPHANED


async def test_a_stale_run_is_reaped_so_the_pipeline_unlocks(
    app_client: httpx.AsyncClient, worker_sessions: MakerSessions
) -> None:
    """验证心跳陈旧的在途运行会被回收为失败状态。

    Args: app_client, worker_sessions。
    """
    created = await create_pipeline(app_client, "q6", linear_graph("any"))
    run = await _start(app_client, created["id"])
    async with worker_sessions.session() as session:
        row = await run_crud.get(session, uuid.UUID(run["id"]))
        assert row is not None
        row.heartbeat_at = row.created_at.replace(year=2000)
    reaped = await reap_stale(
        worker_sessions, options=_options(keep=20, days=90)
    )
    assert reaped == 1
    detail = data_of(await app_client.get(f"{RUNS}/{run['id']}"))
    assert detail["status"] == "failed"


async def test_converge_keeps_only_the_newest_node_details(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证收敛仅清理旧运行节点明细并保留运行记录。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_q7")
    graph = linear_graph("energy_q7")
    graph["nodes"] = [graph["nodes"][0]]
    graph["edges"] = []
    created = await create_pipeline(app_client, "q7", graph)
    first = await _start(app_client, created["id"])
    await drive_run(worker_sessions, uuid.UUID(first["id"]))
    second = await _start(app_client, created["id"])
    await drive_run(worker_sessions, uuid.UUID(second["id"]))

    removed = await converge_pipeline(
        worker_sessions, pipeline_id=uuid.UUID(created["id"]), keep=1
    )
    assert removed > 0
    async with worker_sessions.session() as session:
        assert (
            await node_run_crud.list_by_run(session, uuid.UUID(first["id"]))
            == []
        )
    assert (
        data_of(await app_client.get(f"{RUNS}/{first['id']}"))["id"]
        == first["id"]
    )


async def test_a_converged_run_leaves_the_list_but_keeps_its_slot(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证已收敛运行不重复入选但仍占用保留名额。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_q8")
    graph = linear_graph("energy_q8")
    graph["nodes"] = [graph["nodes"][0]]
    graph["edges"] = []
    created = await create_pipeline(app_client, "q8", graph)
    ids: list[uuid.UUID] = []
    for _ in range(3):
        run = await _start(app_client, created["id"])
        ids.append(uuid.UUID(run["id"]))
        await drive_run(worker_sessions, ids[-1])

    await converge_pipeline(
        worker_sessions, pipeline_id=uuid.UUID(created["id"]), keep=2
    )
    assert await _beyond_keep(worker_sessions, created["id"], 2) == []
    assert await _beyond_keep(worker_sessions, created["id"], 1) == [ids[1]]


async def test_an_interrupted_run_without_details_is_still_converged(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    worker_sessions: MakerSessions,
) -> None:
    """验证无节点明细的中断运行仍会纳入收敛范围。

    Args: app_client, db_session, worker_sessions。
    """
    await _seed_ledger(app_client, db_session, "energy_q9")
    graph = linear_graph("energy_q9")
    graph["nodes"] = [graph["nodes"][0]]
    graph["edges"] = []
    created = await create_pipeline(app_client, "q9", graph)
    first = uuid.UUID((await _start(app_client, created["id"]))["id"])
    async with worker_sessions.session() as session:
        run = await run_crud.get(session, first)
        assert run is not None
        run.status = "failed"
        run.finished_at = datetime.now(UTC)
        run.error_text = INTERRUPTED_REASON
        run.publication_status = "skipped"
    await drive_run(
        worker_sessions,
        uuid.UUID((await _start(app_client, created["id"]))["id"]),
    )
    assert await _beyond_keep(worker_sessions, created["id"], 1) == [first]


def _options(*, keep: int, days: int) -> RetentionOptions:
    """构造测试用保留与回收策略选项。Args: keep, days。"""
    return RetentionOptions(
        keep_per_pipeline=keep,
        retention_days=days,
        stale_minutes=STALE_MINUTES,
        interval_s=1.0,
    )


async def test_the_sweep_keeps_an_old_run_that_is_still_active(
    app_client: httpx.AsyncClient, worker_sessions: MakerSessions
) -> None:
    """验证清理过期记录时保留仍在途的运行。

    Args: app_client, worker_sessions。
    """
    created = await create_pipeline(
        app_client, "sweepactive", linear_graph("any")
    )
    run = await _start(app_client, created["id"])
    async with worker_sessions.session() as session:
        row = await run_crud.get(session, uuid.UUID(run["id"]))
        assert row is not None
        row.created_at = row.created_at.replace(year=2000)
    removed = await sweep_expired(
        worker_sessions, options=_options(keep=20, days=90), store=None
    )
    assert removed == 0
    async with worker_sessions.session() as session:
        assert await run_crud.get(session, uuid.UUID(run["id"])) is not None


async def test_the_sweep_drops_an_old_finished_unpublished_run(
    app_client: httpx.AsyncClient, worker_sessions: MakerSessions
) -> None:
    """验证清理过期记录时删除未发布的终态旧运行。

    Args: app_client, worker_sessions。
    """
    created = await create_pipeline(
        app_client, "sweepdone", linear_graph("any")
    )
    run = await _start(app_client, created["id"])
    async with worker_sessions.session() as session:
        row = await run_crud.get(session, uuid.UUID(run["id"]))
        assert row is not None
        row.status = "failed"
        row.created_at = row.created_at.replace(year=2000)
    removed = await sweep_expired(
        worker_sessions, options=_options(keep=20, days=90), store=None
    )
    assert removed == 1


async def test_a_run_cancelled_before_pickup_skips_the_data_fetch(
    app_client: httpx.AsyncClient,
    worker_sessions: MakerSessions,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证认领前取消的运行跳过数据预取直接结束。

    Args: app_client, worker_sessions, monkeypatch。
    """
    created = await create_pipeline(app_client, "q4b", linear_graph("any"))
    run = await _start(app_client, created["id"])
    await app_client.post(f"{RUNS}/{run['id']}:cancel")
    fetched: list[object] = []

    async def prefetch(*args: object, **kwargs: object) -> object:
        """记录意外发生的数据预取调用并触发断言失败。Args: args, kwargs。"""
        fetched.append((args, kwargs))
        raise AssertionError("取消了的运行不该取数")

    monkeypatch.setattr(run_dispatch.frame_source, "prefetch", prefetch)
    await drive_run(worker_sessions, uuid.UUID(run["id"]))
    assert fetched == []
    detail = data_of(await app_client.get(f"{RUNS}/{run['id']}"))
    assert detail["status"] == "cancelled"


async def test_the_reaper_does_not_overwrite_a_run_that_just_finished(
    app_client: httpx.AsyncClient,
    worker_sessions: MakerSessions,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证回收任务不会覆盖刚完成落定的运行状态。

    Args: app_client, worker_sessions, monkeypatch。
    """
    created = await create_pipeline(app_client, "q6b", linear_graph("any"))
    run = await _start(app_client, created["id"])
    identity = uuid.UUID(run["id"])
    async with worker_sessions.session() as session:
        row = await run_crud.get(session, identity)
        assert row is not None
        row.status = "succeeded"
        row.finished_at = row.created_at

    async def listed(*args: object, **kwargs: object) -> list[uuid.UUID]:
        """返回预置的陈旧运行标识列表。Args: args, kwargs。"""
        del args, kwargs
        return [identity]

    monkeypatch.setattr(run_crud, "stale_ids", listed)
    reaped = await reap_stale(
        worker_sessions, options=_options(keep=20, days=90)
    )
    assert reaped == 0
    detail = data_of(await app_client.get(f"{RUNS}/{run['id']}"))
    assert detail["status"] == "succeeded"
