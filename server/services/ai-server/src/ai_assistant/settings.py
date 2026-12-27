"""AI 服务助手模块配置定义与校验。"""

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Self, cast

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import SettingsConfigDict

from ai_assistant.mcp_settings import parse_write_policies
from lib.config import (
    HttpAppSettings,
    RedisSettings,
    RelationalDbSettings,
    VectorDbSettings,
)
from llmcore import ChatEndpoint, EmbeddingEndpoint

SERVICE_NAME = "ai-server"  # 服务名称
API_PREFIX = "/api/v1/assistant"  # 对外 API 路径前缀
INTERNAL_PREFIX = "/internal/v1/assistant"  # 内部 API 路径前缀
DB_SCHEMA = "assistant"  # 数据库 schema 名称
HTTP_PORT = 8009  # 服务监听端口

MAX_STEPS_PER_TURN = 24  # 单回合最大执行步数
MAX_HISTORY_MESSAGES = 40  # 单次对话历史消息上限
HISTORY_DROP_STEP = 10  # 历史超限后单次裁剪条数
MAX_TOOL_RESULT_CHARS = 20_000  # 单次工具输出字符上限
MAX_IMAGE_CHARS = 4_000_000  # 单张截图编码字符上限
REASONING_EFFORTS = ("low", "medium", "high", "xhigh")  # 合法推理档位集合


def _parsed_object(given: str) -> dict[str, Any] | None:
    """将 JSON 字符串解析为字典对象，无效或为空时返回 None。

    Args: given。
    """
    text = given.strip()
    if not text:
        return None
    try:
        body: object = json.loads(text)
    except ValueError:
        return None
    if not isinstance(body, dict):
        return None
    return cast("dict[str, Any]", body)


def _parsed_list(given: str) -> list[object] | None:
    """将 JSON 字符串解析为列表，无效或为空时返回 None。

    Args: given。
    """
    text = given.strip()
    if not text:
        return None
    try:
        body: object = json.loads(text)
    except ValueError:
        return None
    return cast("list[object]", body) if isinstance(body, list) else None


def _parsed_names(given: str) -> list[str] | None:
    """将 JSON 字符串解析为字符串列表，空串返回空列表，无效返回 None。

    Args: given。
    """
    if not given.strip():
        return []
    rows = _parsed_list(given)
    if rows is None or not all(isinstance(one, str) for one in rows):
        return None
    return [one for one in rows if isinstance(one, str)]


@lru_cache(maxsize=16)
def _cached_write_names(raw: str) -> frozenset[str]:
    """解析并缓存允许执行的 MCP 写操作名称集合。

    Args: raw。
    """
    return frozenset(_parsed_names(raw) or ())


def _parsed_servers(given: str) -> list[dict[str, Any]]:
    """解析 HTTP MCP 服务配置列表，任一项无效则返回空列表。

    Args: given。
    """
    rows = _parsed_list(given)
    if rows is None:
        return []
    found: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            return []
        entry = cast("dict[str, Any]", row)
        name, url = entry.get("name"), entry.get("url")
        if not isinstance(name, str) or not name:
            return []
        if not isinstance(url, str) or not url.startswith(
            ("http://", "https://")
        ):
            return []
        found.append(entry)
    return found


def _has_secret(given: SecretStr | None) -> bool:
    """判断密钥是否已配置且非空白。

    Args: given。
    """
    return given is not None and given.get_secret_value().strip() != ""


