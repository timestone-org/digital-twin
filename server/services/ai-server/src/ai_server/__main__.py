"""AI 服务的 API 与摄取 worker 入口。"""

import asyncio

from ai_assistant.settings import Settings as AssistantSettings
from ai_server.app import build_app
from ai_server.settings import Settings
from knowledge_server.settings import Settings as KnowledgeSettings
from knowledge_server.worker import run_worker
from lib.config import load_settings_or_exit
from lib.web import serve_http


def main() -> None:
    """装载启用模块的配置并启动对应运行角色。"""
    settings = load_settings_or_exit(Settings)
    knowledge = (
        load_settings_or_exit(KnowledgeSettings)
        if settings.knowledge_enabled
        else None
    )
    if settings.app_role == "worker" and knowledge is not None:
        asyncio.run(run_worker(_worker_settings(settings, knowledge)))
        return
    assistant = (
        load_settings_or_exit(AssistantSettings)
        if settings.assistant_enabled
        else None
    )
    serve_http(
        build_app(settings, assistant=assistant, knowledge=knowledge), settings
    )


def _worker_settings(
    settings: Settings, knowledge: KnowledgeSettings
) -> KnowledgeSettings:
    return knowledge.model_copy(
        update={
            "app_name": settings.app_name,
            "app_role": settings.app_role,
            "app_instance": settings.app_instance,
            "app_log_level": settings.app_log_level,
            "app_log_format": settings.app_log_format,
        }
    )


if __name__ == "__main__":
    main()
