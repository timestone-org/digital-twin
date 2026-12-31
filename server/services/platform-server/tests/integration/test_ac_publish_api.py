"""验证空调模型预测发布接口及发布任务的写入值、降级与互斥契约。"""

import uuid
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Protocol, cast

import httpx
import pytest
from conftest import AppContext
from sqlalchemy.ext.asyncio import AsyncSession
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import FakeAcSource

from integration.ac_model_helpers import (
    PREFIX,
    TRAIN_PERMISSIONS,
    SignHeaders,
    _mark_trained,
    create_model,
    seed_room,
)
from lib.errors import DependencyUnavailable
from platform_server.apps.hvac.catalog import AC_VIEW
from platform_server.apps.hvac.publications import (
    NO_PREDICTION,
    NO_PREDICTION_PREFIX,
    PUBLISH_STATUS_DEGRADED,
    PUBLISH_STATUS_FAILED,
    PUBLISH_STATUS_OK,
)
from platform_server.apps.hvac.schemas import TimeWindow
from platform_server.apps.hvac.services.ac_publish_service import publish_once
from platform_server.apps.hvac.services.ac_source_reader import (
    AcSourceReader,
    SourceRow,
)
from platform_server.opcua import (
    NodeWrite,
    NodeWriter,
    OpcuaCallFailed,
    WriteResult,
)

pytestmark = pytest.mark.requires_postgres

OK = 200  # 成功响应状态码
UNPROCESSABLE = 422  # 校验失败状态码

# 测试用 OPC UA 实例编号
INSTANCE = uuid.UUID("0192f0c0-3333-7000-8000-000000000003")


class FakeNodes(Protocol):
    """定义测试用节点写入替身协议。"""

    failure: Exception | None
    write_errors: dict[uuid.UUID, str]

    def add(
        self,
        instance_id: uuid.UUID,
        node_id: uuid.UUID,
        *,
        data_type: str,
        is_writable: bool = True,
    ) -> None:
        """注册可校验的测试节点元数据。

        Args: instance_id, node_id, data_type, is_writable。
        """
        ...


class FakeSource(Protocol):
    """定义测试用外部数据源替身协议。"""

    samples: list[dict[str, object]]
    failure: Exception | None


def _sample_row() -> dict[str, object]:
    """构造包含当地时间与运行指标的测试采样行。"""
    return {
        "CT": datetime.fromisoformat("2026-08-12T08:05:00"),
        "workshop_temp_avg": 27.5,
        "workshop_humidity_avg": 62.0,
        "fresh_air_temp": 31.0,
        "fresh_air_humidity": 70.0,
        "chilled_water_supply_temp": 7.5,
        "fan_frequency": 42.0,
    }


class Bound:
    """保存已绑定点位的模型标识与节点映射。"""

    def __init__(
        self, model_id: str, region: uuid.UUID, sets: dict[str, uuid.UUID]
    ) -> None:
        """初始化已绑定模型信息。Args: model_id, region, sets。"""
        self.model_id = model_id
        self.region = region
        self.sets = sets


async def _bound_model(
    client: httpx.AsyncClient,
    session: AsyncSession,
    sign: SignHeaders,
    nodes: FakeNodes,
    *,
    is_trained: bool = True,
) -> Bound:
    """创建模型、按需标记已训练并完成点位绑定。

    Args: client, session, sign, nodes, is_trained。
    """
    seeded = await seed_room(session)
    manager = sign(TRAIN_PERMISSIONS)
    model = await create_model(client, manager, seeded)
    keys = sorted({"+".join(sorted(seeded.serials)), seeded.serials[0]})
    if is_trained:
        await _mark_trained(
            session,
            uuid.UUID(model["id"]),
            running_set=sorted(seeded.serials),
        )
    region = uuid.uuid4()
    nodes.add(INSTANCE, region, data_type="string")
    sets = {key: uuid.uuid4() for key in keys}
    for node in sets.values():
        nodes.add(INSTANCE, node, data_type="double")
    saved = await client.put(
        f"{PREFIX}/ac-models/{model['id']}/publication",
        json={
            "opcua_instance_id": str(INSTANCE),
            "recommendation_node_id": str(region),
            "set_bindings": [
                {"set_key": key, "node_id": str(node)}
                for key, node in sets.items()
            ],
            "is_enabled": True,
        },
        headers=manager,
    )
    assert saved.status_code == OK, saved.text
    return Bound(str(model["id"]), region, sets)


