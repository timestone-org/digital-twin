"""定义模型目录数据结构、端点解析与内容摘要计算能力（ADR-0039）。"""

import hashlib
import json
from dataclasses import asdict, dataclass
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from llmcore.endpoints import ChatEndpoint, EmbeddingEndpoint, RerankEndpoint

MODEL_KIND_CHAT = "chat"  # 对话模型种类
MODEL_KIND_EMBEDDING = "embedding"  # 嵌入模型种类
MODEL_KIND_RERANK = "rerank"  # 重排模型种类
MODEL_KIND_PARSER = "parser"  # 解析模型种类
MODEL_KIND_ASR = "asr"  # 语音识别模型种类
MODEL_SPEC_KINDS: tuple[str, ...] = (  # 支持的模型种类集合
    MODEL_KIND_CHAT,
    MODEL_KIND_EMBEDDING,
    MODEL_KIND_RERANK,
    MODEL_KIND_PARSER,
    MODEL_KIND_ASR,
)

OPTION_RERANK_DIALECT = "rerank_dialect"  # 重排方言配置键
OPTION_MRL_SOURCE_DIMENSIONS = "mrl_source_dimensions"  # 降维源维数配置键

PROVIDER_KIND_OPENAI_COMPAT = "openai_compat"  # OpenAI 兼容接入形态
PROVIDER_KIND_MINERU = "mineru"  # MinerU 接入形态
PROVIDER_KIND_FUNASR = "funasr"  # FunASR 接入形态
PROVIDER_KIND_CODEX_OAUTH = "codex_oauth"  # 订阅账号 OAuth 接入形态


class CatalogMalformed(ValueError):
    """表示模型目录报文格式不合法的异常。"""


@dataclass(frozen=True)
class ModelSpec:
    """描述单个供应商下登记的模型规格。"""

    name: str
    kind: str
    has_vision: bool = False
    # 嵌入模型的向量维数
    dimensions: int | None = None
    knowledge_reasoning_effort: str | None = None


@dataclass(frozen=True)
class ProviderSpec:
    """描述单个供应商的接入形态、凭据与已登记模型集合。"""

    id: str
    name: str
    # 接入形态标识
    kind: str
    base_url: str
    api_key: SecretStr
    is_enabled: bool
    models: tuple[ModelSpec, ...]
    # 附加请求体参数
    extra_body: dict[str, Any] | None = None
    # 形态专属透传配置
    options: dict[str, Any] | None = None

    @property
    def is_endpoint_based(self) -> bool:
        """判断该供应商是否提供 OpenAI 兼容 HTTP 端点。"""
        return self.kind == PROVIDER_KIND_OPENAI_COMPAT

    def model_named(self, name: str) -> ModelSpec | None:
        """按名称查找已登记模型；未找到返回 None。

        Args: name。
        """
        return next((one for one in self.models if one.name == name), None)

    def models_of(self, kind: str) -> tuple[ModelSpec, ...]:
        """返回该供应商下属于指定种类的模型列表。

        Args: kind。
        """
        return tuple(one for one in self.models if one.kind == kind)

    @property
    def rerank_dialect(self) -> str:
        """返回该供应商配置的重排方言标识；未配置时返回空串。"""
        found = (self.options or {}).get(OPTION_RERANK_DIALECT)
        return found if isinstance(found, str) else ""


@dataclass(frozen=True)
class Assignment:
    """描述单个用途绑定的供应商与模型。"""

    purpose: str
    provider_id: str
    model_name: str


@dataclass(frozen=True)
class Resolved:
    """描述用途解析后的供应商与模型组合。"""

    provider: ProviderSpec
    model: ModelSpec


