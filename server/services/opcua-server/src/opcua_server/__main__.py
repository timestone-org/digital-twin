"""提供 opcua-server 服务进程的启动入口。"""

from lib.config import load_settings_or_exit
from lib.web import serve_http
from opcua_server.app import build_app
from opcua_server.settings import Settings


def main() -> None:
    """构造配置与应用并启动 HTTP 服务。"""
    settings = load_settings_or_exit(Settings)
    serve_http(build_app(settings), settings)


if __name__ == "__main__":
    main()
