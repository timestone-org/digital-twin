"""auth-server 进程启动入口。"""

from auth_server.app import build_app
from auth_server.settings import Settings
from lib.config import load_settings_or_exit
from lib.web import serve_http


def main() -> None:
    """加载配置、构建应用并启动 HTTP 服务。"""
    settings = load_settings_or_exit(Settings)
    serve_http(build_app(settings), settings)


if __name__ == "__main__":
    main()
