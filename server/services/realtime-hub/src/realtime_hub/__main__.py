"""realtime-hub 进程入口。"""

from lib.config import load_settings_or_exit
from lib.web import serve_http
from realtime_hub.app import build_app
from realtime_hub.settings import Settings


def main() -> None:
    """构造配置与应用并启动 HTTP 服务。"""
    settings = load_settings_or_exit(Settings)
    serve_http(build_app(settings), settings)


if __name__ == "__main__":
    main()
