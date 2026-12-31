"""验证平台服务共享单一异步会话协议且各模块对外暴露同一协议对象。"""

import ast
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server import publish_knobs
from platform_server.apps.assets.services import replacement
from platform_server.apps.dataset.services import sessions as dataset_sessions
from platform_server.apps.hvac.services import sessions as hvac_sessions
from platform_server.apps.modeling.services import (
    sessions as modeling_sessions,
)
from platform_server.sessions import Sessions


class _StubSessions:
    """提供固定异步会话对象的测试替身。"""

    def __init__(self, opened: AsyncSession) -> None:
        """保存待产出的异步会话实例。

        Args: opened。
        """
        self._opened = opened

    @asynccontextmanager
    async def session(self) -> AsyncGenerator[AsyncSession]:
        """产出初始化时绑定的异步会话实例。"""
        yield self._opened


async def _open_session(sessions: Sessions) -> AsyncSession:
    """通过共享会话协议打开并返回异步会话实例。

    Args: sessions。
    """
    async with sessions.session() as opened:
        return opened


def test_platform_modules_expose_canonical_sessions_protocol() -> None:
    """校验平台服务各导出入口共享同一个 Sessions 协议对象。"""
    assert Sessions.__module__ == "platform_server.sessions"
    assert publish_knobs.Sessions is Sessions
    assert replacement.Sessions is Sessions
    assert dataset_sessions.Sessions is Sessions
    assert hvac_sessions.Sessions is Sessions
    assert modeling_sessions.Sessions is Sessions


def test_platform_server_defines_single_sessions_protocol() -> None:
    """校验 platform_server 源码树中仅存在唯一的 Sessions 协议定义。"""
    assert publish_knobs.__file__ is not None
    package_root = Path(publish_knobs.__file__).parent
    defined = [
        path.relative_to(package_root)
        for path in sorted(package_root.rglob("*.py"))
        for node in ast.walk(
            ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        )
        if isinstance(node, ast.ClassDef) and node.name == "Sessions"
    ]
    assert defined == [Path("sessions.py")]


async def test_sessions_protocol_accepts_async_session_providers() -> None:
    """校验 BorrowedSessions 与自定义异步上下文管理器均满足 Sessions 协议。"""
    fake_session = cast("AsyncSession", object())
    borrowed = dataset_sessions.BorrowedSessions(fake_session)
    stub = _StubSessions(fake_session)
    assert await _open_session(borrowed) is fake_session
    assert await _open_session(stub) is fake_session
