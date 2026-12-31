"""运行编排收尾、异常落终态与取消竞争行为测试。"""

import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from typing import Any, cast

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStore, ObjectStoreError
from platform_server.apps.modeling.errors import RunNotCancellable
from platform_server.apps.modeling.models import ModelingRun
from platform_server.apps.modeling.services import run_dispatch, run_service
from platform_server.apps.modeling.services.artifact_store import (
    SealedArtifact,
)
from platform_server.apps.modeling.services.node_task import (
    NodePayload,
    NodeResult,
)
from platform_server.apps.modeling.services.run_dispatch import (
    ORCHESTRATION_REASON,
    RUN_DONE,
    DispatchOptions,
    execute_run,
)
from platform_server.apps.modeling.services.run_executor import (
    RunOutcome,
    Sources,
)
from platform_server.apps.modeling.services.sessions import Sessions
from unit.modeling_fakes import DirectRunner, linear_frame, linear_graph


@dataclass
class RowSession:
    """只认一条运行行的会话假件。"""

    run: ModelingRun
    added: list[object] = field(default_factory=list[object])

    async def get(self, _model: object, _identity: object, **_kw: Any) -> Any:
        """返回预设运行记录。Args: _model, _identity, _kw。"""
        return self.run

    def add(self, row: object) -> None:
        """记录待写入对象。Args: row。"""
        self.added.append(row)


@dataclass
class RowSessions:
    """每次都交出同一个会话假件的工厂。"""

    current: object

    @asynccontextmanager
    async def session(self) -> AsyncIterator[object]:
        """产出预设会话假件。"""
        yield self.current


@dataclass
class RacingSession:
    """模拟并发读取前后快照的会话假件。"""

    before: ModelingRun
    after: ModelingRun

    async def get(self, _model: object, _identity: object, **kw: Any) -> Any:
        """按查询选项返回提交前后快照。Args: _model, _identity, kw。"""
        return self.after if kw.get("with_for_update") else self.before


class ArtifactRunner:
    """为线性回归步骤附带封存产物的执行器假件。"""

    def __init__(self) -> None:
        """初始化执行器假件。"""
        self._direct = DirectRunner()

    async def run(self, payload: NodePayload) -> NodeResult:
        """就地跑一个算子。Args: payload。"""
        result = await self._direct.run(payload)
        if payload.operator != "linear_regression":
            return result
        return replace(
            result,
            artifact=SealedArtifact(
                payload=b"model", digest="d", format_version=1, runtime={}
            ),
        )


class BrokenStore:
    """写字节一律失败的对象存储。"""

    async def put_bytes(self, *_args: object, **_kwargs: object) -> None:
        """模拟写入对象存储失败。Args: _args, _kwargs。"""
        raise ObjectStoreError("对象存储操作失败")


class InMemoryStore:
    """写字节一律成功的对象存储。"""

    async def put_bytes(self, *_args: object, **_kwargs: object) -> None:
        """模拟写入对象存储成功。Args: _args, _kwargs。"""
        return None  # noqa: RET501


def pending_run() -> ModelingRun:
    """构造待执行的运行记录。"""
    return ModelingRun(
        id=uuid.uuid4(),
        pipeline_id=uuid.uuid4(),
        status="pending",
        attempt=0,
        graph_snapshot=linear_graph().model_dump(mode="json"),
        is_keeping_frames=False,
        publication_status="pending",
    )


def sessions_of(run: ModelingRun) -> Sessions:
    """将运行记录包装为会话工厂。Args: run。"""
    return cast("Sessions", RowSessions(RowSession(run)))


def with_frames(monkeypatch: pytest.MonkeyPatch) -> None:
    """为运行编排注入预设数据帧。Args: monkeypatch。"""

    async def load(*_args: object, **_kwargs: object) -> Sources:
        """返回预设数据帧集合。Args: _args, _kwargs。"""
        return Sources(frames={"s": linear_frame(50)})

    monkeypatch.setattr(run_dispatch, "_load_sources", load)


def options_of(store: object | None = None) -> DispatchOptions:
    """构造运行编排选项。Args: store。"""
    return DispatchOptions(
        runner=ArtifactRunner(),
        tz_offset_minutes=480,
        store=cast("ObjectStore | None", store),
    )


