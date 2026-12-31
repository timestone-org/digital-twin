"""提供 AI 服务跨服务转发调用方身份签名头的白名单过滤能力。"""

from collections.abc import Mapping

from lib.auth.edge_headers import IDENTITY_HEADERS

FORWARDED = IDENTITY_HEADERS  # 需原样透传的身份请求头列表


def caller_headers(given: Mapping[str, str]) -> dict[str, str]:
    """从入站请求头中按不区分大小写的方式提取非空身份签名头。

    Args: given。
    """
    headers = {name.lower(): value for name, value in given.items()}
    return {
        name: headers[name.lower()]
        for name in FORWARDED
        if headers.get(name.lower()) not in (None, "")
    }


__all__ = ["FORWARDED", "caller_headers"]
