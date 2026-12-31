"""供应商接入形态目录的查询与转换服务。"""

from ai_server.apps.llm_providers.enums import (
    PROVIDER_KINDS,
    ProviderKindSpec,
)
from ai_server.apps.llm_providers.schemas import (
    LlmProviderKindOut,
    LlmProviderPresetOut,
    LlmRerankDialectOut,
)


def kind_out(spec: ProviderKindSpec) -> LlmProviderKindOut:
    """将接入形态规格转换为响应模型。Args: spec。"""
    return LlmProviderKindOut(
        code=spec.code,
        label=spec.label,
        description=spec.description,
        is_endpoint_required=spec.is_endpoint_required,
        is_login_required=spec.is_login_required,
        model_kinds=list(spec.model_kinds),
        consumers=list(spec.consumers),
        efforts=list(spec.efforts),
        rerank_dialects=[
            LlmRerankDialectOut(
                code=one.code, label=one.label, description=one.description
            )
            for one in spec.rerank_dialects
        ],
        presets=[
            LlmProviderPresetOut(
                code=one.code, label=one.label, base_url=one.base_url
            )
            for one in spec.presets
        ],
    )


def list_kinds() -> list[LlmProviderKindOut]:
    """按目录顺序返回全部支持的接入形态。"""
    return [kind_out(one) for one in PROVIDER_KINDS]
