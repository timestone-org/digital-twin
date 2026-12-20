"""模型供应商管理与探测接口的入参与出参模型。"""

import uuid
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    Field,
    SecretStr,
    WithJsonSchema,
    model_validator,
)

from ai_server.apps.llm_providers.enums import (
    MODEL_KIND_ASR,
    MODEL_KIND_EMBEDDING,
    MODEL_KIND_PARSER,
    MODEL_KINDS,
    PROVIDER_KIND_CODES,
    PROVIDER_KIND_OPENAI_COMPAT,
    provider_kind_of,
)
from ai_server.apps.llm_providers.rules import (
    endpoint_mismatch,
    shape_mismatch,
)
from ai_server.apps.llm_providers.schemas.common import (
    BaseUrl,
    InputModel,
    ModelName,
    Notes,
    OutputModel,
    ProviderName,
    Utc,
)

MAX_MODELS_PER_PROVIDER = 64  # 单供应商允许登记的模型数量上限


def _known_kind(value: str) -> str:
    """校验模型种类是否已登记。Args: value。"""
    if value not in MODEL_KINDS:
        raise ValueError(f"未登记的模型种类：{value}")
    return value


# 模型种类枚举字段类型
ModelKind = Annotated[
    str,
    AfterValidator(_known_kind),
    WithJsonSchema({"type": "string", "enum": list(MODEL_KINDS)}),
]


def _known_provider_kind(value: str) -> str:
    """校验供应商接入形态是否已登记。Args: value。"""
    if value not in PROVIDER_KIND_CODES:
        raise ValueError(f"未登记的供应商形态：{value}")
    return value


ProviderKind = Annotated[
    str,
    AfterValidator(_known_provider_kind),
    WithJsonSchema({"type": "string", "enum": list(PROVIDER_KIND_CODES)}),
]


KnowledgeEffort = Literal["low", "medium", "high"]


class LlmModelIn(InputModel):
    """一路供应商上登记的一个模型。"""

    name: ModelName
    kind: ModelKind
    knowledge_reasoning_effort: KnowledgeEffort | None = None
    has_vision: bool = False
    dimensions: int | None = Field(
        default=None, gt=0, le=65_536
    )  # 嵌入模型向量维数

    @model_validator(mode="after")
    def _embedding_needs_dimensions(self) -> "LlmModelIn":
        """校验模型属性与模型种类的匹配关系。"""
        if self.knowledge_reasoning_effort is not None and self.kind != "chat":
            raise ValueError("只有对话模型可设置知识库默认思考强度")
        if self.kind == MODEL_KIND_PARSER and (
            self.name != "pipeline" or self.has_vision
        ):
            raise ValueError("MinerU 文档解析使用 pipeline")
        if self.kind == MODEL_KIND_ASR and (
            self.name != "2pass" or self.has_vision
        ):
            raise ValueError("FunASR 语音识别使用 2pass")
        if self.kind == MODEL_KIND_EMBEDDING and self.dimensions is None:
            raise ValueError("嵌入模型必须填向量维数")
        if self.kind != MODEL_KIND_EMBEDDING and self.dimensions is not None:
            raise ValueError("只有嵌入模型才有向量维数")
        return self


def _unique_names(models: list[LlmModelIn]) -> list[LlmModelIn]:
    """校验同一供应商下的模型名不重复。Args: models。"""
    names = [one.name for one in models]
    if len(names) != len(set(names)):
        raise ValueError("模型名在同一路供应商上不许重复")
    return models


Models = Annotated[
    list[LlmModelIn],
    Field(max_length=MAX_MODELS_PER_PROVIDER),
    AfterValidator(_unique_names),
]
ExtraBody = dict[str, Any] | None  # 透传给端点的额外请求体
ProviderOptions = dict[str, Any] | None  # 供应商形态专属配置


