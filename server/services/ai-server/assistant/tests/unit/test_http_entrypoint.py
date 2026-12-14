"""AI 镜像只有一个可启动入口，在线角色按模块装配。"""

from importlib.util import find_spec
from unittest.mock import Mock

import pytest
from fastapi import FastAPI

from ai_assistant.settings import Settings as AssistantSettings
from ai_server import __main__ as entry
from ai_server.settings import Settings
from knowledge_server.settings import Settings as KnowledgeSettings


def test_only_the_unified_service_has_a_process_entry() -> None:
    assert find_spec("ai_server.__main__") is not None
    assert find_spec("ai_assistant.__main__") is None
    assert find_spec("knowledge_server.__main__") is None


def test_http_entrypoint_installs_both_features_on_a_single_listener(
    monkeypatch: pytest.MonkeyPatch, settings: AssistantSettings
) -> None:
    runtime = Settings(assistant_enabled=True, knowledge_enabled=True)
    knowledge = Mock(spec=KnowledgeSettings)
    source = {
        Settings: runtime,
        AssistantSettings: settings,
        KnowledgeSettings: knowledge,
    }
    app = FastAPI()
    build = Mock(return_value=app)
    listen = Mock()
    monkeypatch.setattr(entry, "load_settings_or_exit", source.__getitem__)
    monkeypatch.setattr(entry, "build_app", build)
    monkeypatch.setattr(entry, "serve_http", listen)
    entry.main()
    build.assert_called_once_with(
        runtime, assistant=settings, knowledge=knowledge
    )
    listen.assert_called_once_with(app, runtime)
