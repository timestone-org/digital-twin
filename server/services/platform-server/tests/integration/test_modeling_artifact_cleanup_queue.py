"""验证 worker 清理建模产物并重新认领暂时失败的条目。"""

from datetime import timedelta

import pytest
from conftest import AppContext
from unit.source_fakes import InMemoryStream

from lib.objectstore import ObjectStoreUnavailable
from lib.stream import StreamGroup
from platform_server.apps.modeling.crud import artifact_cleanup, schedule
from platform_server.apps.modeling.services.schedule_worker import (
    ModelingScheduler,
    ScheduleWorkerOptions,
)


async def test_scheduler_reclaims_unfinished_artifact_cleanup(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证调度器回收未完成的产物清理任务。

    Args: app_context, monkeypatch。
    """
    store = app_context.object_store
    run_prefix = "modeling/runs/example/"
    run_artifact = f"{run_prefix}result.parquet"
    model_artifact = "modeling/models/example/model.pkl"
    for key in (run_artifact, model_artifact):
        await store.put_bytes(
            key, b"payload", content_type="application/octet-stream"
        )
    async with app_context.sessions.session() as session:
        await artifact_cleanup.enqueue(session, [])
        await artifact_cleanup.enqueue(session, [run_prefix, model_artifact])
        now = await schedule.clock(session)

    worker = ModelingScheduler(
        ScheduleWorkerOptions(
            app_context.sessions,
            InMemoryStream(),
            StreamGroup(stream="test", group="test", consumer="cleanup"),
            store,
        )
    )
    delete = store.delete

    async def fail_temporarily(_key: str) -> None:
        """模拟对象存储临时删除失败。Args: _key。"""
        raise ObjectStoreUnavailable("暂时不可达")

    monkeypatch.setattr(store, "delete", fail_temporarily)
    await worker.tick(now)
    assert await store.stat(run_artifact) is None
    assert await store.stat(model_artifact) is not None
    monkeypatch.setattr(store, "delete", delete)
    await worker.tick(now + timedelta(minutes=1))
    assert await store.stat(model_artifact) is not None
    await worker.tick(now + timedelta(minutes=5))
    assert await store.stat(model_artifact) is None