class LlmProviderIn(InputModel):
    """新建供应商的请求体。"""

    name: ProviderName
    kind: ProviderKind = PROVIDER_KIND_OPENAI_COMPAT  # 默认端点兼容形态
    base_url: BaseUrl | None = None
    api_key: SecretStr | None = Field(
        default=None, min_length=1, max_length=512
    )
    is_enabled: bool = True
    extra_body: ExtraBody = None
    options: ProviderOptions = None
    models: Models = Field(default_factory=list[LlmModelIn])
    notes: Notes = ""

    @model_validator(mode="after")
    def _fields_match_the_kind(self) -> "LlmProviderIn":
        """校验字段组合是否符合供应商接入形态。"""
        spec = provider_kind_of(self.kind)
        if spec is None:  # pragma: no cover  # 形态码已由 ProviderKind 校验
            raise ValueError("未登记的供应商形态")
        rejected = shape_mismatch(
            spec,
            base_url=self.base_url,
            has_api_key=self.api_key is not None,
            model_kinds=[one.kind for one in self.models],
            options=self.options,
            models=self.models,
        )
        if rejected is not None:
            raise ValueError(rejected)
        return self


class LlmProviderUpdateIn(InputModel):
    """更新供应商的请求体，仅修改传入字段。"""

    name: ProviderName | None = None
    base_url: BaseUrl | None = None
    api_key: SecretStr | None = Field(
        default=None, min_length=1, max_length=512
    )
    is_enabled: bool | None = None
    extra_body: ExtraBody | None = None  # 传入 null 清空，缺省保持不变
    options: ProviderOptions | None = None
    models: Models | None = None
    notes: Notes | None = None


class LlmProviderPresetOut(OutputModel):
    """供应商快捷预设选项。"""

    code: str
    label: str
    base_url: str


class LlmRerankDialectOut(OutputModel):
    """重排接口协议方言选项。"""

    code: str
    label: str
    description: str


class LlmProviderKindOut(OutputModel):
    """供应商接入形态定义响应模型。"""

    code: str
    label: str
    description: str
    is_endpoint_required: bool
    is_login_required: bool
    model_kinds: list[str]
    consumers: list[str]
    efforts: list[str]
    rerank_dialects: list[LlmRerankDialectOut]  # 可选重排协议，首项为默认
    presets: list[LlmProviderPresetOut]


class LlmProbeIn(InputModel):
    """供应商端点探测请求体。"""

    kind: ProviderKind = PROVIDER_KIND_OPENAI_COMPAT

    base_url: BaseUrl
    api_key: SecretStr | None = Field(
        default=None, min_length=1, max_length=512
    )

    @model_validator(mode="after")
    def _endpoint_matches_kind(self) -> "LlmProbeIn":
        """校验探测参数是否符合供应商接入形态。"""
        spec = provider_kind_of(self.kind)
        if spec is None:  # pragma: no cover  # 形态码已由 ProviderKind 校验
            raise ValueError("未登记的供应商形态")
        rejected = endpoint_mismatch(
            spec, base_url=self.base_url, has_api_key=self.api_key is not None
        )
        if rejected is not None:
            raise ValueError(rejected)
        return self


class LlmModelOut(OutputModel):
    """供应商模型响应模型。"""

    name: str
    kind: str
    has_vision: bool
    knowledge_reasoning_effort: KnowledgeEffort | None = None
    dimensions: int | None


class LlmProviderOut(OutputModel):
    """供应商响应模型，密钥仅返回脱敏尾号。"""

    id: uuid.UUID
    name: str
    kind: str
    base_url: str  # 无端点形态为空串
    api_key_hint: str  # 密钥脱敏尾号
    is_enabled: bool
    extra_body: dict[str, Any] | None
    options: dict[str, Any] | None
    models: list[LlmModelOut]
    notes: str
    assigned_purposes: list[str] = Field(
        default_factory=list[str]
    )  # 当前关联用途码
    updated_by: str | None
    created_at: Utc
    updated_at: Utc


class LlmProbeOut(OutputModel):
    """端点探测结果响应模型。"""

    is_ok: bool
    message: str  # 探测结果说明
    model_names: list[str] = Field(default_factory=list[str])  # 端点自报模型名


class LlmAssignmentIn(InputModel):
    """用途分配请求体。"""

    provider_id: uuid.UUID
    model_name: ModelName


class LlmPurposeOut(OutputModel):
    """模型用途及其当前分配响应模型。"""

    purpose: str
    label: str
    description: str
    kind: str
    consumer: str
    is_vision_required: bool
    has_env_default: bool  # 未分配时是否存在默认配置
    provider_id: uuid.UUID | None
    provider_name: str | None
    model_name: str | None
    updated_at: Utc | None
