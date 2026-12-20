"""验证模型对象读写与失败清理的事务边界契约。"""

from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from asyncpg import CheckViolationError
from conftest import AppContext
from sqlalchemy import event
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, SessionTransaction

from integration.modeling_helpers import (
    HTTP_CREATED,
    HTTP_OK,
    LOAD,
    RUNS,
    TEMPERATURE,
    data_of,
)
from integration.test_modeling_anomaly_models_api import bind_call_fakes
from integration.test_modeling_formula_preview import binary_run, binary_version
from integration.test_modeling_formula_seam import VERSIONS
from integration.test_modeling_open_api import DEPLOYMENTS, OPEN
from platform_server.apps.modeling.models import ModelingModelArtifact

pytestmark = pytest.mark.requires_postgres
MODEL_PREFIX = "modeling/models/"  # 模型对象存储前缀


@contextmanager
def active_transactions() -> Iterator[set[Session]]:
    """跟踪当前活跃的数据库会话集合。"""
    active: set[Session] = set()

    def started(
        session: Session, _transaction: SessionTransaction, _connection: object
    ) -> None:
        """记录开始事务的会话。

        Args: session, _transaction, _connection。
        """
        active.add(session)

    def ended(session: Session, transaction: SessionTransaction) -> None:
        """移除已结束的顶层事务会话。Args: session, transaction。"""
        if transaction.parent is None:
            active.discard(session)

    event.listen(Session, "after_begin", started)
    event.listen(Session, "after_transaction_end", ended)
    try:
        yield active
    finally:
        event.remove(Session, "after_begin", started)
        event.remove(Session, "after_transaction_end", ended)


@pytest.fixture
async def trained_binary(app_context: AppContext) -> str:
    """准备已训练完成的二进制模型运行记录。Args: app_context。"""
    return await binary_run(
        app_context.client,
        app_context.session,
        app_context.sessions,
        app_context.object_store,
    )


@pytest.mark.parametrize("is_deploying", [False, True])
async def test_binary_publication_prepares_the_object_outside_transactions(
    app_context: AppContext,
    trained_binary: str,
    monkeypatch: pytest.MonkeyPatch,
    is_deploying: bool,
) -> None:
    """验证发布模型前读写产物不在数据库事务内。

    Args: app_context, trained_binary, monkeypatch, is_deploying。
    """
    store = app_context.object_store
    calls: list[tuple[str, int]] = []
    read = store.get_bytes
    copy = store.copy
    endpoint = f"{RUNS}/{trained_binary}:deploy" if is_deploying else VERSIONS
    payload = (
        {} if is_deploying else {"run_id": trained_binary, "name": "事务外封存"}
    )
    with active_transactions() as active:

        async def read_object(key: str) -> bytes:
            """记录读取时的活跃事务数并读取对象。Args: key。"""
            calls.append(("read", len(active)))
            return await read(key)

        async def copy_object(
            source: str, target: str, *, expected_etag: str | None = None
        ) -> None:
            """记录复制时的活跃事务数并复制对象。

            Args: source, target, expected_etag。
            """
            calls.append(("copy", len(active)))
            await copy(source, target, expected_etag=expected_etag)

        monkeypatch.setattr(store, "get_bytes", read_object)
        monkeypatch.setattr(store, "copy", copy_object)
        response = await app_context.client.post(
            endpoint,
            json=payload,
            headers={"Idempotency-Key": "binary-publication-tx"},
        )
    expected_status = HTTP_OK if is_deploying else HTTP_CREATED
    assert response.status_code == expected_status, response.text
    assert len(await store.list_prefix(MODEL_PREFIX)) == 1
    assert calls == [("read", 0), ("copy", 0)]


@contextmanager
def publication_commit_failure(
    monkeypatch: pytest.MonkeyPatch, *, is_committed: bool, is_unknown: bool
) -> Iterator[None]:
    """模拟模型产物发布时的数据库提交异常。

    Args: monkeypatch, is_committed, is_unknown。
    """
    publishing: set[Session] = set()
    commit = AsyncSession.commit

    def observe(session: Session, _context: object, _instances: object) -> None:
        """标记写入模型产物记录的会话。

        Args: session, _context, _instances。
        """
        if any(isinstance(row, ModelingModelArtifact) for row in session.new):
            publishing.add(session)

    async def fail_commit(session: AsyncSession) -> None:
        """对发布会话注入指定类型的提交失败。Args: session。"""
        if session.sync_session not in publishing:
            await commit(session)
            return
        publishing.remove(session.sync_session)
        if is_committed:
            await commit(session)
        if is_unknown:
            raise ConnectionError("数据库提交应答丢失")
        raise IntegrityError(None, None, CheckViolationError("提交时约束拒绝"))

    with monkeypatch.context() as patch:
        patch.setattr(AsyncSession, "commit", fail_commit)
        event.listen(Session, "before_flush", observe)
        try:
            yield
        finally:
            event.remove(Session, "before_flush", observe)


