"""验证只读 Modbus 点位在创建、更新与导入入口上的地址及数据类型一致性契约。"""

import httpx
import pytest
from conftest import CollectFakes

from integration.collect_helpers import POINTS, create_source, envelope, payload

pytestmark = pytest.mark.requires_postgres


@pytest.fixture
async def modbus_id(app_client: httpx.AsyncClient) -> str:
    """创建测试用 Modbus TCP 数据源并返回其 ID。

    Args: app_client。
    """
    source = await create_source(
        app_client,
        protocol="modbus_tcp",
        endpoint="modbus.tcp://127.0.0.1:1502",
        read_mode="poll",
        is_enabled=False,
    )
    return str(source["id"])


@pytest.mark.parametrize(
    ("endpoint", "code"), [(POINTS, 201), (f"{POINTS}:import", 200)]
)
async def test_integer_address_derives_type_and_rejects_conflict(
    app_client: httpx.AsyncClient,
    modbus_id: str,
    endpoint: str,
    code: int,
) -> None:
    """验证整数地址自动推导数据类型并拒绝冲突的数据类型修改。

    Args: app_client, modbus_id, endpoint, code。
    """
    item = {"code": "speed", "name": "转速", "address": "holding:0:uint16"}
    rejected = await app_client.post(
        endpoint,
        json={
            "source_id": modbus_id,
            "items": [{**item, "data_type": "float"}],
        },
    )
    assert rejected.status_code == 400, rejected.text
    assert envelope(rejected)["details"][0]["field"] == "items[0].data_type"
    created = await app_client.post(
        endpoint, json={"source_id": modbus_id, "items": [item]}
    )
    assert created.status_code == code, created.text
    point = payload(created)["items"][0]
    assert point["data_type"] == "int"
    bad_patch = await app_client.patch(
        f"{POINTS}/{point['id']}", json={"data_type": "float"}
    )
    assert bad_patch.status_code == 400
    assert envelope(bad_patch)["details"][0]["field"] == "data_type"
    changed = await app_client.patch(
        f"{POINTS}/{point['id']}",
        json={"address": "coil:0:bool", "data_type": "bool"},
    )
    assert payload(changed)["point"]["data_type"] == "bool"


async def test_partial_import_keeps_stored_type_and_rolls_back_on_conflict(
    app_client: httpx.AsyncClient,
    modbus_id: str,
    collect_fakes: CollectFakes,
) -> None:
    """验证批量导入遇到类型冲突时整批回滚且支持跳过已有项。

    Args: app_client, modbus_id, collect_fakes。
    """
    item = {
        "code": "temp",
        "name": "原温度",
        "address": "holding:0:float32",
        "data_type": "float",
    }
    await app_client.post(
        POINTS, json={"source_id": modbus_id, "items": [item]}
    )
    new = {"code": "run", "name": "运行", "address": "coil:0:bool"}
    clash = {
        "code": "temp",
        "name": "新温度",
        "address": "holding:0:int16",
        "data_type": "",
    }
    body = {"source_id": modbus_id, "items": [new, clash]}
    collect_fakes.bus.sent.clear()
    rejected = await app_client.post(f"{POINTS}:import", json=body)
    assert collect_fakes.bus.sent == []
    assert rejected.status_code == 400
    assert envelope(rejected)["details"][0]["field"] == "items[1].data_type"
    points = payload(
        await app_client.get(POINTS, params={"source_id": modbus_id})
    )["items"]
    assert [(row["name"], row["data_type"]) for row in points] == [
        ("原温度", "float")
    ]
    skipped = await app_client.post(
        f"{POINTS}:import", json={**body, "is_skipping_existing": True}
    )
    assert skipped.status_code == 200
    assert (
        payload(skipped)["created_count"]
        == payload(skipped)["unchanged_count"]
        == 1
    )
    invalid = await app_client.patch(
        f"{POINTS}/{points[0]['id']}", json={"address": "holding:65535:float32"}
    )
    assert invalid.status_code == 400
    assert envelope(invalid)["details"][0]["field"] == "address"