@dataclass(frozen=True)
class ModelCatalog:
    """描述完整模型目录并提供按用途查询与端点解析能力。"""

    providers: tuple[ProviderSpec, ...]
    assignments: tuple[Assignment, ...]
    version: str = ""

    @property
    def is_empty(self) -> bool:
        """判断目录中是否未包含任何供应商。"""
        return not self.providers

    def provider(self, provider_id: str) -> ProviderSpec | None:
        """按标识查找供应商（含已停用）；未找到返回 None。

        Args: provider_id。
        """
        return next(
            (one for one in self.providers if one.id == provider_id), None
        )

    def enabled_providers(self) -> tuple[ProviderSpec, ...]:
        """按目录顺序返回所有已启用的供应商。"""
        return tuple(one for one in self.providers if one.is_enabled)

    def assigned(self, purpose: str) -> Assignment | None:
        """查询指定用途的当前分配记录；未配置返回 None。

        Args: purpose。
        """
        return next(
            (one for one in self.assignments if one.purpose == purpose), None
        )

    def resolve(self, purpose: str) -> Resolved | None:
        """解析指定用途当前可用的供应商与模型；不可用时返回 None。

        Args: purpose。
        """
        assigned = self.assigned(purpose)
        if assigned is None:
            return None
        provider = self.provider(assigned.provider_id)
        if provider is None or not provider.is_enabled:
            return None
        model = provider.model_named(assigned.model_name)
        if model is None:
            return None
        return Resolved(provider=provider, model=model)

    def endpoint_on(
        self, provider: ProviderSpec, model: ModelSpec, *, timeout_s: float
    ) -> ChatEndpoint | None:
        """为指定供应商与模型构造对话端点；不适用时返回 None。

        Args: provider, model, timeout_s。
        """
        if not provider.is_endpoint_based or model.kind != MODEL_KIND_CHAT:
            return None
        return ChatEndpoint(
            base_url=provider.base_url,
            api_key=provider.api_key,
            model=model.name,
            timeout_s=timeout_s,
            extra_body=provider.extra_body,
        )

    def chat_endpoint(
        self, purpose: str, *, timeout_s: float
    ) -> ChatEndpoint | None:
        """解析指定用途的对话端点；不可用或不匹配时返回 None。

        Args: purpose, timeout_s。
        """
        found = self.resolve(purpose)
        if found is None:
            return None
        return self.endpoint_on(
            found.provider, found.model, timeout_s=timeout_s
        )

    def embedding_endpoint(
        self, purpose: str, *, timeout_s: float
    ) -> EmbeddingEndpoint | None:
        """解析指定用途的嵌入端点；不可用或不匹配时返回 None。

        Args: purpose, timeout_s。
        """
        found = self.resolve(purpose)
        if found is None:
            return None
        return self.embedding_on(
            found.provider, found.model, timeout_s=timeout_s
        )

    @staticmethod
    def embedding_on(
        provider: ProviderSpec, model: ModelSpec, *, timeout_s: float
    ) -> EmbeddingEndpoint | None:
        """为指定供应商与模型构造嵌入端点；不适用时返回 None。

        Args: provider, model, timeout_s。
        """
        if not provider.is_enabled or model.kind != MODEL_KIND_EMBEDDING:
            return None
        if not provider.is_endpoint_based:
            return None
        if model.dimensions is None:
            return None
        source: object = (provider.options or {}).get(
            OPTION_MRL_SOURCE_DIMENSIONS
        )
        if source is not None and (
            not isinstance(source, int) or source <= model.dimensions
        ):
            return None
        return EmbeddingEndpoint(
            base_url=provider.base_url,
            api_key=provider.api_key,
            model=model.name,
            timeout_s=timeout_s,
            dimensions=model.dimensions,
            source_dimensions=source,
        )

    def rerank_endpoint(
        self, purpose: str, *, timeout_s: float
    ) -> RerankEndpoint | None:
        """解析指定用途的重排端点；不可用或不匹配时返回 None。

        Args: purpose, timeout_s。
        """
        found = self.resolve(purpose)
        if found is None or found.model.kind != MODEL_KIND_RERANK:
            return None
        if not found.provider.is_endpoint_based:
            return None
        return RerankEndpoint(
            base_url=found.provider.base_url,
            api_key=found.provider.api_key,
            model=found.model.name,
            timeout_s=timeout_s,
            dialect=found.provider.rerank_dialect,
        )

    @classmethod
    def from_wire(cls, body: object) -> "ModelCatalog":
        """将接口响应反序列化为模型目录；格式不合法时抛 CatalogMalformed。

        Args: body。
        """
        try:
            wire = _CatalogWire.model_validate(body)
        except ValidationError as error:
            raise CatalogMalformed("模型目录不成形") from error
        return cls(
            providers=tuple(_provider_of(one) for one in wire.providers),
            assignments=tuple(
                Assignment(
                    purpose=one.purpose,
                    provider_id=one.provider_id,
                    model_name=one.model_name,
                )
                for one in wire.assignments
            ),
            version=wire.version,
        )


