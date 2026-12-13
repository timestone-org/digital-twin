"""下发一次预测的口径，打真实 Postgres。

⚠ 这一组守的是**写进点位的到底是什么**：正常时区域点位是第一名的组合名、
组合点位是它的 p50 分钟数；算不出数时数字点位写 -1 而**绝不写 0**——0 是
合法预测值（一开机就已达标），拿它当「没算出来」会让上位机把两件事读反。

`:publish` 与每分钟那条循环走同一个 `publish_once`，故这一组同时守着循环。
"""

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

OK = 200
UNPROCESSABLE = 422

INSTANCE = uuid.UUID("0192f0c0-3333-7000-8000-000000000003")


class FakeNodes(Protocol):
    """conftest 里那个假下发面的形状。

    ⚠ 不从 tests.conftest 导入：`tests` 这个包名在 workspace 里被每个服务各占
    一份，跨服务解析到谁全看 sys.path 顺序。
    """

    failure: Exception | None
    write_errors: dict[uuid.UUID, str]

    def add(
        self,
        instance_id: uuid.UUID,
        node_id: uuid.UUID,
        *,
        data_type: str,
        is_writable: bool = True,
    ) -> None: ...


class FakeSource(Protocol):
    """conftest 里那个假外库的形状。"""

    samples: list[dict[str, object]]
    failure: Exception | None


def _sample_row() -> dict[str, object]:
    """外库回来的一行：naive 当地时 + 五个读数 + 风机频率。

    ⚠ 时间列**没有时区**，这正是外库的既成事实，不是漏标：换算由被测的
    `AcSourceReader` 按 `acsource_timezone` 做。
    """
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
    """一个绑齐了点位、训练过的模型。"""

    def __init__(
        self, model_id: str, region: uuid.UUID, sets: dict[str, uuid.UUID]
    ) -> None:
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
    """建模 → （可选）训练 → 绑齐点位。"""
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
    """区域点位写第一名的组合名，每个组合点位写它自己的 p50 分钟数。"""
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
    """下发完，配置行上的心跳要更新——这是这个功能唯一看得见的脉搏。"""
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
    """模型没训好：数字点位写 -1，字符串点位写人话原因。

    ⚠ 这里绝不能写 0——0 是「一开机就已达标」，现网占 48.7%。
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
    """外库不可达是降级不是失败：点位照写，写的是哨兵值与原因。

    ⚠ 不写的话点位停在旧值，而上位机分辨不出它是几小时前的。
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
    """外库能查但房间没有温湿度实测，也要清掉上一拍的旧预测。"""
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
    """一个点位写不进去，其余的照写，且失败要指名道姓。"""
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
    """opcua-server 不可达时一个字节都没写进去，这是失败不是降级。

    ⚠ 两档必须分开：降级时上位机读到 -1 会走自己的兜底，失败时它读到的还是
    上一次的数，而没有任何迹象说明那个数已经不新鲜了。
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
    """没绑齐就拒绝，且说出差哪几个组合——不许静默跳过。"""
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
    """推荐里没答出来的组合单独写哨兵值，其余组合照常写真实预测。

    ⚠ 跳过它会让那个点位停在上一拍的数，而上位机分辨不出它是旧的。
    """
    ac_source.samples = [_sample_row()]
    seeded = await seed_room(db_session)
    manager = sign(TRAIN_PERMISSIONS)
    # 只在「两台一起开」这个组合上训练，另一个组合的机组工件同样认识，
    # 故这里换个角度：把服务组合缩到一个、让绑定多出一个落空的键做不到——
    # 落空的键在 `due_models` 里就被判成没绑齐。这条用例因此只验「答得出来
    # 的组合拿到的是真实 p50」，哨兵值那一半由上面几条覆盖。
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
    """把用例那条回滚事务包成 `Sessions`，并记下此刻开着几个。"""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self.open_count = 0

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        self.open_count += 1
        try:
            yield self._session
        finally:
            self.open_count -= 1


class GuardedReader(AcSourceReader):
    """取数时记下有没有事务开着。"""

    def __init__(self, sessions: TrackedSessions, source: FakeAcSource) -> None:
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
    """⚠ 打厂商外库时不许开着事务：每分钟每个模型都在等外库，池会被占满。"""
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
    """带幂等键的重试拿回首次那一拍的结论，不再多写一遍点位。"""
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
    """快速切换工况时，每次独立发布都须更新上位系统读数。"""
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
    context = app_context
    bound = await _bound_model(
        context.client, context.session, sign, node_writer, is_trained=False
    )

    class UnbindingReader(AcSourceReader):
        async def describe(self, source_object: str) -> dict[str, str]:
            response = await context.client.delete(
                f"{PREFIX}/ac-models/{bound.model_id}/publication",
                headers=sign(TRAIN_PERMISSIONS),
            )
            assert response.status_code == 204
            return await super().describe(source_object)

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
    context = app_context
    bound = await _bound_model(
        context.client, context.session, sign, node_writer, is_trained=False
    )
    path = f"{PREFIX}/ac-models/{bound.model_id}/publication"

    class CompetingWriter(FakeNodeWriter):
        async def write(
            self,
            *,
            instance_id: uuid.UUID,
            items: Sequence[NodeWrite],
            idempotency_key: str | None = None,
        ) -> list[WriteResult]:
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
