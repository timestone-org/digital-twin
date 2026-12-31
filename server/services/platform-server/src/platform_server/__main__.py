"""platform-server 进程入口。"""

from lib.config import load_settings_or_exit
from lib.web import serve_http as serve_application
from platform_server import publisher, worker
from platform_server.app import build_app
from platform_server.settings import ROLE_PUBLISHER, ROLE_WORKER, Settings


def main() -> None:
    """按运行角色启动对应进程。"""
    settings = load_settings_or_exit(Settings)
    if settings.app_role == ROLE_WORKER:
        worker.run(settings)
        return
    if settings.app_role == ROLE_PUBLISHER:
        publisher.run(settings)
        return
    serve_http(settings)


def serve_http(settings: Settings) -> None:
    """启动平台 HTTP 服务。Args: settings。"""
    serve_application(build_app(settings), settings)


if __name__ == "__main__":
    main()
