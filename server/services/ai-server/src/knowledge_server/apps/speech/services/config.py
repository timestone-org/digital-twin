"""从模型目录和部署默认值解析 FunASR 配置。"""

from knowledge_server.apps.speech.services.funasr import FunAsrConfig
from knowledge_server.llm_purposes import PURPOSE_ASR
from knowledge_server.settings import Settings
from llmcore.catalog import MODEL_KIND_ASR, PROVIDER_KIND_FUNASR, ModelCatalog
from llmcore.funasr import is_funasr_url


def resolve_asr(
    settings: Settings, catalog: ModelCatalog
) -> FunAsrConfig | None:
    """解析当前语音识别服务配置。Args: settings, catalog。"""
    url = settings.asr_url if settings.asr_enabled else ""
    api_key = None
    if catalog.assigned(PURPOSE_ASR) is not None:
        resolved = catalog.resolve(PURPOSE_ASR)
        if (
            resolved is None
            or resolved.provider.kind != PROVIDER_KIND_FUNASR
            or resolved.model.kind != MODEL_KIND_ASR
            or not is_funasr_url(resolved.provider.base_url)
        ):
            return None
        url = resolved.provider.base_url
        api_key = resolved.provider.api_key
    if not url:
        return None
    return FunAsrConfig(
        url=url,
        api_key=api_key,
        hotwords=settings.asr_hotwords,
        connect_timeout_s=settings.asr_connect_timeout_s,
        tail_silence_s=settings.asr_tail_silence_s,
    )
