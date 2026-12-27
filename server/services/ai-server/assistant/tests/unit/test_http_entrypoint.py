"""验证统一 AI 服务进程入口唯一性及单监听端口装配两项功能的契约。"""

from importlib.util import find_spec
from unittest.mock import Mock

import pytest
from fastapi import FastAPI

from ai_assistant.settings import Settings as AssistantSettings
from ai_server import __main__ as entry
from ai_server.settings import Settings
from knowledge_server.settings import Settings as KnowledgeSettings


def test_only_the_unified_service_has_a_process_entry() -> None:
    """验证仅统一服务包提供可执行进程入口。"""
    assert find_spec("ai_server.__main__") is not None
    assert find_spec("ai_assistant.__main__") is None
    assert find_spec("knowledge_server.__main__") is None


def test_http_entrypoint_installs_both_features_on_a_single_listener(
    monkeypatch: pytest.MonkeyPatch, settings: AssistantSettings
) -> None:
    """验证入口在同一监听端口装配两项功能。Args: monkeypatch, settings。"""
    runtime = Settings(assistant_enabled=True, knowledge_enabled=True)
    knowledge = Mock(spec=KnowledgeSettings)
    tuned_assistant = Mock(spec=AssistantSettings)
    tuned_knowledge = Mock(spec=KnowledgeSettings)
    source = {
        Settings: runtime,
        AssistantSettings: settings,
        KnowledgeSettings: knowledge,
    }
    app = FastAPI()
    build = Mock(return_value=app)
    listen = Mock()
    monkeypatch.setattr(entry, "load_settings_or_exit", source.__getitem__)
    monkeypatch.setattr(
        entry,
        "configured_pair",
        lambda current_a, current_k: (
            (tuned_assistant, tuned_knowledge)
            if current_a is settings and current_k is knowledge
            else (current_a, current_k)
        ),
    )
    monkeypatch.setattr(entry, "build_app", build)
    monkeypatch.setattr(entry, "serve_http", listen)
    entry.main()
    build.assert_called_once_with(
        runtime, assistant=tuned_assistant, knowledge=tuned_knowledge
    )
    assert app.state.assistant_defaults is settings
    assert app.state.knowledge_defaults is knowledge
    listen.assert_called_once_with(app, runtime)