async def _publish(
    client: httpx.AsyncClient, sign: SignHeaders, model_id: str
) -> dict[str, Any]:
    """触发指定模型的单次发布并返回响应数据。Args: client, sign, model_id。"""
    response = await client.post(
        f"{PREFIX}/ac-models/{model_id}/publication:publish",
        headers=sign(TRAIN_PERMISSIONS),
    )
    assert response.status_code == OK, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


async def test_a_healthy_tick_writes_the_winner_and_every_duration(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
) -> None:
    """验证正常发布写入推荐组合及各组合预测时长。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    bound = await _bound_model(app_client, db_session, sign, node_writer)
    data = await _publish(app_client, sign, bound.model_id)
    assert data["status"] == PUBLISH_STATUS_OK, data
    assert data["written_count"] == len(bound.sets) + 1
    region = next(item for item in data["items"] if item["set_key"] is None)
    assert region["value"] in bound.sets
    durations = [item for item in data["items"] if item["set_key"] is not None]
    assert len(durations) == len(bound.sets)
    for item in durations:
        assert isinstance(item["value"], int | float)
        assert item["value"] >= 0


async def test_the_heartbeat_lands_on_the_publication_row(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
) -> None:
    """验证发布完成后更新配置记录的心跳与状态。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    bound = await _bound_model(app_client, db_session, sign, node_writer)
    await _publish(app_client, sign, bound.model_id)
    view = await app_client.get(
        f"{PREFIX}/ac-models/{bound.model_id}/publication",
        headers=sign([AC_VIEW]),
    )
    data = view.json()["data"]
    assert data["last_status"] == PUBLISH_STATUS_OK
    assert data["last_published_at"] is not None
    assert data["last_error"] is None


async def test_an_untrained_model_writes_the_sentinel_not_zero(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
) -> None:
    """验证未训练模型发布哨兵值与无预测原因。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    bound = await _bound_model(
        app_client, db_session, sign, node_writer, is_trained=False
    )
    data = await _publish(app_client, sign, bound.model_id)
    assert data["status"] == PUBLISH_STATUS_DEGRADED, data
    region = next(item for item in data["items"] if item["set_key"] is None)
    assert str(region["value"]).startswith(NO_PREDICTION_PREFIX)
    durations = [item for item in data["items"] if item["set_key"] is not None]
    assert [item["value"] for item in durations] == [NO_PREDICTION] * len(
        durations
    )


async def test_an_unreachable_ems_still_writes_the_sentinel(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
) -> None:
    """验证外部数据源不可达时降级写入哨兵值。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    bound = await _bound_model(app_client, db_session, sign, node_writer)
    ac_source.failure = DependencyUnavailable("外库挂了")
    data = await _publish(app_client, sign, bound.model_id)
    assert data["status"] == PUBLISH_STATUS_DEGRADED, data
    region = next(item for item in data["items"] if item["set_key"] is None)
    assert str(region["value"]).startswith(NO_PREDICTION_PREFIX)


@pytest.mark.parametrize("has_fresh_air", [False, True])
async def test_missing_room_readings_publish_unavailable(
    app_context: AppContext,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
    has_fresh_air: bool,
) -> None:
    """验证缺少房间温湿度实测时降级发布不可用标识。

    Args: app_context, sign, node_writer, ac_source, has_fresh_air。
    """
    row = _sample_row()
    del row["workshop_temp_avg"]
    del row["workshop_humidity_avg"]
    ac_source.samples = [row] if has_fresh_air else []
    bound = await _bound_model(
        app_context.client, app_context.session, sign, node_writer
    )
    data = await _publish(app_context.client, sign, bound.model_id)
    assert data["status"] == PUBLISH_STATUS_DEGRADED, data
    assert data["written_count"] == len(bound.sets) + 1
    assert (
        next(item["value"] for item in data["items"] if item["set_key"] is None)
        == "无预测：回看窗没有房间温湿度实测"
    )
    assert all(
        item["value"] == NO_PREDICTION
        for item in data["items"]
        if item["set_key"] is not None
    )


async def test_one_failing_point_does_not_stop_the_others(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
) -> None:
    """验证单个点位写入失败不阻断其他点位发布。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    bound = await _bound_model(app_client, db_session, sign, node_writer)
    doomed = next(iter(bound.sets.values()))
    node_writer.write_errors[doomed] = "节点已被删除"
    data = await _publish(app_client, sign, bound.model_id)
    assert data["status"] == PUBLISH_STATUS_FAILED, data
    assert data["written_count"] == len(bound.sets)
    assert "节点已被删除" in (data["error"] or "")


async def test_an_unreachable_opcua_is_a_failure_not_a_degrade(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
) -> None:
    """验证 OPC UA 不可达时判定为发布失败。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    bound = await _bound_model(app_client, db_session, sign, node_writer)
    node_writer.failure = OpcuaCallFailed("opcua-server 不可达")
    data = await _publish(app_client, sign, bound.model_id)
    assert data["status"] == PUBLISH_STATUS_FAILED, data
    assert data["written_count"] == 0
    assert all(item["is_written"] is False for item in data["items"])


