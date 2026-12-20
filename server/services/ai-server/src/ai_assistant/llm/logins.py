"""查询需登录模型供应商的当前连接状态。"""

from dataclasses import dataclass

from lib.logging import get_logger
from llmcore import (
    CodexTokenClient,
    CredentialNotConnected,
    CredentialUnavailable,
)

_logger = get_logger("assistant.llm.logins")


@dataclass(frozen=True)
class LoginState:
    """模型供应商的登录连接状态。"""

    is_connected: bool


@dataclass(frozen=True)
class PlatformLogins:
    """通过平台内部凭据接口查询供应商登录态。"""

    tokens: CodexTokenClient

    async def status(self, provider: str) -> LoginState:
        """查询指定供应商当前的登录连接状态。

        Args: provider。
        """
        try:
            await self.tokens.usable(provider)
        except CredentialNotConnected:
            return LoginState(is_connected=False)
        except CredentialUnavailable:
            _logger.warning(
                "llm_login_probe_unavailable",
                "登录态问不到，按上一次的样子报",
                provider=provider,
            )
            return LoginState(is_connected=True)
        return LoginState(is_connected=True)
