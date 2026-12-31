"""验证 AI 服务在线与摄取角色进程入口的装配契约。"""

from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI

from ai_server import __main__ as entry
from ai_server.settings import Settings
from knowledge_server.settings import Settings as KnowledgeSettings


def test_http_entrypoint_only_loads_knowledge_when_assistant_disabled(
    monkeypatch: pytest.MonkeyPatch, settings: KnowledgeSettings
) -> None:
    """验证禁用助手时入口仅加载知识模块并启动 HTTP 监听。

    Args: monkeypatch, settings。
    """
    runtime = Settings(assistant_enabled=False, knowledge_enabled=True)
    tuned = settings.model_copy(update={"chat_max_active_live_cards": 12})
    source = {Settings: runtime, KnowledgeSettings: settings}
    application = FastAPI()
    build = Mock(return_value=application)
    listen = Mock()
    monkeypatch.setattr(entry, "load_settings_or_exit", source.__getitem__)
    monkeypatch.setattr(entry, "configured", lambda _current: tuned)
    monkeypatch.setattr(entry, "build_app", build)
    monkeypatch.setattr(entry, "serve_http", listen)
    entry.main()
    build.assert_called_once_with(runtime, assistant=None, knowledge=tuned)
    assert application.state.knowledge_defaults is settings
    listen.assert_called_once_with(application, runtime)


def test_worker_process_does_not_start_an_http_listener(
    monkeypatch: pytest.MonkeyPatch, settings: KnowledgeSettings
) -> None:
    """验证摄取工作进程入口不启动 HTTP 监听。

    Args: monkeypatch, settings。
    """
    runtime = Settings(app_role="worker", knowledge_enabled=True)
    tuned = settings.model_copy(update={"ingest_prefetch": 4})
    source = {Settings: runtime, KnowledgeSettings: settings}
    worker = AsyncMock()
    listen = Mock()
    monkeypatch.setattr(entry, "load_settings_or_exit", source.__getitem__)
    monkeypatch.setattr(entry, "configured", lambda _current: tuned)
    monkeypatch.setattr(entry, "run_worker", worker)
    monkeypatch.setattr(entry, "serve_http", listen)
    entry.main()
    worker.assert_awaited_once()
    assert worker.await_args.args[0].app_role == "worker"
    assert worker.await_args.args[0].ingest_prefetch == 4
    listen.assert_not_called()
