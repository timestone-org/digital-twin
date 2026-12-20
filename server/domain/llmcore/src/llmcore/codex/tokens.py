"""定义订阅账号令牌来源协议及适配的令牌提供者。"""

import datetime as dt
from typing import Protocol

from langchain_openai import chatgpt_oauth as oauth

# 订阅账号私有令牌类型
CodexToken = (
    oauth._ChatGPTToken  # noqa: SLF001  # pyright: ignore[reportPrivateUsage]
)

_REFRESH_PLACEHOLDER = "managed-by-owner"  # 刷新令牌占位值

_NO_SNAPSHOT = (  # 无可用令牌快照时的错误提示
    "订阅账号那一路还没取过令牌：同步路径只回答快照，不去等一次网络往返"
)


class UsableToken(Protocol):
    """描述当前可用的访问令牌与账号标识。"""

    @property
    def access_token(self) -> str:
        """返回访问令牌文本。"""
        ...

    @property
    def account_id(self) -> str | None:
        """返回订阅账号标识；缺失时返回 None。"""
        ...


class TokenSource(Protocol):
    """定义获取订阅账号可用令牌的来源协议。"""

    async def usable(self, provider: str) -> UsableToken:
        """获取指定供应商当前可用的令牌。

        Args: provider。
        """
        ...


class StoredTokenProvider:
    """基于外部令牌来源提供的订阅账号令牌提供者。"""

    def __init__(
        self,
        source: TokenSource,
        provider: str,
        *,
        seed: UsableToken | None = None,
    ) -> None:
        """初始化令牌提供者配置。

        Args: source, provider, seed。
        """
        self._source = source
        self._provider = provider
        self._snapshot = seed

    async def aget_access_token(self) -> str:
        """异步获取当前可用的访问令牌文本。"""
        return (await self._taken()).access_token

    async def aget_token(self) -> CodexToken:
        """异步获取当前可用的完整令牌对象。"""
        return _packed(await self._taken())

    def get_access_token(self) -> str:
        """返回最近获取的访问令牌快照。"""
        return self._snapshot_or_die().access_token

    def get_token(self) -> CodexToken:
        """返回最近获取的完整令牌对象快照。"""
        return _packed(self._snapshot_or_die())

    async def _taken(self) -> UsableToken:
        """拉取可用令牌并更新本地快照。"""
        token = await self._source.usable(self._provider)
        self._snapshot = token
        return token

    def _snapshot_or_die(self) -> UsableToken:
        """返回最近一次快照；不存在时抛 RuntimeError。"""
        token = self._snapshot
        if token is None:
            raise RuntimeError(_NO_SNAPSHOT)
        return token


def _packed(token: UsableToken) -> CodexToken:
    """将可用令牌封装为 CodexToken。

    Args: token。
    """
    return CodexToken(
        access_token=token.access_token,
        refresh_token=_REFRESH_PLACEHOLDER,
        expires_at=dt.datetime.now(dt.UTC) + dt.timedelta(minutes=1),
        account_id=token.account_id,
    )