EMPTY_CATALOG = ModelCatalog(providers=(), assignments=())  # 空模型目录


def catalog_version(
    providers: tuple[ProviderSpec, ...], assignments: tuple[Assignment, ...]
) -> str:
    """计算模型目录配置的内容摘要（不含密钥）。

    Args: providers, assignments。
    """
    body = {
        "providers": [
            {
                "id": one.id,
                "name": one.name,
                "kind": one.kind,
                "base_url": one.base_url,
                "is_enabled": one.is_enabled,
                "extra_body": one.extra_body,
                "options": one.options,
                "models": [asdict(model) for model in one.models],
            }
            for one in providers
        ],
        "assignments": [
            {
                "purpose": one.purpose,
                "provider_id": one.provider_id,
                "model_name": one.model_name,
            }
            for one in assignments
        ],
    }
    compact = json.dumps(body, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(compact.encode("utf-8")).hexdigest()[:16]


class _ModelWire(BaseModel):
    """描述目录报文中单个模型的校验结构。"""

    model_config = ConfigDict(extra="ignore")

    name: str = Field(min_length=1)
    kind: str = Field(min_length=1)
    has_vision: bool = False
    dimensions: int | None = None
    knowledge_reasoning_effort: str | None = None


class _ProviderWire(BaseModel):
    """描述目录报文中单个供应商的校验结构。"""

    model_config = ConfigDict(extra="ignore")

    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    # 缺省为 OpenAI 兼容接入形态
    kind: str = PROVIDER_KIND_OPENAI_COMPAT
    # 无端点或密钥时为空串
    base_url: str = ""
    api_key: str = ""
    is_enabled: bool = True
    extra_body: dict[str, Any] | None = None
    options: dict[str, Any] | None = None
    models: list[_ModelWire] = Field(default_factory=list[_ModelWire])


class _AssignmentWire(BaseModel):
    """描述目录报文中单条用途分配的校验结构。"""

    model_config = ConfigDict(extra="ignore")

    purpose: str = Field(min_length=1)
    provider_id: str = Field(min_length=1)
    model_name: str = Field(min_length=1)


class _CatalogWire(BaseModel):
    """描述目录接口响应体的校验结构。"""

    model_config = ConfigDict(extra="ignore")

    version: str = ""
    providers: list[_ProviderWire] = Field(default_factory=list[_ProviderWire])
    assignments: list[_AssignmentWire] = Field(
        default_factory=list[_AssignmentWire]
    )


def _provider_of(wire: _ProviderWire) -> ProviderSpec:
    """将供应商校验结构转换为 ProviderSpec。

    Args: wire。
    """
    return ProviderSpec(
        id=wire.id,
        name=wire.name,
        kind=wire.kind,
        base_url=wire.base_url,
        api_key=SecretStr(wire.api_key),
        is_enabled=wire.is_enabled,
        extra_body=wire.extra_body,
        options=wire.options,
        models=tuple(
            ModelSpec(
                name=one.name,
                kind=one.kind,
                has_vision=one.has_vision,
                dimensions=one.dimensions,
                knowledge_reasoning_effort=one.knowledge_reasoning_effort,
            )
            for one in wire.models
        ),
    )
