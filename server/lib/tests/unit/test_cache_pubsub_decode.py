"""验证发布订阅消息解码与链路追踪头传播的单元测试契约。"""

import json

from lib.cache.pubsub import TRACEPARENT_KEY, PubSub, _decode
from lib.logging.context import bind_log_context, reset_log_context
from lib.logging.trace import parse_traceparent

VALID = {"channel": "t.demo", "data": '{"seq": 3}'}  # 合法消息样例
EXPLICIT_TRACEPARENT = f"00-{'c' * 32}-{'d' * 16}-01"  # 显式链路追踪头样例


class _RecordingRedis:
    """记录已发布消息内容的测试替身。"""

    def __init__(self) -> None:
        """初始化已发布消息列表。"""
        self.published: list[str] = []

    async def publish(self, _channel: str, message: str) -> int:
        """记录待发布消息并返回模拟接收数。

        Args: _channel, message。
        """
        self.published.append(message)
        return 1


def _pubsub(client: _RecordingRedis) -> PubSub:
    """构建注入测试替身客户端的发布订阅对象。

    Args: client。
    """
    pubsub = PubSub(url="redis://unused:6379/0")
    pubsub._client = client  # type: ignore[assignment]  # 测试注入
    return pubsub


def test_decodes_a_well_formed_message() -> None:
    """验证合法消息可正确解码为频道名与载荷对象。"""
    assert _decode(VALID) == ("t.demo", {"seq": 3})


def test_skips_a_message_that_is_not_a_mapping() -> None:
    """验证非映射结构的消息被安全跳过。"""
    assert _decode("not a dict") is None


def test_skips_a_message_whose_channel_or_data_is_not_text() -> None:
    """验证频道名或数据字段非文本的消息被安全跳过。"""
    assert _decode({"channel": 1, "data": "{}"}) is None
    assert _decode({"channel": "t", "data": None}) is None


def test_skips_a_payload_that_is_not_valid_json() -> None:
    """验证非合法 JSON 的消息载荷被安全跳过。"""
    assert _decode({"channel": "t", "data": "{ not json"}) is None


def test_skips_a_payload_that_is_json_but_not_an_object() -> None:
    """验证非 JSON 对象类型的消息载荷被安全跳过。"""
    assert _decode({"channel": "t", "data": "[1, 2]"}) is None


async def test_publish_without_a_trace_starts_a_valid_one() -> None:
    """验证无上下文链路时发布消息会生成有效的链路标识。"""
    client = _RecordingRedis()
    await _pubsub(client).publish("t.demo", {"seq": 1})
    sent = json.loads(client.published[0])[TRACEPARENT_KEY]
    trace_id = parse_traceparent(sent)
    assert trace_id is not None
    assert set(trace_id) != {"0"}


def test_the_envelope_key_is_the_contract_name() -> None:
    """验证信封中链路追踪键名符合约定契约。"""
    assert TRACEPARENT_KEY == "traceparent"


async def test_publish_keeps_the_callers_traceparent() -> None:
    """验证发布时保留载荷中已有的调用方链路追踪头。"""
    client = _RecordingRedis()
    payload = {"seq": 1, TRACEPARENT_KEY: EXPLICIT_TRACEPARENT}
    await _pubsub(client).publish("t.demo", payload)
    assert json.loads(client.published[0])[TRACEPARENT_KEY] == (
        EXPLICIT_TRACEPARENT
    )


async def test_publish_fills_in_the_traceparent_when_it_is_absent() -> None:
    """验证载荷缺失链路追踪头时自动补全当前日志上下文链路。"""
    client = _RecordingRedis()
    token = bind_log_context(trace_id="e" * 32, span_id="f" * 16)
    try:
        await _pubsub(client).publish("t.demo", {"seq": 1})
    finally:
        reset_log_context(token)
    assert json.loads(client.published[0])[TRACEPARENT_KEY] == (
        f"00-{'e' * 32}-{'f' * 16}-01"
    )