class MigrationSettings(RelationalDbSettings):
    """数据库迁移专用配置。"""

    model_config = SettingsConfigDict(
        env_prefix="ASSISTANT_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    db_schema: str = DB_SCHEMA


class Settings(
    HttpAppSettings, RelationalDbSettings, VectorDbSettings, RedisSettings
):
    """AI 助手模块运行时配置。"""

    skills_directory: Path | None = None
    skills_routes_file: Path | None = None

    @field_validator("skills_directory", "skills_routes_file", mode="before")
    @classmethod
    def empty_skill_path(cls, given: object) -> object:
        """将空字符串技能路径归一化为 None。Args: given。"""
        return None if given == "" else given

    model_config = SettingsConfigDict(
        env_prefix="ASSISTANT_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    app_name: str = SERVICE_NAME
    app_http_port: int = HTTP_PORT
    db_schema: str = DB_SCHEMA
    vector_schema: str = DB_SCHEMA

    def _requires_vector_store(self) -> bool:
        """默认允许沿用关系库字节列回退，不强制要求独立向量库。"""
        return False

    @model_validator(mode="after")
    def _validate_milvus_vector_endpoint(self) -> Self:
        """校验切换至非 pgvector 引擎时必须显式提供独立向量库连接参数。"""
        if (
            self.vector_engine != "pgvector"
            and not self.has_dedicated_vector_db()
        ):
            raise ValueError(
                f"向量数据库引擎为 {self.vector_engine} 时"
                "必须显式配置独立连接参数"
            )
        return self

    # 知识库服务基础地址，留空表示未启用知识库集成
    knowledge_base_url: str = ""
    # 知识库请求超时时间（秒）
    knowledge_timeout_s: float = 50.0

    # 边缘身份头签名密钥
    edge_signing_secret: SecretStr = Field(min_length=32)
    # 内部接口服务间鉴权密钥
    edge_service_key: SecretStr = Field(min_length=32)

    # 是否启用模型能力
    model_enabled: bool = False
    # 默认对话模型 OpenAI 兼容端点地址
    model_base_url: str = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    model_api_key: SecretStr | None = None
    # 默认对话与视觉模型名称
    model_chat: str = "qwen3.8-max"
    model_vision: str = "qwen3.8-max"
    # 历史摘要模型名称，留空时沿用对话模型
    summary_model: str = ""
    # 模型上下文窗口预算（token）
    model_context_tokens: int = Field(default=32_768, ge=1024)
    vision_context_tokens: int = Field(default=0, ge=0)

    # 视觉模型独立端点与密钥配置
    vision_base_url: str = ""
    vision_api_key: SecretStr | None = None
    # 视觉模型名称，留空时沿用 model_vision
    vision_model: str = ""
    # 视觉请求超时时间（秒），为空时沿用 model_timeout_s
    vision_timeout_s: float | None = Field(default=None, gt=0)
    vision_extra_body: str = ""
    # 向量嵌入端点与密钥配置，留空表示未启用嵌入
    embedding_base_url: str = ""
    embedding_api_key: SecretStr | None = None
    # 嵌入模型名称，留空表示未接入嵌入
    embedding_model: str = ""
    # 嵌入向量维度
    embedding_dimensions: int = Field(default=1536, gt=0)
    embedding_timeout_s: float | None = Field(default=None, gt=0)
    # 是否启用模型流式响应
    model_stream_enabled: bool = True
    # 透传至模型端点的额外请求体 JSON 字符串
    model_extra_body: str = ""
    # 单次模型请求超时时间（秒）
    model_timeout_s: float = Field(default=120.0, gt=0)
    # 模型熔断阈值与恢复间隔（秒）
    model_breaker_failures: int = Field(default=5, ge=1)
    model_breaker_reset_s: float = Field(default=30.0, gt=0)

    # 订阅账号默认推理档位
    codex_reasoning_effort: str = "medium"

    # 平台服务内部地址与请求超时（秒）
    platform_base_url: str = "http://platform-server:8005"
    platform_timeout_s: float = Field(default=5.0, gt=0)
    # 模型目录刷新间隔（秒）
    llm_catalog_refresh_s: float = Field(default=10.0, gt=0)
    # 模型目录请求超时时间（秒）
    llm_catalog_timeout_s: float = Field(default=3.0, gt=0)
    # 获取订阅账号登录态超时时间（秒）
    llm_login_timeout_s: float = Field(default=15.0, gt=0)

    # 认证服务内部地址（用于委托身份续签）
    auth_base_url: str = "http://auth-server:8004"
    # 认证服务请求超时时间（秒）
    auth_timeout_s: float = Field(default=3.0, gt=0)

    # 外部 HTTP MCP 服务配置 JSON 列表
    mcp_servers: str = ""
    # 各 MCP 服务鉴权令牌 JSON 对象
    mcp_tokens: SecretStr | None = None
    # 允许执行的 MCP 写操作名称 JSON 列表
    mcp_write_allowed: str = ""
    mcp_write_policies: str = ""
    mcp_timeout_s: float = Field(default=10.0, gt=0)
    mcp_breaker_failures: int = Field(default=3, ge=1)
    mcp_breaker_reset_s: float = Field(default=60.0, gt=0)

    def extra_body(self) -> dict[str, Any] | None:
        """返回透传给模型端点的额外请求体字典。"""
        return _parsed_object(self.model_extra_body)

    def endpoint_of(self, kind: str) -> ChatEndpoint | None:
        """解析指定档位的对话模型端点，未启用或缺少密钥时返回 None。

        Args: kind（chat、vision 或 summary）。
        """
        key = self.model_api_key
        if not self.model_enabled or not _has_secret(key) or key is None:
            return None
        if kind != "vision":
            return ChatEndpoint(
                base_url=self.model_base_url,
                api_key=key,
                model=(
                    self.summary_model or self.model_chat
                    if kind == "summary"
                    else self.model_chat
                ),
                timeout_s=self.model_timeout_s,
                extra_body=self.extra_body(),
            )
        return ChatEndpoint(
            base_url=self.vision_base_url or self.model_base_url,
            api_key=(
                self.vision_api_key
                if _has_secret(self.vision_api_key)
                and self.vision_api_key is not None
                else key
            ),
            model=self.vision_model or self.model_vision,
            timeout_s=self.vision_timeout_s or self.model_timeout_s,
            extra_body=(
                _parsed_object(self.vision_extra_body) or self.extra_body()
            ),
        )

    def embedding_endpoint(self) -> EmbeddingEndpoint | None:
        """解析向量嵌入端点配置，配置不完整时返回 None。"""
        own = self.embedding_api_key
        resolved_key = own if _has_secret(own) else self.model_api_key
        base_url = self.embedding_base_url or self.model_base_url
        if (
            not self.embedding_model.strip()
            or not base_url.strip()
            or not _has_secret(resolved_key)
            or resolved_key is None
        ):
            return None
        return EmbeddingEndpoint(
            base_url=base_url,
            api_key=resolved_key,
            model=self.embedding_model,
            timeout_s=self.embedding_timeout_s or self.model_timeout_s,
            dimensions=self.embedding_dimensions,
        )

    @model_validator(mode="after")
    def _embedding_endpoint_needs_its_own_key(self) -> Self:
        """校验独立嵌入端点已配置专属密钥。"""
        endpoint = self.embedding_base_url.strip()
        if not endpoint or endpoint == self.model_base_url.strip():
            return self
        if not _has_secret(self.embedding_api_key):
            raise ValueError(
                "配了 ASSISTANT_EMBEDDING_BASE_URL（与对话档不同）时"
                "必须配 ASSISTANT_EMBEDDING_API_KEY"
            )
        return self

    @field_validator("vision_extra_body")
    @classmethod
    def _vision_extra_body_must_be_an_object(cls, given: str) -> str:
        """校验视觉额外请求体为合法 JSON 对象。

        Args: given。
        """
        if given.strip() and _parsed_object(given) is None:
            raise ValueError("ASSISTANT_VISION_EXTRA_BODY 必须是一段 JSON 对象")
        return given

    @model_validator(mode="after")
    def _vision_endpoint_needs_its_own_key(self) -> Self:
        """校验独立视觉端点已配置专属密钥。"""
        endpoint = self.vision_base_url.strip()
        if not endpoint or endpoint == self.model_base_url.strip():
            return self
        if not _has_secret(self.vision_api_key):
            raise ValueError(
                "配了 ASSISTANT_VISION_BASE_URL（与对话档不同）时"
                "必须配 ASSISTANT_VISION_API_KEY"
            )
        return self

    def mcp_server_list(self) -> tuple[dict[str, Any], ...]:
        """返回已配置的 MCP 服务列表。"""
        return tuple(_parsed_servers(self.mcp_servers))

    def mcp_token_map(self) -> dict[str, str]:
        """返回 MCP 服务名到鉴权令牌的映射。"""
        if not _has_secret(self.mcp_tokens) or self.mcp_tokens is None:
            return {}
        parsed = _parsed_object(self.mcp_tokens.get_secret_value())
        if parsed is None:
            return {}
        return {
            str(key): str(value)
            for key, value in parsed.items()
            if isinstance(value, str) and value
        }

    def mcp_write_names(self) -> frozenset[str]:
        """返回允许执行的 MCP 写操作名称集合。"""
        return _cached_write_names(self.mcp_write_allowed)

    @field_validator("mcp_servers")
    @classmethod
    def _mcp_servers_must_be_a_list(cls, given: str) -> str:
        """校验 MCP 服务配置为合法 HTTP 服务列表 JSON。

        Args: given。
        """
        if given.strip() and not _parsed_servers(given):
            raise ValueError(
                "ASSISTANT_MCP_SERVERS 必须是一段 JSON 列表，"
                "逐项含 name 与 url（url 只收 http/https）"
            )
        return given

    @field_validator("mcp_write_allowed")
    @classmethod
    def _mcp_write_allowed_must_be_a_list(cls, given: str) -> str:
        """校验 MCP 写操作白名单为 JSON 字符串列表。

        Args: given。
        """
        if given.strip() and _parsed_names(given) is None:
            raise ValueError(
                "ASSISTANT_MCP_WRITE_ALLOWED 必须是一段 JSON 字符串列表"
            )
        return given

    @field_validator("mcp_write_policies")
    @classmethod
    def _mcp_write_policies_must_be_known(cls, given: str) -> str:
        """校验 MCP 写策略动作名称均已定义。

        Args: given。
        """
        parse_write_policies(given)
        return given

    @model_validator(mode="after")
    def _mcp_auth_is_complete(self) -> Self:
        """校验需要鉴权的 MCP 服务均已配置令牌。"""
        tokens = self.mcp_token_map()
        missing = [
            str(one.get("name"))
            for one in self.mcp_server_list()
            if one.get("is_auth_required")
            and not tokens.get(str(one.get("name")))
        ]
        if missing:
            raise ValueError(
                f"这几路 MCP 要鉴权却没在 ASSISTANT_MCP_TOKENS 里配令牌："
                f"{'、'.join(missing)}"
            )
        return self

    @field_validator("model_extra_body")
    @classmethod
    def _extra_body_must_be_an_object(cls, given: str) -> str:
        """校验对话额外请求体为合法 JSON 对象。

        Args: given。
        """
        if given.strip() and _parsed_object(given) is None:
            raise ValueError("ASSISTANT_MODEL_EXTRA_BODY 必须是一段 JSON 对象")
        return given

    @model_validator(mode="after")
    def _model_key_required_when_enabled(self) -> Self:
        """校验启用模型时已配置非空 API 密钥。"""
        if self.model_enabled and not _has_secret(self.model_api_key):
            raise ValueError(
                "ASSISTANT_MODEL_ENABLED 为真时必须配 ASSISTANT_MODEL_API_KEY"
            )
        return self

    @field_validator("codex_reasoning_effort")
    @classmethod
    def _effort_must_be_known(cls, given: str) -> str:
        """校验默认推理档位属于允许集合。

        Args: given。
        """
        if given not in REASONING_EFFORTS:
            allowed = "/".join(REASONING_EFFORTS)
            raise ValueError(
                f"ASSISTANT_CODEX_REASONING_EFFORT 只能是 {allowed}"
            )
        return given
