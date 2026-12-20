"""验证 Redis 命令传输面的键名口径与应答解码契约。"""

from collectwire import (
    BLOCK_SOCKET_MARGIN_S,
    REPLY_PREFIX,
    REQUEST_KEY,
    reply_key,
)
from platform_server.apps.collect.services.command_transport import _decode


def test_the_request_key_matches_the_collector_side() -> None:
    """验证请求队列键名与采集端约定一致。"""
    assert REQUEST_KEY == "collect:cmd:req"


def test_the_reply_key_is_namespaced_per_request() -> None:
    """验证应答键按请求标识独立命名空间。"""
    assert REPLY_PREFIX == "collect:cmd:reply"
    assert reply_key("abc") == "collect:cmd:reply:abc"


def test_the_socket_budget_exceeds_the_block_time() -> None:
    """验证套接字超时余量大于零。"""
    assert BLOCK_SOCKET_MARGIN_S > 0


def test_a_blpop_timeout_decodes_to_no_reply() -> None:
    """验证阻塞读取超时返回空应答。"""
    assert _decode(None) is None


def test_a_short_pair_decodes_to_no_reply() -> None:
    """验证元素不足的应答元组解码为空。"""
    assert _decode(["collect:cmd:reply:abc"]) is None


def test_a_non_string_body_decodes_to_no_reply() -> None:
    """验证非字符串应答体解码为空。"""
    assert _decode(["collect:cmd:reply:abc", 42]) is None


def test_undecodable_json_decodes_to_no_reply() -> None:
    """验证非法 JSON 应答体解码为空。"""
    assert _decode(["collect:cmd:reply:abc", "{不是 json"]) is None


def test_a_json_array_body_decodes_to_no_reply() -> None:
    """验证非对象的 JSON 数组应答体解码为空。"""
    assert _decode(["collect:cmd:reply:abc", "[1, 2]"]) is None


def test_a_well_formed_reply_decodes_to_the_envelope() -> None:
    """验证合法 JSON 对象应答解码为信封字典。"""
    decoded = _decode(
        ["collect:cmd:reply:abc", '{"status": "ok", "data": {"items": []}}']
    )
    assert decoded == {"status": "ok", "data": {"items": []}}
