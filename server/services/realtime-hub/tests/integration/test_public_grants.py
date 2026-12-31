"""验证匿名授权内部端点的登记、查询、注销与级联删除契约。"""

from typing import Any

import httpx
import pytest
from realtime_hub.settings import INTERNAL_PREFIX

pytestmark = [
    pytest.mark.requires_postgres,
    pytest.mark.usefixtures("_clean"),
]

TOPICS = f"{INTERNAL_PREFIX}/realtime/topics"  # 主题管理端点路径
GRANTS = f"{INTERNAL_PREFIX}/realtime/public-grants"  # 匿名授权端点路径
TOPIC = "opcua:3fa85f64"  # 测试主题名
TICKET_HASH = "a" * 64  # 测试用 64 位票据指纹
DECLARED: dict[str, Any] = {  # 测试主题登记载荷
    "topic": TOPIC,
    "required_code": "opcua:view",
    "publisher": "opcua-server",
}
GRANT: dict[str, Any] = {  # 测试匿名授权载荷
    "ticket_hash": TICKET_HASH,
    "topic": TOPIC,
    "publisher": "opcua-server",
}


async def test_declaring_a_grant_twice_is_idempotent(
    client: httpx.AsyncClient,
) -> None:
    """验证重复登记同一匿名授权保持幂等。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    first = await client.post(GRANTS, json=GRANT)
    second = await client.post(GRANTS, json=GRANT)
    assert first.status_code == 200
    assert second.status_code == 200


async def test_a_grant_on_an_undeclared_topic_is_refused(
    client: httpx.AsyncClient,
) -> None:
    """验证为未登记主题创建匿名授权会被拒绝。Args: client。"""
    refused = await client.post(GRANTS, json=GRANT)
    assert refused.status_code == 404


async def test_a_ticket_itself_is_refused_as_a_hash(
    client: httpx.AsyncClient,
) -> None:
    """验证传入原始票据而非指纹时会被拒绝。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    refused = await client.post(
        GRANTS, json={**GRANT, "ticket_hash": "a-real-looking-public-token"}
    )
    assert refused.status_code == 400


async def test_the_publisher_can_read_back_its_own_grants(
    client: httpx.AsyncClient,
) -> None:
    """验证按推送方查询匿名授权时仅返回其自身授权。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    await client.post(GRANTS, json=GRANT)

    listed = await client.get(GRANTS, params={"publisher": "opcua-server"})
    assert listed.json()["data"]["ticket_hashes"] == [TICKET_HASH]
    other = await client.get(GRANTS, params={"publisher": "someone-else"})
    assert other.json()["data"]["ticket_hashes"] == []


async def test_revoking_twice_is_not_an_error(
    client: httpx.AsyncClient,
) -> None:
    """验证重复注销匿名授权不报错且准确返回删除状态。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    await client.post(GRANTS, json=GRANT)

    first = await client.delete(f"{GRANTS}/{TICKET_HASH}")
    second = await client.delete(f"{GRANTS}/{TICKET_HASH}")
    assert first.json()["data"]["is_removed"] is True
    assert second.json()["data"]["is_removed"] is False


async def test_revoking_the_topic_takes_its_grants_with_it(
    client: httpx.AsyncClient,
) -> None:
    """验证注销主题会级联移除其下匿名授权。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    await client.post(GRANTS, json=GRANT)

    await client.delete(f"{TOPICS}/{TOPIC}")

    listed = await client.get(GRANTS, params={"publisher": "opcua-server"})
    assert listed.json()["data"]["ticket_hashes"] == []
