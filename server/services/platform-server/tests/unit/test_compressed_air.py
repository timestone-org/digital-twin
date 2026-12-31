"""空压站求解、模型作用域、运行时装配与 OPC UA 布尔值约定。"""

from collections.abc import Sequence
from uuid import UUID

import pytest
from pydantic import ValidationError

from platform_server.apps.collect.services.snapshot_source import PointReading
from platform_server.apps.compressed_air.config import (
    CompressedAirConfig,
    MachinePoints,
)
from platform_server.apps.compressed_air.models import Curves, Knot
from platform_server.apps.compressed_air.runtime import build_compressed_air
from platform_server.apps.compressed_air.services.dispatch import recommend
from platform_server.apps.compressed_air.services.publication import (
    CompressedAirPublisher,
    PublicationSources,
    recommended_machines,
)
from platform_server.container import build_container
from platform_server.lease import RedisLease
from platform_server.settings import ROLE_WORKER
from unit.opcua_fakes import FakeNodeWriter
from unit.publish_fakes import FakeLease, FakeSnapshotSource
from unit.wiring_fakes import build_settings

SOURCE = UUID(int=80)  # 测试采集数据源标识
DEMAND = f"{SOURCE}:demand"  # 测试需气量点位身份


def _config() -> CompressedAirConfig:
    """构造单点需气量与点位归档标定的空压站测试配置。"""
    return CompressedAirConfig(
        demand_node_key=DEMAND,
        opcua_instance_id=UUID(int=81),
        recommendation_node_ids=(
            UUID(int=1),
            UUID(int=2),
            UUID(int=3),
            UUID(int=4),
        ),
        machines=(
            _machine(1, is_fixed=True),
            _machine(2),
            _machine(3),
            _machine(4),
        ),
    )


def _machine(index: int, *, is_fixed: bool = False) -> MachinePoints:
    """构造单台空压机的归档标定点位绑定。Args: index, is_fixed。"""
    return MachinePoints(
        volume=f"{SOURCE}:q{index}",
        power=f"{SOURCE}:p{index}",
        pressure=f"{SOURCE}:b{index}",
        speed=None if is_fixed else f"{SOURCE}:n{index}",
    )


def _curves() -> Curves:
    """构造四台空压机的代表工况标定曲线。"""
    return {
        1: (Knot(30, 230),),
        2: (Knot(10, 70), Knot(25, 150)),
        3: (Knot(5, 55), Knot(12, 135)),
        4: (Knot(4, 40), Knot(10, 80)),
    }


def test_dispatch_minimizes_power_at_exact_demand() -> None:
    """验证调度求解在精确目标流量下返回总功率最低组合。"""
    result = recommend(50, (1, 2, 3, 4), _curves())
    assert result is not None
    assert result.machines == (1, 2)
    assert result.power_kw == 230 + 70 + (10 / 15) * 80


def test_dispatch_leaves_unattainable_load_outside_the_model() -> None:
    """验证超出已标定产气能力范围的目标流量返回无解。"""
    assert recommend(2, (1, 2, 3, 4), _curves()) is None
    assert recommend(70, (2, 3, 4), _curves()) is None


def test_recommendation_requires_a_current_input_and_all_available_curves() -> (
    None
):
    """验证推荐计算要求输入点位为当前良好读数且全部可用机组曲线齐全。"""
    configuration = _config()
    good = {DEMAND: PointReading(50, 1, "good")}
    assert recommended_machines(configuration, good, _curves()) == (1, 2)
    assert recommended_machines(configuration, good, {1: _curves()[1]}) == ()
    stale = {DEMAND: PointReading(50, 1, "good", is_current=False)}
    assert recommended_machines(configuration, stale, _curves()) == ()


class _Online:
    """返回全部输入数据源均在线的测试替身。"""

    async def online_ids(self, source_ids: Sequence[UUID]) -> frozenset[UUID]:
        """直接将传入数据源集合视为全部在线。Args: source_ids。"""
        return frozenset(source_ids)


async def _calibration() -> Curves:
    """返回预置的四台空压机代表工况曲线。"""
    return _curves()


async def test_publication_writes_four_booleans_in_order() -> None:
    """验证发布循环按机号顺序写入四个布尔值并在输入失效时清零。"""
    config = _config()
    nodes = FakeNodeWriter()
    for node_id in config.recommendation_node_ids:
        nodes.add(config.opcua_instance_id, node_id, data_type="boolean")
    readings = FakeSnapshotSource(
        readings={DEMAND: PointReading(50, 1, "good")}
    )
    publisher = CompressedAirPublisher(
        config,
        PublicationSources(readings, _Online(), _calibration),
        nodes,
        FakeLease(),
    )
    await publisher.tick()
    readings.readings.clear()
    await publisher.tick()
    assert [[item.value for item in items] for _, items in nodes.writes] == [
        [True, True, False, False],
        [False, False, False, False],
    ]
    assert all(nodes.keys)


