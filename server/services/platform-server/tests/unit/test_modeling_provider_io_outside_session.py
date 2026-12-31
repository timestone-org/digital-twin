"""验证台账取模型时对象存储下载发生在数据库会话关闭之后。"""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any, cast

import pytest

from lib.objectstore import ObjectStore
from platform_server.apps.dataset.services import Sessions
from platform_server.apps.modeling.operators import CHANNEL_BINARY
from platform_server.apps.modeling.services import model_provider

# 测试用模型版本标识。
VERSION_ID = uuid.UUID("01900000-0000-7000-8000-000000000001")


class TrackedSessions:
    """记录当前数据库会话是否处于打开状态。"""

    def __init__(self) -> None:
        """初始化会话打开状态记录。"""
        self.is_open = False

    @asynccontextmanager
    async def session(self) -> AsyncIterator[object]:
        """提供追踪开闭状态的异步会话上下文。"""
        self.is_open = True
        try:
            yield object()
        finally:
            self.is_open = False


def _stub_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    """为测试桩注入启用的模型绑定、版本、产物和编译函数。

    Args: monkeypatch。
    """
    binding = SimpleNamespace(
        fx_code="模型", is_enabled=True, model_version_id=VERSION_ID
    )
    version = SimpleNamespace(
        id=VERSION_ID,
        servable=True,
        serving_channel=CHANNEL_BINARY,
        serving_json={},
        unservable_reason=None,
    )
    artifact = SimpleNamespace(
        object_key="k", digest="d", format_version=1, runtime_json={}
    )

    async def bindings(*args: Any) -> list[object]:
        """返回预设的模型绑定列表。Args: args。"""
        del args
        return [binding]

    async def got(*args: Any) -> object:
        """返回预设的模型版本对象。Args: args。"""
        del args
        return version

    async def artifact_of(*args: Any) -> object:
        """返回预设的模型产物对象。Args: args。"""
        del args
        return artifact

    def compiled(serving: object, *, estimator: object) -> str:
        """返回预设的编译结果标识。Args: serving, estimator。"""
        del serving, estimator
        return "compiled"

    monkeypatch.setattr(model_provider.binding_crud, "list_by_codes", bindings)
    monkeypatch.setattr(model_provider.model_version_crud, "get", got)
    monkeypatch.setattr(
        model_provider.model_artifact_crud, "get_by_version", artifact_of
    )
    monkeypatch.setattr(model_provider, "compile_for_formula", compiled)


async def test_binary_models_are_fetched_after_the_session_closes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证二进制模型产物在数据库会话关闭后才执行下载。

    Args: monkeypatch。
    """
    sessions = TrackedSessions()
    _stub_rows(monkeypatch)
    opened_during_fetch: list[bool] = []

    async def fetch(*args: Any) -> object:
        """记录下载触发时的会话打开状态并返回占位对象。Args: args。"""
        del args
        opened_during_fetch.append(sessions.is_open)
        return object()

    monkeypatch.setattr(model_provider.artifact_io, "fetch", fetch)
    provider = model_provider.ModelingAnalysisProvider(
        store=cast("ObjectStore", object())
    )
    loaded = await provider.load(
        cast("Sessions", sessions), frozenset({"模型"})
    )
    assert loaded == {"模型": "compiled"}
    assert opened_during_fetch == [False]
