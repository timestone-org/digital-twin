"""实时中心客户端的请求契约、鉴权头、链路透传与失败语义测试。"""

import json
import uuid
from typing import Any

import httpx
import pytest

from lib.logging import current_traceparent
from platform_server.realtime import (
    GRANTS_PATH,
    PUBLISH_BATCH_PATH,
    PUBLISH_PATH,
    TOPICS_PATH,
    PublishFrame,
    RealtimeClient,
)

SERVICE_KEY = "k" * 32  # 测试用服务级密钥
TOPIC = "dashboard:0198f0c0-0000-7000-8000-0000000000a1"  # 示例主题名


def build_client(
    handler: httpx.MockTransport,
) -> RealtimeClient:
    """一个把传输层换成假件的客户端。

    Args: handler。
    """
    return RealtimeClient(
        base_url="http://realtime-test",
        service_key=SERVICE_KEY,
        timeout_s=1.0,
        transport=handler,
    )


def recorder(
    calls: list[httpx.Request], *, status_code: int = 200, body: Any = None
) -> httpx.MockTransport:
    """记下每一次请求并回固定应答。

    Args: calls, status_code, body。
    """

    def handle(request: httpx.Request) -> httpx.Response:
        """记录请求并返回固定应答。

        Args: request。
        """
        calls.append(request)
        return httpx.Response(status_code, json=body or {"data": {}})

    return httpx.MockTransport(handle)


async def test_declaring_a_topic_posts_the_code_it_requires() -> None:
    """验证声明主题时发送正确的路径与请求体。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls))
    is_declared = await client.declare(
        topic=TOPIC, required_code="dashboard:view", publisher="platform-x"
    )
    assert is_declared is True
    assert calls[0].url.path == TOPICS_PATH
    assert json.loads(calls[0].content) == {
        "topic": TOPIC,
        "required_code": "dashboard:view",
        "publisher": "platform-x",
    }


async def test_every_call_carries_the_service_key() -> None:
    """验证请求头携带服务级密钥。"""
    calls: list[httpx.Request] = []
    await build_client(recorder(calls)).revoke(TOPIC)
    assert calls[0].headers["x-service-key"] == SERVICE_KEY


async def test_every_call_carries_a_traceparent() -> None:
    """验证请求头自动携带链路追踪标识。"""
    calls: list[httpx.Request] = []
    await build_client(recorder(calls)).publish(topic=TOPIC, items=[])
    assert calls[0].headers["traceparent"].startswith("00-")


async def test_the_callers_traceparent_wins_over_the_current_context() -> None:
    """验证调用方显式传入的 traceparent 优先于上下文默认值。"""
    calls: list[httpx.Request] = []
    given = "00-11111111111111111111111111111111-2222222222222222-01"
    await build_client(recorder(calls)).publish(
        topic=TOPIC, items=[], traceparent=given
    )
    assert calls[0].headers["traceparent"] == given


async def test_publishing_sends_the_items_as_given() -> None:
    """验证推送请求发送正确的路径与消息项。"""
    calls: list[httpx.Request] = []
    items = [{"nodeKey": "a:b", "state": "ok"}]
    await build_client(recorder(calls)).publish(topic=TOPIC, items=items)
    assert calls[0].url.path == PUBLISH_PATH
    assert json.loads(calls[0].content) == {"topic": TOPIC, "items": items}


async def test_a_rejected_publish_is_reported_as_failure_not_raised() -> None:
    """验证推送被拒时返回 False 而不抛异常。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls, status_code=503))
    assert await client.publish(topic=TOPIC, items=[]) is False


async def test_a_failed_call_is_not_retried() -> None:
    """验证客户端层在失败时不执行内部重试。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls, status_code=500))
    await client.publish(topic=TOPIC, items=[])
    assert len(calls) == 1


async def test_revoking_a_topic_deletes_it_by_name() -> None:
    """验证撤销主题发送按主题名定位的 DELETE 请求。"""
    calls: list[httpx.Request] = []
    is_revoked = await build_client(recorder(calls)).revoke(TOPIC)
    assert is_revoked is True
    assert calls[0].method == "DELETE"
    assert calls[0].url.path == f"{TOPICS_PATH}/{TOPIC}"


async def test_a_failed_revoke_is_reported_so_the_next_round_retries() -> None:
    """验证撤销主题失败时返回 False。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls, status_code=503))
    assert await client.revoke(TOPIC) is False


async def test_the_topic_list_comes_back_as_the_hub_reported_it() -> None:
    """验证查询主题列表传递发布者参数并返回响应主题。"""
    calls: list[httpx.Request] = []
    client = build_client(
        recorder(calls, body={"data": {"publisher": "p", "topics": [TOPIC]}})
    )
    assert await client.topics("platform-publisher") == [TOPIC]
    assert calls[0].url.params["publisher"] == "platform-publisher"


