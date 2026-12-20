"""验证实时推送客户端契约、链路头传播及不可达时的软失败语义。"""

import uuid

import httpx

from opcua_server.apps.instance.services.realtime import (
    PUBLISHER_NAME,
    TOPIC_REQUIRED_CODE,
    RealtimeClient,
    topic_of,
)
from opcua_server.settings import Settings as OpcuaSettings

INSTANCE = uuid.UUID("3fa85f64-5717-4562-b3fc-2c963f66afa6")  # 测试实例 ID


def _client(handler: object) -> RealtimeClient:
    """构造注入模拟传输层的实时客户端。Args: handler。"""
    client = RealtimeClient(
        base_url="http://hub-test", service_key="k" * 32, timeout_s=1.0
    )
    client._transport = httpx.MockTransport(handler)  # type: ignore[attr-defined]  # 测试注入
    return client


def test_the_topic_name_follows_the_contract_shape() -> None:
    """验证实例主题名符合契约格式。"""
    assert topic_of(INSTANCE) == f"opcua:{INSTANCE}"


async def test_declare_sends_the_view_code_and_the_service_key() -> None:
    """验证声明主题携带服务密钥、链路追踪头及权限码。"""
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求头与请求体并返回成功响应。Args: request。"""
        seen["key"] = request.headers["X-Service-Key"]
        seen["traceparent"] = request.headers.get("traceparent")
        seen["body"] = request.read().decode()
        return httpx.Response(200, json={"data": {}})

    assert await _client(handler).declare(INSTANCE) is True
    assert seen["key"] == "k" * 32
    assert seen["traceparent"]
    assert TOPIC_REQUIRED_CODE in str(seen["body"])


async def test_declare_reports_failure_instead_of_raising() -> None:
    """验证连接失败时声明主题返回 False 而非抛异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟连接失败错误。Args: _request。"""
        raise httpx.ConnectError("connection refused")

    assert await _client(handler).declare(INSTANCE) is False


async def test_a_server_error_is_also_a_soft_failure() -> None:
    """验证服务端返回 500 时声明主题返回 False。"""
    handler = httpx.Response(500, json={"message": "boom"})
    assert await _client(lambda _request: handler).declare(INSTANCE) is False


async def test_revoke_targets_the_topic_and_never_raises() -> None:
    """验证撤销实例主题请求目标正确并返回成功状态。"""
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求地址并返回成功响应。Args: request。"""
        seen["url"] = str(request.url)
        return httpx.Response(200, json={"data": {}})

    assert await _client(handler).revoke(INSTANCE) is True
    assert topic_of(INSTANCE) in str(seen["url"])


async def test_revoke_failure_does_not_block_deletion() -> None:
    """验证撤销主题连接失败时返回 False 而非抛异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟连接失败错误。Args: _request。"""
        raise httpx.ConnectError("hub down")

    assert await _client(handler).revoke(INSTANCE) is False


async def test_publish_carries_the_items() -> None:
    """验证推送请求体包含待发布数据项。"""
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求体并返回序号响应。Args: request。"""
        seen["body"] = request.read().decode()
        return httpx.Response(200, json={"data": {"seq": 1}})

    ok = await _client(handler).publish(INSTANCE, [{"identifier": "n1"}])
    assert ok is True
    assert "n1" in str(seen["body"])


async def test_topics_lists_only_what_this_publisher_declared() -> None:
    """验证查询主题列表按发布方过滤并携带服务密钥。"""
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录查询参数与密钥并返回主题列表。Args: request。"""
        seen["params"] = dict(request.url.params)
        seen["key"] = request.headers["X-Service-Key"]
        return httpx.Response(
            200, json={"data": {"topics": [topic_of(INSTANCE)]}}
        )

    assert await _client(handler).topics() == [topic_of(INSTANCE)]
    assert seen["params"] == {"publisher": PUBLISHER_NAME}
    assert seen["key"] == "k" * 32


async def test_topics_returns_empty_when_the_hub_is_down() -> None:
    """验证服务不可达时查询主题列表返回空列表。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟连接失败错误。Args: _request。"""
        raise httpx.ConnectError("hub down")

    assert await _client(handler).topics() == []


async def test_topics_returns_empty_when_the_envelope_is_malformed() -> None:
    """验证响应信封缺少字段时查询主题列表返回空列表。"""
    handler = httpx.Response(200, json={"data": {}})
    assert await _client(lambda _request: handler).topics() == []


async def test_revoke_topic_targets_the_orphan_by_name() -> None:
    """验证按主题名撤销孤儿主题时发送 DELETE 请求。"""
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求方法与地址并返回成功响应。Args: request。"""
        seen["method"] = request.method
        seen["url"] = str(request.url)
        return httpx.Response(200, json={"data": {}})

    assert await _client(handler).revoke_topic("opcua:orphan") is True
    assert seen["method"] == "DELETE"
    assert "opcua:orphan" in str(seen["url"])


async def test_revoke_topic_failure_is_soft() -> None:
    """验证撤销孤儿主题失败时返回 False 而非抛异常。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """模拟连接失败错误。Args: _request。"""
        raise httpx.ConnectError("hub down")

    assert await _client(handler).revoke_topic("opcua:orphan") is False


def test_opcua_realtime_timeout_default_outlasts_hub_downstream_sum() -> None:
    """验证默认实时请求超时大于下游接口耗时总和。"""
    default_timeout = OpcuaSettings.model_fields["realtime_timeout_s"].default
    assert default_timeout == 5.0
    assert isinstance(default_timeout, float)
    assert default_timeout > 4.0
