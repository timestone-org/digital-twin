"""通道 B 二进制产物的反序列化与推理离开事件循环（ADR-0048）。"""

import uuid
from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast

import pytest
from sklearn.ensemble import RandomForestRegressor
from sqlalchemy.ext.asyncio import AsyncSession

from lib.objectstore import ObjectStore
from lib.testing import FakeObjectStore
from platform_server.apps.dataset.formula import (
    AsyncBatchAnalysisModel,
    ColumnFormula,
    FormulaError,
    ModelMemo,
    PredictArg,
    build_plan,
    empty_cache,
)
from platform_server.apps.dataset.services import Sessions
from platform_server.apps.dataset.services.record_compute import (
    _answer_async,
    _collect_row_predictions,
    evaluate_row,
)
from platform_server.apps.dataset.services.record_history import ComputeScope
from platform_server.apps.modeling.operators import CHANNEL_BINARY
from platform_server.apps.modeling.schemas import ModelVersionCreateIn
from platform_server.apps.modeling.schemas.graph import (
    GraphEdge,
    GraphNode,
    PipelineGraph,
)
from platform_server.apps.modeling.services import (
    artifact_io,
    artifact_store,
    model_provider,
    model_service,
)
from platform_server.apps.modeling.services.entry_contract import NodeRecord
from platform_server.apps.modeling.services.inference_pool import InferencePool
from platform_server.apps.modeling.services.inference_task import (
    ArtifactIdentity,
    ArtifactLoadRejected,
    RequiredArtifact,
    ScoreRows,
    verify_artifact,
)
from platform_server.apps.modeling.services.pipeline_service import Actor
from platform_server.apps.modeling.services.publish_service import Publishable

VERSION_ID = uuid.UUID("01900000-0000-7000-8000-000000000142")


class _StubInferencePool:
    """记录进程池调度调用，用于断言事件循环未直接反序列化或预测。"""

    def __init__(self) -> None:
        self.calculated: list[Callable[[], Any]] = []
        self.ensured: list[ArtifactIdentity] = []
        self.predicted: list[tuple[ScoreRows, ArtifactIdentity | None]] = []

    async def calculate(self, work: Callable[[], Any]) -> Any:
        self.calculated.append(work)
        return work()

    async def ensure_artifact(
        self, identity: ArtifactIdentity, store: ObjectStore
    ) -> None:
        del store
        self.ensured.append(identity)

    async def predict(
        self,
        rows: ScoreRows,
        identity: ArtifactIdentity | None,
        store: ObjectStore | None,
    ) -> list[float | None]:
        del store
        self.predicted.append((rows, identity))
        answers: list[float | None] = []
        for row_args, _at in rows.rows:
            first = row_args[0]
            assert isinstance(first, (int, float))
            answers.append(float(first) * 2.0)
        return answers


class _TrackedSessions:
    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        yield cast(AsyncSession, object())


def _tree_payload() -> tuple[bytes, dict[str, Any]]:
    tree = RandomForestRegressor(n_estimators=2, max_depth=2, random_state=0)
    tree.fit([[1.0], [2.0], [3.0]], [10.0, 20.0, 30.0])
    sealed = artifact_store.seal(tree)
    meta: dict[str, Any] = {
        "object_key": "modeling/runs/run-1/tree.bin",
        "digest": sealed.digest,
        "size_bytes": sealed.size_bytes,
        "format_version": sealed.format_version,
        "runtime": dict(sealed.runtime),
    }
    return sealed.payload, meta


def _tree_serving() -> dict[str, Any]:
    return {
        "format_version": "2.1",
        "task": "regression",
        "entry_columns": [{"key": "x", "dtype": "number"}],
        "steps": [
            {
                "operator": "tree_regressor",
                "config": {"shape": "forest", "max_depth": 2},
                "fitted": {"feature_keys": ["x"]},
                "expected_input_columns": ["x"],
            }
        ],
    }


def _binary_source(meta: dict[str, Any]) -> model_service.VersionSource:
    graph = PipelineGraph(
        nodes=[
            GraphNode(id="src", operator="ledger_source", config={}),
            GraphNode(id="mdl", operator="tree_regressor", config={}),
        ],
        edges=[
            GraphEdge(
                id="e1",
                from_node="src",
                from_port="frame",
                to_node="mdl",
                to_port="train",
            )
        ],
    )
    records = {
        "src": NodeRecord(
            preview={},
            fitted=None,
            io={"outputs": {"frame": ["x"]}},
        ),
        "mdl": NodeRecord(
            preview={
                "model": {
                    "algo": "tree_regressor",
                    "task": "regression",
                    "serving_channel": CHANNEL_BINARY,
                    "feature_keys": ["x"],
                    "target_key": "y",
                }
            },
            fitted={"feature_keys": ["x"]},
            io={"inputs": {"train": ["x"]}, "outputs": {"model": []}},
            artifact=meta,
        ),
    }
    run = model_service.RunSnapshot(
        id=uuid.uuid4(),
        pipeline_id=uuid.uuid4(),
        row_count=3,
        graph_snapshot={},
    )
    return model_service.VersionSource(run=run, records=records, graph=graph)


