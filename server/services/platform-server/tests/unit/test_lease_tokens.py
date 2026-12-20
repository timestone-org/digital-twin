"""验证单活租约令牌的唯一性与实例标识前缀契约。"""

from platform_server.container import PUBLISHER_LEASE_KEY, _build_lease
from platform_server.lease import RedisLease
from unit.wiring_fakes import build_settings


def _token_of(lease: object) -> str:
    """获取租约对象的令牌字符串。Args: lease。"""
    assert isinstance(lease, RedisLease)
    return lease._token


def test_two_processes_on_one_host_hold_different_tokens() -> None:
    """验证同主机下构造的两份租约持有不同令牌。"""
    settings = build_settings(instance="same-host")
    first = _token_of(_build_lease(settings, PUBLISHER_LEASE_KEY))
    second = _token_of(_build_lease(settings, PUBLISHER_LEASE_KEY))
    assert first != second


def test_the_token_still_names_the_instance() -> None:
    """验证租约令牌包含实例标识前缀。"""
    settings = build_settings(instance="same-host")
    token = _token_of(_build_lease(settings, PUBLISHER_LEASE_KEY))
    assert token.startswith("same-host:")
