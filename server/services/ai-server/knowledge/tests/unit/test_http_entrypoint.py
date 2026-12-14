"""在线和摄取角色都使用 AI 服务的进程入口。"""

from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import FastAPI

from ai_server import __main__ as entry
from ai_server.settings import Settings
from knowledge_server.settings import Settings as KnowledgeSettings


def test_http_entrypoint_only_loads_knowledge_when_assistant_disabled(
    monkeypatch: pytest.MonkeyPatch, settings: KnowledgeSettings
) -> None:
    runtime = Settings(assistant_enabled=False, knowledge_enabled=True)
    source = {Settings: runtime, KnowledgeSettings: settings}
    application = FastAPI()
    build = Mock(return_value=application)
    listen = Mock()
    monkeypatch.setattr(entry, "load_settings_or_exit", source.__getitem__)
    monkeypatch.setattr(entry, "build_app", build)
    monkeypatch.setattr(entry, "serve_http", listen)
    entry.main()
    build.assert_called_once_with(runtime, assistant=None, knowledge=settings)
    listen.assert_called_once_with(application, runtime)


def test_worker_process_does_not_start_an_http_listener(
    monkeypatch: pytest.MonkeyPatch, settings: KnowledgeSettings
) -> None:
    runtime = Settings(app_role="worker", knowledge_enabled=True)
    source = {Settings: runtime, KnowledgeSettings: settings}
    worker = AsyncMock()
    listen = Mock()
    monkeypatch.setattr(entry, "load_settings_or_exit", source.__getitem__)
    monkeypatch.setattr(entry, "run_worker", worker)
    monkeypatch.setattr(entry, "serve_http", listen)
    entry.main()
    worker.assert_awaited_once()
    assert worker.await_args.args[0].app_role == "worker"
    listen.assert_not_called()
