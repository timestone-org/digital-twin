"""提供跨服务转发调用方身份签名头的过滤能力。"""

from ai_server.delegated_headers import FORWARDED, caller_headers

__all__ = ["FORWARDED", "caller_headers"]
