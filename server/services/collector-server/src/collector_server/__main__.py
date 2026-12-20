"""采集服务进程入口，仅提供健康与就绪探针服务。"""

from collector_server.app import build_app
from collector_server.settings import Settings
from lib.config import load_settings_or_exit
from lib.web import serve_http


def main() -> None:
    """加载配置并启动采集服务进程。"""
    settings = load_settings_or_exit(Settings)
    serve_http(build_app(settings), settings)


if __name__ == "__main__":
    main()
