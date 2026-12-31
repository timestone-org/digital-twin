"""验证命令总线传输层帧解码、取数超时不重发与应答清洗契约。"""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from redis.exceptions import TimeoutError as RedisTimeoutError

from collector_server.commands import RedisCommandTransport, _decode
from lib.errors import DependencyUnavailable

GOOD = json.dumps({"request_id": "req-1", "action": "browse"})  # 合法帧样例


@pytest.mark.parametrize(
    "raw",
    [None, 42, "这不是 JSON", json.dumps([1, 2, 3])],
    ids=["none", "not-text", "not-json", "not-object"],
)
def test_a_malformed_frame_decodes_to_nothing(raw: object) -> None:
    """验证畸形帧解码结果为 None。

    Args: raw。
    """
    assert _decode(raw) is None


def test_a_well_formed_frame_decodes_to_the_envelope() -> None:
    """验证合法 JSON 对象帧正确解码为请求信封。"""
    assert _decode(GOOD) == {
        "request_id": "req-1",
        "action": "browse",
    }


async def test_command_take_does_not_send_again_after_losing_the_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证取数请求回执超时后不会重复发送命令。

    Args: monkeypatch。
    """
    transport = RedisCommandTransport(
        url="redis://127.0.0.1:1/0",
        lease=SimpleNamespace(key="test:lease", token="test-owner"),
        timeout_s=1.0,
    )
    client = transport._client
    connection = client.connection_pool.make_connection()
    sent = AsyncMock(side_effect=RedisTimeoutError("reply lost"))
    try:
        with monkeypatch.context() as patch:
            patch.setattr(client, "connection", connection)
            patch.setattr(client, "_send_command_parse_response", sent)
            with pytest.raises(DependencyUnavailable):
                await transport.take(block_s=1.0)
            sent.assert_awaited_once()
    finally:
        await transport.close()


async def test_reply_sanitizes_nonfinite_floats_and_surrogates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证应答清洗非有限浮点与孤立代理字符。Args: monkeypatch。"""
    transport = RedisCommandTransport(
        url="redis://127.0.0.1:1/0",
        lease=SimpleNamespace(key="test:lease", token="test-owner"),
        timeout_s=1.0,
    )
    pushed: list[tuple[str, str]] = []
    expiries: list[tuple[str, int]] = []

    class _FakePipeline:
        """记录入队与过期调用的假管道。"""

        def lpush(self, key: str, body: str) -> None:
            """记录入队键与报文内容。Args: key, body。"""
            pushed.append((key, body))

        def expire(self, key: str, ttl_s: int) -> None:
            """记录键的过期时间。Args: key, ttl_s。"""
            expiries.append((key, ttl_s))

        async def execute(self) -> list[object]:
            """返回模拟管道执行结果。"""
            return [1, True]

    monkeypatch.setattr(transport._client, "pipeline", _FakePipeline)
    try:
        await transport.reply(
            "req-42",
            {
                "request_id": "req-42",
                "status": "ok",
                "data": {
                    "samples": [
                        {
                            "point_code": "p1",
                            "value": float("nan"),
                            "ts_ms": 1,
                            "quality": "good",
                        },
                        {
                            "point_code": "p2",
                            "value": float("inf"),
                            "ts_ms": 1,
                            "quality": "good",
                        },
                        {
                            "point_code": "p3\ud800",
                            "value": "bad\udcfftext",
                            "ts_ms": 1,
                            "quality": "good",
                        },
                        {
                            "point_code": "p4",
                            "value": 23.5,
                            "ts_ms": 1,
                            "quality": "good",
                        },
                    ],
                    "tuple_values": (1, float("-inf")),
                },
            },
            ttl_s=30,
        )
    finally:
        await transport.close()

    assert len(pushed) == 1
    assert expiries == [(pushed[0][0], 30)]
    body = pushed[0][1]
    body.encode("utf-8")
    decoded = json.loads(
        body,
        parse_constant=lambda token: (_ for _ in ()).throw(ValueError(token)),
    )
    samples = decoded["data"]["samples"]
    assert samples[0]["value"] is None
    assert samples[1]["value"] is None
    assert samples[2]["point_code"] == "p3\ufffd"
    assert samples[2]["value"] == "bad\ufffdtext"
    assert samples[3]["value"] == 23.5
    assert decoded["data"]["tuple_values"] == [1, None]