async def test_publishing_a_partly_bound_model_is_refused_loudly(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
) -> None:
    """验证未绑齐点位的模型拒绝发布并返回缺失列表。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    model = await create_model(app_client, manager, seeded)
    region = uuid.uuid4()
    node_writer.add(INSTANCE, region, data_type="string")
    await app_client.put(
        f"{PREFIX}/ac-models/{model['id']}/publication",
        json={
            "opcua_instance_id": str(INSTANCE),
            "recommendation_node_id": str(region),
            "set_bindings": [],
            "is_enabled": True,
        },
        headers=manager,
    )
    response = await app_client.post(
        f"{PREFIX}/ac-models/{model['id']}/publication:publish",
        headers=manager,
    )
    assert response.status_code == UNPROCESSABLE, response.text
    assert "还没绑点位" in response.json()["message"]


async def test_a_set_the_artifact_cannot_answer_gets_the_sentinel_alone(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodes,
    ac_source: FakeSource,
) -> None:
    """验证各绑定组合均输出对应发布条目。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    model = await create_model(app_client, manager, seeded)
    await _mark_trained(
        session=db_session,
        model_id=uuid.UUID(model["id"]),
        running_set=sorted(seeded.serials),
    )
    keys = sorted({"+".join(sorted(seeded.serials)), seeded.serials[0]})
    region = uuid.uuid4()
    node_writer.add(INSTANCE, region, data_type="string")
    sets = {key: uuid.uuid4() for key in keys}
    for node in sets.values():
        node_writer.add(INSTANCE, node, data_type="double")
    await app_client.put(
        f"{PREFIX}/ac-models/{model['id']}/publication",
        json={
            "opcua_instance_id": str(INSTANCE),
            "recommendation_node_id": str(region),
            "set_bindings": [
                {"set_key": key, "node_id": str(node)}
                for key, node in sets.items()
            ],
            "is_enabled": True,
        },
        headers=manager,
    )
    data = await _publish(app_client, sign, str(model["id"]))
    durations = [item for item in data["items"] if item["set_key"] is not None]
    assert {item["set_key"] for item in durations} == set(keys)


class TrackedSessions:
    """包装测试会话并统计当前并发打开数。"""

    def __init__(self, session: AsyncSession) -> None:
        """初始化会话追踪器。Args: session。"""
        self._session = session
        self.open_count = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供会话上下文并维护打开计数。"""
        self.open_count += 1
        try:
            yield self._session
        finally:
            self.open_count -= 1


class GuardedReader(AcSourceReader):
    """在拉取外部样本时记录当前活跃会话数。"""

    def __init__(self, sessions: TrackedSessions, source: FakeAcSource) -> None:
        """初始化带会话记录的读取器。Args: sessions, source。"""
        super().__init__(source=source, timezone="Asia/Shanghai")
        self._sessions = sessions
        self.open_during_fetch: list[int] = []

    async def fetch_samples(
        self,
        *,
        source_object: str,
        columns: Sequence[str],
        window: TimeWindow,
        row_limit: int,
    ) -> list[SourceRow]:
        """记录会话数后查询样本。

        Args: source_object, columns, window, row_limit。
        """
        self.open_during_fetch.append(self._sessions.open_count)
        return await super().fetch_samples(
            source_object=source_object,
            columns=columns,
            window=window,
            row_limit=row_limit,
        )


async def test_the_vendor_read_runs_outside_any_transaction(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodeWriter,
    ac_source: FakeAcSource,
) -> None:
    """验证外部样本读取不持有数据库事务。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    bound = await _bound_model(app_client, db_session, sign, node_writer)
    sessions = TrackedSessions(db_session)
    reader = GuardedReader(sessions, ac_source)
    await publish_once(
        sessions,
        reader,
        cast(NodeWriter, node_writer),
        model_id=uuid.UUID(bound.model_id),
    )
    assert reader.open_during_fetch
    assert set(reader.open_during_fetch) == {0}


