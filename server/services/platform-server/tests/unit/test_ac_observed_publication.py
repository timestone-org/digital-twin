"""额外组合发布的实测、降级与正式点位保护。"""

import json
from collections import Counter
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from platform_server.apps.hvac.errors import ModelNotReady
from platform_server.apps.hvac.models import (
    AcModel,
    AcModelPublication,
    AcModelSetBinding,
)
from platform_server.apps.hvac.schemas.ac_data import LiveReadingsOut
from platform_server.apps.hvac.schemas.ac_observed_publication import (
    ObservedNode,
    ObservedRoom,
    load_observed_rooms,
)
from platform_server.apps.hvac.services import (
    ac_observed_publication as observed,
)
from platform_server.apps.hvac.services.ac_publication_service import (
    PublicationView,
)
from platform_server.apps.hvac.services.ac_training_inputs import (
    TrainingRejected,
)
from platform_server.opcua import OpcuaCallFailed
from unit.opcua_fakes import FakeNodeWriter


def spec() -> ObservedRoom:
    """构造额外组合发布测试用的房间映射配置。"""
    return ObservedRoom(
        name="房间",
        model=uuid4(),
        instance=uuid4(),
        room=uuid4(),
        nodes=tuple(
            ObservedNode(id=uuid4(), group=s, identifier=s)
            for s in ["A", "B", "C"]
        ),
    )


def test_mapping_rejects_duplicates_and_ambiguous_groups(
    tmp_path: Path,
) -> None:
    """验证映射加载器拒绝空列表、重复房间及不规范组合名。

    Args: tmp_path。
    """
    s = spec()
    path = tmp_path / "mapping.json"
    path.write_text(json.dumps([s.model_dump(mode="json")]))
    assert load_observed_rooms(path) == (s,)
    for rows in ([], [s.model_dump(mode="json")] * 2):
        path.write_text(json.dumps(rows))
        with pytest.raises(ValueError, match="额外组合映射"):
            load_observed_rooms(path)
    for group in ("", "B+A", "A+A", " A", "A+"):
        with pytest.raises(ValidationError):
            ObservedNode(group=group, id=uuid4(), identifier="p")


def setup_publisher(monkeypatch: pytest.MonkeyPatch, s: ObservedRoom):
    """装配使用测试替身的额外组合发布器及其依赖。

    Args: monkeypatch, s。
    """
    session = AsyncMock()

    @asynccontextmanager
    async def transaction():
        """提供测试事务会话上下文。"""
        yield session

    db = MagicMock()
    db.session = transaction
    session.get.return_value = AcModel(id=s.model)
    publication = AcModelPublication(
        is_enabled=True, opcua_instance_id=s.instance
    )
    view = PublicationView(publication, [], ("A",), s.room)
    monkeypatch.setattr(observed, "get_view", AsyncMock(return_value=view))
    nodes = FakeNodeWriter()
    publisher = observed.ObservedPublisher(
        db, MagicMock(timezone="UTC"), nodes, MagicMock()
    )
    coverage = AsyncMock(return_value=Counter({"A": 60, "B": 30, "C": 29}))
    monkeypatch.setattr(publisher.coverage, "counts", coverage)
    monkeypatch.setattr(
        observed.ac_model_crud,
        "lock",
        AsyncMock(return_value=session.get.return_value),
    )
    monkeypatch.setattr(
        observed.ac_model_set_binding_crud,
        "claim",
        AsyncMock(return_value={n.id: uuid4() for n in s.nodes}),
    )
    return publisher, view, nodes, coverage


def live(temperature: float | None) -> LiveReadingsOut:
    """构造包含指定温度读数的测试实时读数载荷。

    Args: temperature。
    """
    now = datetime.now(UTC)
    return LiveReadingsOut.model_validate(
        {
            "as_of": now,
            "lookback_minutes": 5,
            "units": [
                {
                    "serial": "B",
                    "sampled_at": now,
                    "is_running": False,
                    "readings": {
                        "workshop_temp_avg": temperature,
                        "workshop_humidity_avg": 55,
                        "fresh_air_temp": None,
                        "fresh_air_humidity": None,
                        "chilled_water_supply_temp": None,
                    },
                }
            ],
        }
    )


@pytest.mark.parametrize(
    ("mode", "value"),
    [
        ("predicted", 12.5),
        ("at_target", 0.0),
        ("missing", -1.0),
        ("batch", -1.0),
        ("forecast_error", -1.0),
        ("source_error", -1.0),
    ],
)
async def test_tick_writes_only_extra_points(
    monkeypatch: pytest.MonkeyPatch, mode: str, value: float
) -> None:
    """验证发布周期仅向达标额外组合点位写入预测或降级值。

    Args: monkeypatch, mode, value。
    """
    s = spec()
    pub, _, nodes, coverage = setup_publisher(monkeypatch, s)
    read = AsyncMock(return_value=live(None if mode == "missing" else 28))
    score = AsyncMock(return_value=MagicMock(p50=value, training_coverage=30))
    monkeypatch.setattr(observed, "read_live", read)
    monkeypatch.setattr(observed, "predict_with_workflow", score)
    if mode == "batch":
        coverage.side_effect = TrainingRejected("changed")
    if mode == "forecast_error":
        score.side_effect = ModelNotReady("untrained")
    if mode == "source_error":
        read.side_effect = ModelNotReady("no data")
    receipt = await pub.publish_room(s)
    assert receipt.minutes == {"B": value, "C": -1.0}
    assert receipt.predicted == int(value >= 0)
    assert receipt.written == 2
    assert [(n.id, n.value) for n in nodes.writes[0][1]] == [
        (s.nodes[1].id, value),
        (s.nodes[2].id, -1.0),
    ]
    assert score.await_count == int(
        mode in ("predicted", "at_target", "forecast_error")
    )
    assert (receipt.as_of is not None) == bool(score.await_count)


async def test_disabled_or_reserved_nodes_are_never_written(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证禁用、房间或实例不匹配以及占用正式点位时不会执行写入。

    Args: monkeypatch。
    """
    s = spec()
    pub, view, nodes, _ = setup_publisher(monkeypatch, s)
    view.publication.is_enabled = False
    assert (await pub.publish_room(s)).is_paused
    view.publication.is_enabled = True
    assert (
        await pub.publish_room(s.model_copy(update={"room": uuid4()}))
    ).is_paused
    assert (
        await pub.publish_room(s.model_copy(update={"instance": uuid4()}))
    ).is_paused
    view.publication.recommendation_node_id = s.nodes[1].id
    view.bindings.append(
        AcModelSetBinding(node_id=s.nodes[2].id, set_key="old")
    )
    assert (await pub.publish_room(s)).is_paused
    assert not nodes.writes


async def test_partial_write_is_not_a_successful_heartbeat(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证部分点位写入失败时会抛出异常而不视为成功心跳。

    Args: monkeypatch。
    """
    s = spec()
    pub, _, nodes, _ = setup_publisher(monkeypatch, s)
    monkeypatch.setattr(
        observed, "read_live", AsyncMock(return_value=live(None))
    )
    nodes.write_errors[s.nodes[1].id] = "offline"
    with pytest.raises(OpcuaCallFailed):
        await pub.publish_room(s)
