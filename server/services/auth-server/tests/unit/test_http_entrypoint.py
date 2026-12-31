"""验证认证服务通过共享 HTTP 入口启动应用并传递配置。"""

from unittest.mock import Mock

import pytest
from fastapi import FastAPI

from auth_server import __main__ as entry


def test_http_entrypoint_passes_its_application_and_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证入口函数将构建的应用与配置传递给 HTTP 服务启动器。

    Args: monkeypatch。
    """
    settings = Mock()
    application = FastAPI()
    build = Mock(return_value=application)
    listen = Mock()
    monkeypatch.setattr(entry, "load_settings_or_exit", lambda _type: settings)
    monkeypatch.setattr(entry, "build_app", build)
    monkeypatch.setattr(entry, "serve_http", listen)
    entry.main()
    build.assert_called_once_with(settings)
    listen.assert_called_once_with(application, settings)