async def test_prepare_version_offloads_binary_load_and_smoke_to_inference_pool(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload, meta = _tree_payload()
    store = FakeObjectStore()
    await store.put_bytes(
        meta["object_key"], payload, content_type="application/octet-stream"
    )
    source = _binary_source(meta)
    stub_pool = _StubInferencePool()

    async def _forbid_fetch(*_args: object, **_kwargs: object) -> object:
        raise AssertionError("publish path must not call artifact_io.fetch")

    monkeypatch.setattr(artifact_io, "fetch", _forbid_fetch)
    monkeypatch.setattr(
        model_service,
        "inspect_run",
        lambda _g, _r, estimator: Publishable(
            is_servable=estimator is not None,
            reason="" if estimator is not None else "missing",
            serving=_tree_serving(),
            feature_keys=("x",),
            target_key="y",
            algo="tree_regressor",
            task="regression",
            channel=CHANNEL_BINARY,
        ),
    )

    prepared = await model_service.prepare_version(
        source,
        ModelVersionCreateIn(run_id=source.run.id, name="tree-v1"),
        Actor(user_id="u1", name="tester"),
        store,
        inference=cast(InferencePool, stub_pool),
    )
    assert len(stub_pool.calculated) == 1
    assert prepared.draft.verdict.is_servable is True
    assert prepared.object_key.startswith("modeling/models/")


async def test_prepare_version_skips_promote_when_binary_digest_rejected() -> (
    None
):
    payload, meta = _tree_payload()
    meta["digest"] = "0" * 64
    store = FakeObjectStore()
    await store.put_bytes(
        meta["object_key"], payload, content_type="application/octet-stream"
    )
    source = _binary_source(meta)
    stub_pool = _StubInferencePool()

    prepared = await model_service.prepare_version(
        source,
        ModelVersionCreateIn(run_id=source.run.id, name="bad-tree"),
        Actor(user_id="u1", name="tester"),
        store,
        inference=cast(InferencePool, stub_pool),
    )
    assert len(stub_pool.calculated) == 1
    assert prepared.draft.verdict.is_servable is False
    assert prepared.object_key == ""


async def test_modeling_provider_offloads_binary_to_pool(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload, meta = _tree_payload()
    store = FakeObjectStore()
    await store.put_bytes(
        meta["object_key"], payload, content_type="application/octet-stream"
    )
    binding = SimpleNamespace(
        fx_code="tree_fx", is_enabled=True, model_version_id=VERSION_ID
    )
    version = SimpleNamespace(
        id=VERSION_ID,
        servable=True,
        serving_channel=CHANNEL_BINARY,
        serving_json=_tree_serving(),
        unservable_reason=None,
    )
    artifact = SimpleNamespace(
        object_key=meta["object_key"],
        digest=meta["digest"],
        format_version=meta["format_version"],
        runtime_json=meta["runtime"],
    )

    async def _bindings(*_args: object) -> list[object]:
        return [binding]

    async def _version(*_args: object) -> object:
        return version

    async def _artifact(*_args: object) -> object:
        return artifact

    async def _forbid_fetch(*_args: object, **_kwargs: object) -> object:
        raise AssertionError(
            "provider with pool must not call artifact_io.fetch"
        )

    monkeypatch.setattr(model_provider.binding_crud, "list_by_codes", _bindings)
    monkeypatch.setattr(model_provider.model_version_crud, "get", _version)
    monkeypatch.setattr(
        model_provider.model_artifact_crud, "get_by_version", _artifact
    )
    monkeypatch.setattr(model_provider.artifact_io, "fetch", _forbid_fetch)

    stub_pool = _StubInferencePool()
    provider = model_provider.ModelingAnalysisProvider(
        store=store, inference=cast(InferencePool, stub_pool)
    )
    loaded = await provider.load(
        cast(Sessions, _TrackedSessions()), frozenset({"tree_fx"})
    )
    model = loaded["tree_fx"]
    assert isinstance(model, AsyncBatchAnalysisModel)
    assert len(stub_pool.ensured) == 1
    assert await model.predict_many_async([([4.0], None)]) == [8.0]
    assert len(stub_pool.predicted) == 1
    with pytest.raises(FormulaError, match="异步求值"):
        cast(model_provider.AnalysisModel, model).predict([4.0])


async def test_collect_row_predictions_handles_chains_and_errors() -> None:
    class _AsyncTestModel:
        should_batch = True

        def __init__(self) -> None:
            self.batch_calls = 0

        def predict(
            self, args: Sequence[PredictArg], at: datetime | None = None
        ) -> float | None:
            del args, at
            raise AssertionError("sync predict must never run for async model")

        async def predict_async(
            self, args: Sequence[PredictArg], at: datetime | None = None
        ) -> float | None:
            del at
            value = args[0]
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                return None
            if value < 0:
                raise FormulaError("输入不能为负")
            return float(value) + 10.0

        async def predict_many_async(
            self,
            rows: Sequence[tuple[Sequence[PredictArg], datetime | None]],
        ) -> list[float | None]:
            self.batch_calls += 1
            return [await self.predict_async(args, at) for args, at in rows]

    model = _AsyncTestModel()
    plan = build_plan(
        [
            ColumnFormula(key="p1", name="一阶", formula="PREDICT('m', {x})"),
            ColumnFormula(key="p2", name="二阶", formula="PREDICT('m', {p1})"),
            ColumnFormula(
                key="bad", name="坏行", formula="PREDICT('m', {neg})"
            ),
        ],
        known_keys={"x", "neg", "p1", "p2", "bad"},
    )
    scope = ComputeScope(
        plan=plan,
        table_ids={},
        timezone=UTC,
        models={"m": model},
    )
    ts = datetime(2026, 6, 1, tzinfo=UTC)
    values: dict[str, Any] = {"x": 5.0, "neg": -2.0}
    cache = empty_cache()
    cache.models = scope.models

    await _collect_row_predictions(scope, ts, values, cache)
    computed, errors = evaluate_row(scope, ts, values, cache)
    assert computed["p1"] == pytest.approx(15.0)
    assert computed["p2"] == pytest.approx(25.0)
    assert computed["bad"] is None
    assert errors == {"bad": "输入不能为负"}
    assert model.batch_calls >= 2


async def test_answer_async_records_per_row_error_without_dropping() -> None:
    class _PartialFailAsyncModel:
        should_batch = True

        def predict(
            self, args: Sequence[PredictArg], at: datetime | None = None
        ) -> float | None:
            del args, at
            raise AssertionError("sync predict must never run")

        async def predict_async(
            self, args: Sequence[PredictArg], at: datetime | None = None
        ) -> float | None:
            del at
            value = args[0]
            if not isinstance(value, (int, float)) or isinstance(value, bool):
                return None
            if value < 0:
                raise FormulaError("负值无效")
            return float(value) * 3.0

        async def predict_many_async(
            self,
            rows: Sequence[tuple[Sequence[PredictArg], datetime | None]],
        ) -> list[float | None]:
            return [await self.predict_async(args, at) for args, at in rows]

    ts = datetime(2026, 6, 1, tzinfo=UTC)
    k_ok = ("m", (2.0,), ts)
    k_bad = ("m", (-1.0,), ts)
    memo = ModelMemo(requests=[k_ok, k_bad])
    await _answer_async(memo, {"m": _PartialFailAsyncModel()})
    assert memo.values[k_ok] == pytest.approx(6.0)
    assert k_bad not in memo.values
    assert memo.errors[k_bad] == "负值无效"


async def test_inference_pool_ensure_and_predict_in_worker() -> None:
    payload, meta = _tree_payload()
    store = FakeObjectStore()
    await store.put_bytes(
        meta["object_key"], payload, content_type="application/octet-stream"
    )
    identity = ArtifactIdentity(
        key=meta["object_key"],
        digest=meta["digest"],
        version=int(meta["format_version"]),
        runtime=dict(meta["runtime"]),
    )
    pool = InferencePool()
    try:
        await pool.ensure_artifact(identity, store)
        answers = await pool.predict(
            ScoreRows(_tree_serving(), [([1.0], None), ([3.0], None)]),
            identity,
            store,
        )
        assert len(answers) == 2
        assert answers[0] is not None
        assert answers[1] is not None
        assert answers[1] > answers[0]
    finally:
        await pool.close()


def test_verify_artifact_in_process_branches() -> None:
    payload, meta = _tree_payload()
    identity = ArtifactIdentity(
        key=f"inproc/{uuid.uuid4()}",
        digest=meta["digest"],
        version=int(meta["format_version"]),
        runtime=dict(meta["runtime"]),
    )
    assert isinstance(verify_artifact(identity), RequiredArtifact)
    rejected = verify_artifact(identity, b"corrupted-payload")
    assert isinstance(rejected, ArtifactLoadRejected)
    assert verify_artifact(identity, payload) is None
    assert verify_artifact(identity) is None


async def test_inference_pool_ensure_artifact_rejection_paths() -> None:
    payload, meta = _tree_payload()
    store = FakeObjectStore()
    key = f"bad/{uuid.uuid4()}"
    await store.put_bytes(
        key, b"corrupted", content_type="application/octet-stream"
    )
    bad_identity = ArtifactIdentity(
        key=key,
        digest=meta["digest"],
        version=int(meta["format_version"]),
        runtime=dict(meta["runtime"]),
    )
    pool = InferencePool()
    try:
        with pytest.raises(artifact_store.ArtifactRejected):
            await pool.ensure_artifact(bad_identity, store)
    finally:
        await pool.close()
    del payload
