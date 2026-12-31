"""知识库能力面的响应模型。"""

from pydantic import BaseModel, Field


class IndexCapabilityOut(BaseModel):
    """检索索引组成与当前可用状态（ADR-0045）。"""

    vector: str  # 向量索引后端名称
    keyword: str  # 关键词索引后端名称
    reason: str = ""  # 异常原因，正常时为空串


class ParsingCapabilityOut(BaseModel):
    """文档解析后端列表与当前可用状态（ADR-0043）。"""

    local_backends: list[str] = Field(default_factory=list)
    external_backends: list[str] = Field(default_factory=list)
    reason: str = ""  # 外部解析缺席原因，可用时为空串


class RerankCapabilityOut(BaseModel):
    """重排能力启用状态与当前模型信息（ADR-0042）。"""

    is_enabled: bool
    model: str = ""  # 当前重排模型名，未启用时为空串
    reason: str = ""  # 未启用或异常原因，正常时为空串


class CapabilityOut(BaseModel):
    """知识库能力面完整响应。"""

    has_base_metadata_editor: bool = Field(
        default=True, alias="supports_base_metadata"
    )
    is_embedding_enabled: bool
    is_model_enabled: bool
    is_asr_enabled: bool
    chat_max_active_live_cards: int = 0
    strategies: list[str] = Field(default_factory=list)
    ready_strategies: list[str] = Field(default_factory=list)
    source_kinds: list[str] = Field(default_factory=list)
    accepted_suffixes: list[str] = Field(default_factory=list)
    parsing: ParsingCapabilityOut
    index: IndexCapabilityOut
    rerank: RerankCapabilityOut