@pytest.mark.parametrize(
    ("store", "reason"),
    [
        (None, "这条流水线产出了二进制模型，而本部署没有配对象存储"),
        (BrokenStore(), "对象存储操作失败"),
    ],
)
async def test_an_artifact_that_cannot_be_written_fails_the_run_at_once(
    monkeypatch: pytest.MonkeyPatch, store: object | None, reason: str
) -> None:
    """验证产物写入失败时立即落失败终态并记录原因。

    Args: monkeypatch, store, reason。
    """
    with_frames(monkeypatch)
    run = pending_run()
    report = await execute_run(
        sessions_of(run), run_id=run.id, options=options_of(store)
    )
    assert (report.outcome, report.status) == (RUN_DONE, "failed")
    assert report.pipeline_id == run.pipeline_id
    assert run.status == "failed"
    assert run.error_text == reason
    assert run.finished_at is not None
    assert run.publication_status == "skipped"


async def test_an_unexpected_source_error_fails_without_leaking_details(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证取数阶段意外异常落失败终态且不泄露内部细节。

    Args: monkeypatch。
    """

    async def explode(*_args: object, **_kwargs: object) -> Sources:
        """模拟取数阶段抛出意外异常。Args: _args, _kwargs。"""
        raise RuntimeError("connection to 10.0.0.1 refused")

    monkeypatch.setattr(run_dispatch, "_load_sources", explode)
    run = pending_run()
    report = await execute_run(
        sessions_of(run), run_id=run.id, options=options_of()
    )
    assert report.status == "failed"
    assert run.status == "failed"
    assert run.error_text == ORCHESTRATION_REASON


async def test_a_cancelled_task_is_not_turned_into_a_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证任务取消时保持运行中而不落失败终态。

    Args: monkeypatch。
    """

    async def cancelled(*_args: object, **_kwargs: object) -> Sources:
        """模拟取数阶段被取消。Args: _args, _kwargs。"""
        raise asyncio.CancelledError

    monkeypatch.setattr(run_dispatch, "_load_sources", cancelled)
    run = pending_run()
    with pytest.raises(asyncio.CancelledError):
        await execute_run(sessions_of(run), run_id=run.id, options=options_of())
    assert run.status == "running"


async def test_cancel_is_rejected_once_the_locked_row_is_terminal() -> None:
    """验证运行已进入终态时拒绝取消请求。"""
    before = pending_run()
    before.status = "running"
    after = pending_run()
    after.status = "succeeded"
    with pytest.raises(RunNotCancellable):
        await run_service.cancel_run(
            cast("AsyncSession", RacingSession(before, after)), after.id
        )
    assert (before.status, after.status) == ("running", "succeeded")


async def test_finish_writes_through_the_row_lock() -> None:
    """验证终态写入作用于最新运行记录。"""
    before = pending_run()
    after = pending_run()
    await run_dispatch._finish(  # pyright: ignore[reportPrivateUsage]
        cast("Sessions", RowSessions(RacingSession(before, after))),
        after.id,
        RunOutcome(status="succeeded", nodes=()),
    )
    assert (before.status, after.status) == ("pending", "succeeded")


async def test_a_cancel_after_the_last_boundary_still_lands_cancelled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证收尾阶段感知到取消请求时落已取消终态。

    Args: monkeypatch。
    """
    with_frames(monkeypatch)
    run = pending_run()

    async def cancelled_too_late(*_args: object) -> bool:
        """模拟收尾前标记取消请求。Args: _args。"""
        run.cancel_requested = True
        run.status = "cancelling"
        return False

    monkeypatch.setattr(run_dispatch, "_is_cancelled", cancelled_too_late)
    report = await execute_run(
        sessions_of(run), run_id=run.id, options=options_of(InMemoryStore())
    )
    assert report.status == "cancelled"
    assert run.status == "cancelled"
    assert run.publication_status == "skipped"
    assert run.finished_at is not None


async def test_a_failure_keeps_its_verdict_when_cancel_was_requested() -> None:
    """验证同时存在取消请求时保留失败终态与原因。"""
    run = pending_run()
    run.status = "cancelling"
    run.cancel_requested = True
    status = await run_dispatch._finish(  # pyright: ignore[reportPrivateUsage]
        sessions_of(run),
        run.id,
        RunOutcome(status="failed", nodes=(), error_text="算不动"),
    )
    assert status == "failed"
    assert (run.status, run.error_text) == ("failed", "算不动")


async def test_a_failed_finish_escapes_so_the_message_stays_pending(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证终态写入失败时异常向外传播。

    Args: monkeypatch。
    """
    with_frames(monkeypatch)
    run = pending_run()

    async def unreachable(*_args: object) -> str:
        """模拟终态写入连接失败。Args: _args。"""
        raise ConnectionError("数据库连不上")

    monkeypatch.setattr(run_dispatch, "_finish", unreachable)
    with pytest.raises(ConnectionError):
        await execute_run(
            sessions_of(run),
            run_id=run.id,
            options=options_of(InMemoryStore()),
        )
