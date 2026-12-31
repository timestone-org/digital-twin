"""验证主题登记、注销、查询与推送内部端点的集成契约。"""

import asyncio
from typing import Any

import httpx
import pytest
from realtime_hub.settings import INTERNAL_PREFIX

pytestmark = [
    pytest.mark.requires_postgres,
    pytest.mark.usefixtures("_clean"),
]

TOPICS = f"{INTERNAL_PREFIX}/realtime/topics"  # 主题管理端点路径
PUBLISH = f"{INTERNAL_PREFIX}/realtime/publish"  # 消息推送端点路径
CONCURRENT_DECLARES = 8  # 并发登记请求数
DECLARED: dict[str, Any] = {  # 测试主题登记载荷
    "topic": "opcua:3fa85f64",
    "required_code": "opcua:view",
    "publisher": "opcua-server",
}


async def test_declaring_a_topic_twice_with_the_same_code_is_idempotent(
    client: httpx.AsyncClient,
) -> None:
    """验证以相同权限码重复登记主题保持幂等。Args: client。"""
    first = await client.post(TOPICS, json=DECLARED)
    second = await client.post(TOPICS, json=DECLARED)
    assert first.status_code == 200
    assert second.status_code == 200


async def test_concurrent_declares_of_one_topic_all_succeed(
    client: httpx.AsyncClient,
) -> None:
    """验证同一主题的并发登记请求全部成功。Args: client。"""
    responses = await asyncio.gather(
        *(
            client.post(TOPICS, json=DECLARED)
            for _ in range(CONCURRENT_DECLARES)
        )
    )
    assert {response.status_code for response in responses} == {200}


async def test_declaring_the_same_topic_with_another_code_conflicts(
    client: httpx.AsyncClient,
) -> None:
    """验证以不同权限码重复登记同一主题返回冲突。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    clash = await client.post(
        TOPICS, json={**DECLARED, "required_code": "opcua:manage"}
    )
    assert clash.status_code == 409


async def test_an_unknown_permission_code_is_refused(
    client: httpx.AsyncClient,
) -> None:
    """验证使用未知权限码登记主题会被拒绝。Args: client。"""
    refused = await client.post(
        TOPICS, json={**DECLARED, "required_code": "nope:nope"}
    )
    assert refused.status_code == 400


async def test_revoking_reports_whether_a_row_was_removed(
    client: httpx.AsyncClient,
) -> None:
    """验证重复注销主题不报错且准确返回删除状态。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    first = await client.delete(f"{TOPICS}/{DECLARED['topic']}")
    second = await client.delete(f"{TOPICS}/{DECLARED['topic']}")
    assert first.json()["data"]["is_removed"] is True
    assert second.status_code == 200
    assert second.json()["data"]["is_removed"] is False


async def test_publishing_allocates_a_monotonic_seq(
    client: httpx.AsyncClient,
) -> None:
    """验证连续推送同一主题会分配严格递增序号。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    seqs = []
    for _round in range(3):
        response = await client.post(
            PUBLISH, json={"topic": DECLARED["topic"], "items": [{"v": 1}]}
        )
        seqs.append(response.json()["data"]["seq"])
    assert seqs == [1, 2, 3]


async def test_publishing_to_an_undeclared_topic_fails_loudly(
    client: httpx.AsyncClient,
) -> None:
    """验证向未登记主题推送会返回未找到错误。Args: client。"""
    response = await client.post(
        PUBLISH, json={"topic": "opcua:never", "items": []}
    )
    assert response.status_code == 404


async def test_an_oversized_payload_is_refused_rather_than_split(
    client: httpx.AsyncClient,
) -> None:
    """验证超长推送载荷直接被拒绝而非拆分。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    response = await client.post(
        PUBLISH,
        json={
            "topic": DECLARED["topic"],
            "items": [{"v": index} for index in range(1000)],
        },
    )
    assert response.status_code == 413


async def test_every_internal_endpoint_requires_the_service_key(
    client: httpx.AsyncClient,
) -> None:
    """验证内部端点拒绝错误的服务密钥。Args: client。"""
    for method, url, body in (
        ("POST", TOPICS, DECLARED),
        ("POST", PUBLISH, {"topic": "x", "items": []}),
    ):
        response = await client.request(
            method, url, json=body, headers={"X-Service-Key": "wrong"}
        )
        assert response.status_code == 401


async def test_unknown_fields_are_refused(
    client: httpx.AsyncClient,
) -> None:
    """验证登记载荷包含未知字段时返回参数错误。Args: client。"""
    response = await client.post(TOPICS, json={**DECLARED, "extra": 1})
    assert response.status_code == 400


async def test_topics_can_be_listed_for_reconciliation(
    client: httpx.AsyncClient,
) -> None:
    """验证按推送方查询可返回其已登记主题集合。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    await client.post(TOPICS, json={**DECLARED, "topic": "opcua:another"})
    response = await client.get(TOPICS, params={"publisher": "opcua-server"})
    assert response.status_code == 200
    payload = response.json()["data"]
    assert payload["publisher"] == "opcua-server"
    assert set(payload["topics"]) == {DECLARED["topic"], "opcua:another"}


async def test_listing_another_publisher_returns_nothing(
    client: httpx.AsyncClient,
) -> None:
    """验证查询其他推送方名下主题时不会泄露已有主题。Args: client。"""
    await client.post(TOPICS, json=DECLARED)
    response = await client.get(TOPICS, params={"publisher": "someone-else"})
    assert response.json()["data"]["topics"] == []