@pytest.mark.parametrize("is_keyed", [False, True])
async def test_confirmed_publication_rollback_discards_only_the_copied_object(
    app_context: AppContext,
    trained_binary: str,
    monkeypatch: pytest.MonkeyPatch,
    is_keyed: bool,
) -> None:
    """验证发布回滚仅清理本次复制的模型对象。

    Args: app_context, trained_binary, monkeypatch, is_keyed。
    """
    store = app_context.object_store
    before = dict(store.objects)
    deletions: list[int] = []
    delete_prefix = store.delete_prefix
    payload = {"run_id": trained_binary, "name": "确认回滚"}
    headers = {"Idempotency-Key": "binary-rollback"} if is_keyed else {}
    with active_transactions() as active:

        async def record_delete(prefix: str) -> int:
            """记录删除前缀时的活跃事务数并执行删除。Args: prefix。"""
            deletions.append(len(active))
            return await delete_prefix(prefix)

        monkeypatch.setattr(store, "delete_prefix", record_delete)
        with (
            publication_commit_failure(
                monkeypatch, is_committed=False, is_unknown=False
            ),
            pytest.raises(IntegrityError),
        ):
            await app_context.client.post(
                VERSIONS, json=payload, headers=headers
            )
    assert store.objects == before
    assert deletions == [0]
    assert data_of(await app_context.client.get(VERSIONS))["items"] == []
    if is_keyed:
        retried = await app_context.client.post(
            VERSIONS, json=payload, headers=headers
        )
        assert retried.status_code == HTTP_CREATED, retried.text
        assert len(await store.list_prefix(MODEL_PREFIX)) == 1


@pytest.mark.parametrize("is_committed", [True, False])
async def test_unknown_publication_commit_keeps_the_copy_and_replays_safely(
    app_context: AppContext,
    trained_binary: str,
    monkeypatch: pytest.MonkeyPatch,
    is_committed: bool,
) -> None:
    """验证提交结果未知时保留副本并支持安全重放。

    Args: app_context, trained_binary, monkeypatch, is_committed。
    """
    client = app_context.client
    store = app_context.object_store
    payload = {"run_id": trained_binary, "name": "结果未知"}
    headers = {"Idempotency-Key": "binary-commit-outcome-unknown"}
    with publication_commit_failure(
        monkeypatch, is_committed=is_committed, is_unknown=True
    ):
        failed = await client.post(VERSIONS, json=payload, headers=headers)
    assert failed.status_code == 503, failed.text
    assert "提交结果未确认" in failed.json()["message"]
    keys = await store.list_prefix(MODEL_PREFIX)
    assert len(keys) == 1
    replay = await client.post(VERSIONS, json=payload, headers=headers)
    if is_committed:
        assert replay.status_code == HTTP_CREATED, replay.text
        published = data_of(replay)
        assert keys == [f"{MODEL_PREFIX}{published['id']}/model.pkl"]
        assert published["is_servable"] is True
    else:
        assert replay.status_code == 409, replay.text
        assert replay.json()["code"] == 41443
        assert data_of(await client.get(VERSIONS))["items"] == []
    assert await store.list_prefix(MODEL_PREFIX) == keys


async def test_binary_prediction_releases_database_before_reading_object(
    app_context: AppContext, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证推理读取模型对象前已释放数据库事务。

    Args: app_context, monkeypatch。
    """
    bind_call_fakes(app_context)
    client = app_context.client
    version = await binary_version(
        client,
        app_context.session,
        app_context.sessions,
        app_context.object_store,
    )
    created = await client.post(
        DEPLOYMENTS,
        json={
            "code": "artifact-transaction",
            "name": "合成预测",
            "model_version_id": version["id"],
        },
    )
    assert created.status_code == HTTP_CREATED, created.text
    reads: list[int] = []
    original = app_context.object_store.get_bytes
    with active_transactions() as active:

        async def read(key: str) -> bytes:
            """记录读取时的活跃事务数并读取对象。Args: key。"""
            reads.append(len(active))
            return await original(key)

        monkeypatch.setattr(app_context.object_store, "get_bytes", read)
        response = await client.post(
            f"{OPEN}/artifact-transaction:predict",
            json={"rows": [{TEMPERATURE: 25.0, LOAD: 430.0}]},
        )
    assert response.status_code == HTTP_OK, response.text
    assert len(data_of(response)["predictions"]) == 1
    assert reads == [0]
