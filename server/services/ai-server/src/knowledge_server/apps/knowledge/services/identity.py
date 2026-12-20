"""提供跨服务转发调用方身份签名头的过滤能力。"""

from collections.abc import Mapping

from lib.auth import IDENTITY_HEADERS

FORWARDED = IDENTITY_HEADERS  # 需转发的身份请求头名称列表


def caller_headers(given: Mapping[str, str]) -> dict[str, str]:
    """从请求头中提取非空的身份签名头并原样返回。

    Args: given。
    """
    headers = {name.lower(): value for name, value in given.items()}
    return {
        name: headers[name.lower()]
        for name in FORWARDED
        if headers.get(name.lower()) not in (None, "")
    }