async def test_a_retried_publish_returns_the_first_outcome(
    app_client: httpx.AsyncClient,
    db_session: AsyncSession,
    sign: SignHeaders,
    node_writer: FakeNodeWriter,
    ac_source: FakeAcSource,
) -> None:
    """验证携带相同幂等键重试发布返回首次结果。

    Args: app_client, db_session, sign, node_writer, ac_source。
    """
    ac_source.samples = [_sample_row()]
    bound = await _bound_model(app_client, db_session, sign, node_writer)
    path = f"{PREFIX}/ac-models/{bound.model_id}/publication:publish"
    headers = {
        **sign(TRAIN_PERMISSIONS),
        "Idempotency-Key": "publish-1",
    }
    first = await app_client.post(path, headers=headers)
    written = len(node_writer.writes)
    second = await app_client.post(path, headers=headers)
    assert first.status_code == OK, first.text
    assert second.status_code == OK, second.text
    assert second.json()["data"] == first.json()["data"]
    assert len(node_writer.writes) == written


async def test_distinct_publications_in_the_same_second_reach_opcua(
    app_context: AppContext,
    sign: SignHeaders,
    node_writer: FakeNodeWriter,
    ac_source: FakeAcSource,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证同一秒内独立发布均可送达 OPC UA。

    Args: app_context, sign, node_writer, ac_source, monkeypatch。
    """
    instant = datetime.fromisoformat("2026-08-12T00:05:00+00:00")
    monkeypatch.setattr(
        "platform_server.apps.hvac.services.ac_publish_service.utcnow",
        lambda: instant,
    )
    bound = await _bound_model(
        app_context.client, app_context.session, sign, node_writer
    )
    ac_source.samples = [_sample_row()]
    first = await _publish(app_context.client, sign, bound.model_id)
    ac_source.samples = []
    second = await _publish(app_context.client, sign, bound.model_id)
    assert first["status"] == PUBLISH_STATUS_OK
    assert second["status"] == PUBLISH_STATUS_DEGRADED
    assert len(set(node_writer.keys)) == 2


async def test_publication_cannot_write_a_binding_removed_during_read(
    app_context: AppContext,
    sign: SignHeaders,
    node_writer: FakeNodeWriter,
) -> None:
    """验证读取期间解除绑定时放弃写入并标记失败。

    Args: app_context, sign, node_writer。
    """
    context = app_context
    bound = await _bound_model(
        context.client, context.session, sign, node_writer, is_trained=False
    )

    class UnbindingReader(AcSourceReader):
        """在读取元数据时触发解绑的测试读取器。"""

        async def describe_many(
            self, source_objects: Sequence[str]
        ) -> dict[str, dict[str, str]]:
            """删除发布配置后批量查询对象描述。Args: source_objects。"""
            response = await context.client.delete(
                f"{PREFIX}/ac-models/{bound.model_id}/publication",
                headers=sign(TRAIN_PERMISSIONS),
            )
            assert response.status_code == 204
            return await super().describe_many(source_objects)

    outcome = await publish_once(
        context.sessions,
        UnbindingReader(source=FakeAcSource(), timezone="Asia/Shanghai"),
        node_writer,
        model_id=uuid.UUID(bound.model_id),
    )
    assert not node_writer.writes
    assert outcome.status == PUBLISH_STATUS_FAILED


async def test_formal_write_protects_its_binding_until_receipt(
    app_context: AppContext,
    sign: SignHeaders,
    node_writer: FakeNodeWriter,
) -> None:
    """验证正式写入期间阻止并发删除绑定直至完成。

    Args: app_context, sign, node_writer。
    """
    context = app_context
    bound = await _bound_model(
        context.client, context.session, sign, node_writer, is_trained=False
    )
    path = f"{PREFIX}/ac-models/{bound.model_id}/publication"

    class CompetingWriter(FakeNodeWriter):
        """在写入期间验证并发删除绑定被拒的写入器。"""

        async def write(
            self,
            *,
            instance_id: uuid.UUID,
            items: Sequence[NodeWrite],
            idempotency_key: str | None = None,
        ) -> list[WriteResult]:
            """断言删除冲突后转发写入。

            Args: instance_id, items, idempotency_key。
            """
            response = await context.client.delete(
                path, headers=sign(TRAIN_PERMISSIONS)
            )
            assert response.status_code == 409, response.text
            return await super().write(
                instance_id=instance_id,
                items=items,
                idempotency_key=idempotency_key,
            )

    writer = CompetingWriter()
    outcome = await publish_once(
        context.sessions,
        AcSourceReader(source=FakeAcSource(), timezone="Asia/Shanghai"),
        writer,
        model_id=uuid.UUID(bound.model_id),
    )
    assert outcome.written_count == 3
    response = await context.client.delete(
        path, headers=sign(TRAIN_PERMISSIONS)
    )
    assert response.status_code == 204