def _estimated_config() -> CompressedAirConfig:
    """构造四台机组估算产气量与台账标定模式的空压站配置。"""
    return CompressedAirConfig.model_validate(
        _config().model_dump()
        | {
            "demand_node_key": None,
            "estimated_flow_points": [
                {"power": f"{SOURCE}:p{i}", "site_qdb": f"{SOURCE}:eta{i}"}
                for i in range(1, 5)
            ],
            "calibration_table_id": UUID(int=82),
            "machines": (None, None, None, None),
            "recommendation_status_node_id": UUID(int=5),
        }
    )


def _estimated_readings() -> dict[str, PointReading]:
    """构造四台机组估算产气所需的完整良好实时快照读数。"""
    values = {
        "p1": 120,
        "eta1": 10,
        "p2": 90,
        "eta2": 10,
        "p3": 120,
        "eta3": 7.5,
        "p4": 0,
        "eta4": 4,
    }
    return {
        f"{SOURCE}:{key}": PointReading(value, 1, "good")
        for key, value in values.items()
    }


def test_recommendation_uses_total_estimated_flow_of_all_four_machines() -> (
    None
):
    """验证四台机组估算产气总量模式能正确汇总并计算最优推荐组合。"""
    config = _estimated_config()
    readings = _estimated_readings()
    assert set(config.input_keys) == set(readings)
    assert recommended_machines(config, readings, _curves()) == (1, 2)
    assert recommended_machines(config, readings, {1: _curves()[1]}) == ()


@pytest.mark.parametrize(
    "reading",
    [
        None,
        PointReading(4, 1, "bad"),
        PointReading(4, 1, "uncertain"),
        PointReading(4, 1, "good", is_current=False),
        PointReading(float("nan"), 1, "good"),
        PointReading(float("inf"), 1, "good"),
        PointReading(True, 1, "good"),
        PointReading("4", 1, "good"),
        PointReading(-1, 1, "good"),
    ],
)
def test_bad_input_of_off_machine_prevents_partial_total(
    reading: PointReading | None,
) -> None:
    """验证任一停机或运行机组输入异常时拒绝使用残缺总量推荐。

    Args: reading。
    """
    config = _estimated_config()
    readings = _estimated_readings()
    if reading is None:
        readings.pop(f"{SOURCE}:eta4")
    else:
        readings[f"{SOURCE}:eta4"] = reading
    assert recommended_machines(config, readings, _curves()) == ()


@pytest.mark.parametrize(
    ("replacement", "message"),
    [
        ({"demand_node_key": DEMAND}, "需气量输入"),
        ({"estimated_flow_points": None}, "需气量输入"),
        ({"available_node_keys": (f"{SOURCE}:p1", None, None, None)}, "重复"),
        ({"recommendation_status_node_id": UUID(int=2)}, "输出节点"),
        (
            {"machines": (_machine(1, is_fixed=True), None, None, None)},
            "标定来源",
        ),
    ],
)
def test_estimated_configuration_rejects_ambiguous_bindings(
    replacement: dict[str, object],
    message: str,
) -> None:
    """验证冲突或重复的需气量、输出节点与标定来源配置被启动校验拒绝。

    Args: replacement, message。
    """
    with pytest.raises(ValidationError, match=message):
        CompressedAirConfig.model_validate(
            _estimated_config().model_dump() | replacement
        )


async def test_publication_writes_total_flow_and_clears_invalid_outputs() -> (
    None
):
    """验证估算产气模式下同时写入布尔推荐与状态文案并在失效时复位。"""
    config = _estimated_config()
    nodes = FakeNodeWriter()
    for node_id in config.recommendation_node_ids:
        nodes.add(config.opcua_instance_id, node_id, data_type="boolean")
    status_id = config.recommendation_status_node_id
    assert status_id is not None
    nodes.add(config.opcua_instance_id, status_id, data_type="string")
    readings = FakeSnapshotSource(readings=_estimated_readings())
    publisher = CompressedAirPublisher(
        config,
        PublicationSources(readings, _Online(), _calibration),
        nodes,
        FakeLease(),
    )
    await publisher.tick()
    for i in range(1, 5):
        readings.readings[f"{SOURCE}:p{i}"] = PointReading(0, 1, "good")
    await publisher.tick()
    readings.readings.pop(f"{SOURCE}:p4")
    await publisher.tick()
    values = [[item.value for item in batch] for _, batch in nodes.writes]
    assert values == [
        [True, True, False, False, "50.0 m³/min"],
        [False, False, False, False, "0.0 m³/min · 当前无产气"],
        [False, False, False, False, "等待四台机组有效采集"],
    ]
    assert all(nodes.keys)


async def test_build_compressed_air_wires_container_and_unique_lease() -> None:
    """验证未配置时停用循环，配置后按容器依赖装配独立令牌租约。"""
    base = build_settings(role=ROLE_WORKER, instance="worker-air")
    empty_container = build_container(base)
    try:
        assert build_compressed_air(empty_container) == ()
    finally:
        await empty_container.close()

    configured = base.model_copy(update={"compressed_air": _estimated_config()})
    container = build_container(configured)
    try:
        built = build_compressed_air(container)
        assert len(built) == 1
        publisher = built[0]
        assert isinstance(publisher._lease, RedisLease)
        assert publisher._lease._token.startswith("worker-air:")
        await publisher.release()
    finally:
        await container.close()
