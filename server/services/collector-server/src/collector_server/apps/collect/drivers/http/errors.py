"""定义 HTTP 采集驱动脱敏错误类型。"""

from collector_server.apps.collect.drivers.base import DriverError
from collectwire.commands import (
    REASON_HTTP_AUTH_REJECTED,
    REASON_HTTP_CONFIG_INVALID,
    REASON_HTTP_REQUEST_FAILED,
    REASON_HTTP_RESPONSE_INVALID,
)


class HttpConfigurationInvalid(DriverError):
    """表示 HTTP 采集配置或授权不合法。"""

    reason = REASON_HTTP_CONFIG_INVALID


class HttpAuthenticationRejected(DriverError):
    """表示 HTTP 认证或上游访问权限被拒绝。"""

    reason = REASON_HTTP_AUTH_REJECTED


class HttpRequestFailed(DriverError):
    """表示 HTTP 请求失败或上游暂时不可用。"""

    reason = REASON_HTTP_REQUEST_FAILED


class HttpResponseInvalid(DriverError):
    """表示 HTTP 响应格式或大小不合法。"""

    reason = REASON_HTTP_RESPONSE_INVALID
