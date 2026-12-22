"""AI 服务知识库模块配置定义与校验。"""

from pathlib import Path
from typing import Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import SettingsConfigDict

from lib.config import (
    HttpAppSettings,
    RedisSettings,
    RelationalDbSettings,
    VectorDbSettings,
)
from lib.objectstore import ObjectStoreSettings
from llmcore import ChatEndpoint, EmbeddingEndpoint

SERVICE_NAME = "ai-server"  # 服务名称
# 对外 API 路径前缀
API_PREFIX = "/api/v1/knowledge"
INTERNAL_PREFIX = "/internal/v1/knowledge"  # 内部 API 路径前缀
DB_SCHEMA = "knowledge"  # 数据库 schema 名称
HTTP_PORT = 8009  # 服务监听端口

MAX_HISTORY_MESSAGES = 40  # 对话历史消息上限
HISTORY_DROP_STEP = 10  # 历史超限后单次裁剪条数

ROLE_API = "api"  # API 进程角色标识
ROLE_WORKER = "worker"  # 后台摄取进程角色标识

DEFAULT_EMBEDDING_DIMENSIONS = 1024  # 默认向量维度
WIDE_EMBEDDING_DIMENSIONS = 2048  # 宽向量布局维度

DEFAULT_EMBEDDING_MAX_INPUT_TOKENS = 512  # 嵌入模型默认最大输入 token
DEFAULT_CHUNK_MIN_TOKENS = 80  # 切块最小 token 数
DEFAULT_CHUNK_OVERLAP_CHARS = 120  # 相邻切块重叠字符数
MAX_RETRIEVAL_HITS = 50  # 单次检索最大返回条数
MAX_RAW_BYTES = 64 * 1024 * 1024  # 单份原始文件最大字节数
DEFAULT_INGEST_TIMEOUT_S = 60 * 60  # 文档摄取总超时时间（秒）
DEFAULT_EXTERNAL_PARSE_TIMEOUT_S = 30 * 60.0  # 外部文档解析总超时时间（秒）
DEFAULT_INGEST_CLAIM_IDLE_MS = 5 * 60 * 1000  # 任务认领空闲阈值（毫秒）