async def test_an_unreachable_hub_answers_none_instead_of_raising() -> None:
    """验证中心不可达时主题查询返回 None 而非空列表。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls, status_code=503))
    assert await client.topics("platform-publisher") is None


@pytest.mark.parametrize(
    "body",
    [
        {"topics": [TOPIC]},
        {"code": 0},
        {"code": 0, "data": None},
        {"code": 50000, "data": {"topics": [TOPIC]}},
    ],
    ids=["reshaped", "missing-data", "null-data", "nonzero-code"],
)
async def test_a_reshaped_envelope_lands_in_the_same_bucket_as_a_failure(
    body: dict[str, Any],
) -> None:
    """验证主题响应信封结构异常、缺载荷或非零业务码时返回 None。

    Args: body。
    """
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls, body=body))
    assert await client.topics("platform-publisher") is None


def test_the_traceparent_has_the_shape_the_hub_passes_through() -> None:
    """验证生成的 traceparent 符合四段标准格式。"""
    parts = current_traceparent().split("-")
    assert parts[0] == "00"
    assert len(parts[1]) == 32
    assert len(parts[2]) == 16
    assert parts[3] == "01"


async def test_declaring_a_grant_posts_the_fingerprint_not_the_token() -> None:
    """验证声明授权仅发送票据指纹。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls))

    is_declared = await client.declare_grant(
        ticket_hash="a" * 64, topic=TOPIC, publisher="platform-x"
    )

    assert is_declared is True
    body = json.loads(calls[0].content)
    assert calls[0].url.path == GRANTS_PATH
    assert body == {
        "ticket_hash": "a" * 64,
        "topic": TOPIC,
        "publisher": "platform-x",
    }


async def test_listing_grants_asks_for_this_publisher_only() -> None:
    """验证授权列表查询按发布者过滤并返回指纹集合。"""
    calls: list[httpx.Request] = []
    client = build_client(
        recorder(calls, body={"data": {"ticket_hashes": ["a" * 64]}})
    )

    hashes = await client.grants("platform-x")

    assert hashes == ["a" * 64]
    assert calls[0].url.params["publisher"] == "platform-x"


async def test_an_unreachable_hub_yields_no_grant_list() -> None:
    """验证中心不可达时授权查询返回 None。"""
    client = build_client(recorder([], status_code=503))

    assert await client.grants("platform-x") is None


@pytest.mark.parametrize(
    "body",
    [
        {"data": {"nope": []}},
        {"code": 0},
        {"code": 0, "data": None},
        {"code": 50000, "data": {"ticket_hashes": ["a" * 64]}},
    ],
    ids=["wrong-fields", "missing-data", "null-data", "nonzero-code"],
)
async def test_a_malformed_grant_envelope_is_not_read_as_empty(
    body: dict[str, Any],
) -> None:
    """验证授权响应信封格式异常、缺载荷或非零业务码时返回 None。

    Args: body。
    """
    client = build_client(recorder([], body=body))

    assert await client.grants("platform-x") is None


async def test_a_failing_grant_list_answers_none_not_empty() -> None:
    """验证授权查询返回服务端错误时返回 None。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls, status_code=500))
    assert await client.grants("platform-x") is None


async def test_revoking_a_grant_deletes_by_fingerprint() -> None:
    """验证撤销授权按指纹发起 DELETE 请求。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls))

    is_revoked = await client.revoke_grant("b" * 64)

    assert is_revoked is True
    assert calls[0].method == "DELETE"
    assert calls[0].url.path == f"{GRANTS_PATH}/{'b' * 64}"


async def test_a_failed_grant_revoke_is_reported_as_such() -> None:
    """验证撤销授权失败时返回 False。"""
    client = build_client(recorder([], status_code=500))

    assert await client.revoke_grant("b" * 64) is False


async def test_an_unsendable_payload_fails_this_batch_without_raising() -> None:
    """验证无法编码为合法 JSON 的载荷返回 False 且不发包。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls))

    is_published = await client.publish(
        topic=TOPIC, items=[{"value": float("nan")}]
    )

    assert is_published is False
    assert calls == []


async def test_publish_with_targets_sends_targets_and_rejects_bad_json() -> (
    None
):
    """验证定向推送携带目标连接标识列表，且非法载荷不发包。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls))
    conn_id = uuid.uuid4()
    assert (
        await client.publish(
            topic=TOPIC,
            items=[{"nodeKey": "a:b"}],
            target_connections=(conn_id,),
            traceparent="00-direct",
        )
        is True
    )
    assert calls[0].url.path == PUBLISH_PATH
    assert json.loads(calls[0].content) == {
        "topic": TOPIC,
        "items": [{"nodeKey": "a:b"}],
        "target_connections": [str(conn_id)],
    }
    assert (
        await client.publish(
            topic=TOPIC,
            items=[{"value": float("nan")}],
            target_connections=(conn_id,),
        )
        is False
    )
    assert len(calls) == 1


async def test_publish_batch_posts_entries_and_handles_empty_and_errors() -> (
    None
):
    """验证批量推送支持空批次短路、携带定向连接与错误返回。"""
    calls: list[httpx.Request] = []
    client = build_client(recorder(calls))
    assert await client.publish_batch([]) is True
    assert calls == []

    conn_id = uuid.uuid4()
    frames = [
        PublishFrame(
            topic=TOPIC,
            items=[{"nodeKey": "a:1"}],
            target_connections=(conn_id,),
        ),
        PublishFrame(topic=TOPIC, items=[{"nodeKey": "a:2"}]),
    ]
    assert await client.publish_batch(frames, traceparent="00-batch") is True
    assert calls[0].url.path == PUBLISH_BATCH_PATH
    assert json.loads(calls[0].content) == {
        "entries": [
            {
                "topic": TOPIC,
                "items": [{"nodeKey": "a:1"}],
                "target_connections": [str(conn_id)],
            },
            {"topic": TOPIC, "items": [{"nodeKey": "a:2"}]},
        ]
    }
    assert (
        await client.publish_batch(
            [PublishFrame(topic=TOPIC, items=[{"v": float("nan")}])]
        )
        is False
    )
    assert (
        await build_client(recorder([], status_code=503)).publish_batch(frames)
        is False
    )