class MigrationSettings(RelationalDbSettings, VectorDbSettings):
    """数据库迁移专用配置。"""

    model_config = SettingsConfigDict(
        env_prefix="KNOWLEDGE_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    db_schema: str = DB_SCHEMA
    vector_schema: str = DB_SCHEMA
    # 迁移创建向量列使用的维度
    embedding_dimensions: int = DEFAULT_EMBEDDING_DIMENSIONS

    @field_validator("embedding_dimensions")
    @classmethod
    def legacy_embedding_dimensions(cls, value: int) -> int:
        """将宽向量维度折叠为默认迁移维度。Args: value。"""
        if value == WIDE_EMBEDDING_DIMENSIONS:
            return DEFAULT_EMBEDDING_DIMENSIONS
        return value


class Settings(
    HttpAppSettings,
    RelationalDbSettings,
    VectorDbSettings,
    RedisSettings,
    ObjectStoreSettings,
):
    """知识库模块运行时配置。"""

    model_config = SettingsConfigDict(
        env_prefix="KNOWLEDGE_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
    )

    skills_directory: Path | None = None

    @field_validator("skills_directory", mode="before")
    @classmethod
    def empty_skill_path(cls, given: object) -> object:
        """将空字符串技能路径归一化为 None。Args: given。"""
        return None if given == "" else given

    app_name: str = SERVICE_NAME
    app_http_port: int = HTTP_PORT
    db_schema: str = DB_SCHEMA
    vector_schema: str = DB_SCHEMA

    # 边缘身份头签名密钥
    edge_signing_secret: SecretStr = Field(min_length=32)
    # 内部接口服务间鉴权密钥
    edge_service_key: SecretStr = Field(min_length=32)

    # 上游平台服务地址与请求超时（秒）
    llm_base_url: str | None = None
    platform_base_url: str = "http://platform-server:8005"
    platform_timeout_s: float = 10.0
    # 模型目录刷新间隔（秒）与请求超时（秒）
    llm_catalog_refresh_s: float = Field(default=10.0, gt=0)
    llm_catalog_timeout_s: float = Field(default=3.0, gt=0)
    # 获取订阅账号登录态超时时间（秒）
    llm_login_timeout_s: float = Field(default=15.0, gt=0)

    # 默认嵌入模型配置
    embedding_enabled: bool = False
    embedding_base_url: str = ""
    embedding_api_key: SecretStr | None = None
    embedding_model: str = ""
    embedding_dimensions: int = DEFAULT_EMBEDDING_DIMENSIONS
    # 嵌入模型最大输入 token 数
    embedding_max_input_tokens: int = Field(
        default=DEFAULT_EMBEDDING_MAX_INPUT_TOKENS, gt=0
    )
    embedding_timeout_s: float = 30.0
    # 切块最小 token 数与重叠字符数
    chunk_min_tokens: int = Field(default=DEFAULT_CHUNK_MIN_TOKENS, ge=0)
    chunk_overlap_chars: int = Field(default=DEFAULT_CHUNK_OVERLAP_CHARS, ge=0)
    # 单次嵌入请求批大小
    embedding_batch_size: int = 16

    # 默认对话模型配置
    model_enabled: bool = False
    model_base_url: str = ""
    model_api_key: SecretStr | None = None
    model_chat: str = ""
    model_timeout_s: float = 120.0
    # 对话模型上下文窗口预算（token），0 表示不限制
    model_context_tokens: int = Field(default=0, ge=0)
    chat_max_active_live_cards: int = Field(default=0, ge=0, le=500)
    # 模型熔断阈值与恢复间隔（秒）
    model_breaker_failures: int = 5
    model_breaker_reset_s: float = 30.0

    # 重排请求超时时间（秒）
    rerank_timeout_s: float = Field(default=15.0, gt=0)

    # 摄取队列流名与消费组名
    ingest_stream: str = "knowledge:ingest"
    ingest_group: str = "knowledge-ingest-workers"
    # 摄取任务认领空闲阈值（毫秒）与总超时（秒）
    ingest_claim_idle_ms: int = DEFAULT_INGEST_CLAIM_IDLE_MS
    ingest_timeout_s: float = Field(default=DEFAULT_INGEST_TIMEOUT_S, gt=0)
    # 是否启用代次写入模式
    ingest_generation_write_enabled: bool = False
    ingest_block_ms: int = 5_000
    ingest_batch: int = 1
    # 单文档解析超时时间（秒）
    parse_timeout_s: float = 10 * 60
    # DOCX 预览派生开关、可执行名与超时（秒）
    office_preview_enabled: bool = False
    office_preview_command: str = "soffice"
    office_preview_timeout_s: float = Field(default=5 * 60, gt=0)
    # 外部文档解析服务 MinerU 配置
    mineru_enabled: bool = False
    mineru_base_url: str = ""
    mineru_api_key: SecretStr | None = None
    # OCR 语言标识
    mineru_lang: str = "ch"
    mineru_formula_enabled: bool = True
    mineru_table_enabled: bool = True

    # 外部文档解析总超时时间（秒）
    external_parse_timeout_s: float = Field(
        default=DEFAULT_EXTERNAL_PARSE_TIMEOUT_S, gt=0
    )

    # 默认语音识别服务配置
    asr_enabled: bool = False
    # 语音识别 WebSocket 地址
    asr_url: str = ""
    # 语音识别热词配置
    asr_hotwords: str = ""
    asr_connect_timeout_s: float = 5.0
    # 停止录音后等待终稿的超时时间（秒）
    asr_final_timeout_s: float = 5.0
    # 客户端空闲超时时间（秒）
    asr_idle_timeout_s: float = 30.0
    # 单次发言最大时长（秒）
    asr_max_utterance_s: float = 60.0
    # 结束收音前补充的静音时长（秒）
    asr_tail_silence_s: float = Field(default=3.0, gt=0)

    @model_validator(mode="after")
    def _embedding_needs_a_key_and_a_model(self) -> Self:
        """校验启用嵌入档时端点、模型与密钥配置完整。"""
        if not self.embedding_enabled:
            return self
        missing = [
            name
            for name, given in (
                ("KNOWLEDGE_EMBEDDING_BASE_URL", self.embedding_base_url),
                ("KNOWLEDGE_EMBEDDING_MODEL", self.embedding_model),
            )
            if not given.strip()
        ]
        if self.embedding_api_key is None:
            missing.append("KNOWLEDGE_EMBEDDING_API_KEY")
        if missing:
            raise ValueError(f"开了嵌入档就必须配：{'、'.join(missing)}")
        return self

    @model_validator(mode="after")
    def _model_needs_a_key_and_a_name(self) -> Self:
        """校验启用对话档时端点、模型与密钥配置完整。"""
        if not self.model_enabled:
            return self
        missing = [
            name
            for name, given in (
                ("KNOWLEDGE_MODEL_BASE_URL", self.model_base_url),
                ("KNOWLEDGE_MODEL_CHAT", self.model_chat),
            )
            if not given.strip()
        ]
        if self.model_api_key is None:
            missing.append("KNOWLEDGE_MODEL_API_KEY")
        if missing:
            raise ValueError(f"开了对话档就必须配：{'、'.join(missing)}")
        return self

    @model_validator(mode="after")
    def _asr_needs_a_ws_url(self) -> Self:
        """校验启用语音识别时已配置合法 WebSocket 地址。"""
        if not self.asr_enabled:
            return self
        url = self.asr_url.strip()
        if not url:
            raise ValueError("开了语音识别就必须配 KNOWLEDGE_ASR_URL")
        if not url.startswith(("ws://", "wss://")):
            raise ValueError("KNOWLEDGE_ASR_URL 必须以 ws:// 或 wss:// 开头")
        return self

    @field_validator("mineru_api_key")
    @classmethod
    def normalize_mineru_api_key(
        cls, given: SecretStr | None
    ) -> SecretStr | None:
        """将空白 MinerU 密钥归一化为 None。Args: given。"""
        if given is None:
            return None
        token = given.get_secret_value().strip()
        return SecretStr(token) if token else None

    @model_validator(mode="after")
    def _mineru_needs_an_address(self) -> Self:
        """校验启用 MinerU 时已配置合法 HTTP 地址。"""
        if not self.mineru_enabled:
            return self
        url = self.mineru_base_url.strip()
        if not url:
            raise ValueError("开了 MinerU 就必须配 KNOWLEDGE_MINERU_BASE_URL")
        if not url.startswith(("http://", "https://")):
            raise ValueError(
                "KNOWLEDGE_MINERU_BASE_URL 必须以 http:// 或 https:// 开头"
            )
        return self

    @model_validator(mode="after")
    def _office_preview_needs_a_command(self) -> Self:
        """校验启用文档预览派生时已配置非空命令。"""
        if (
            self.office_preview_enabled
            and not self.office_preview_command.strip()
        ):
            raise ValueError(
                "开了 DOCX 派生预览就必须配 KNOWLEDGE_OFFICE_PREVIEW_COMMAND"
            )
        return self

    @model_validator(mode="after")
    def _office_preview_fits_the_ingest_window(self) -> Self:
        """校验文档预览与解析超时之和小于摄取总超时。"""
        preview_s = (
            self.office_preview_timeout_s if self.office_preview_enabled else 0
        )
        if preview_s + self.parse_timeout_s >= self.ingest_timeout_s:
            raise ValueError(
                "KNOWLEDGE_INGEST_TIMEOUT_S 必须大于 DOCX 预览与解析的总预算"
            )
        return self

    def embedding_endpoint(self) -> EmbeddingEndpoint | None:
        """返回默认嵌入端点配置，未启用时返回 None。"""
        key = self.embedding_api_key
        if not self.embedding_enabled or key is None:
            return None
        return EmbeddingEndpoint(
            base_url=self.embedding_base_url,
            api_key=key,
            model=self.embedding_model,
            timeout_s=self.embedding_timeout_s,
            dimensions=self.embedding_dimensions,
        )

    def chat_endpoint(self) -> ChatEndpoint | None:
        """返回默认对话端点配置，未启用时返回 None。"""
        key = self.model_api_key
        if not self.model_enabled or key is None:
            return None
        return ChatEndpoint(
            base_url=self.model_base_url,
            api_key=key,
            model=self.model_chat,
            timeout_s=self.model_timeout_s,
        )

    @property
    def is_worker(self) -> bool:
        """判断当前进程角色是否为 worker。"""
        return self.app_role == ROLE_WORKER
