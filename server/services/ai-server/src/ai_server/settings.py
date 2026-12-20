"""定义 AI 服务的监听、运行角色与功能装配配置。"""

from typing import Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import SettingsConfigDict

from ai_server.catalog_settings import LLM_PROVIDER_SECRET_MIN_LENGTH
from lib.config import HttpAppSettings

API_PREFIX = "/api/v1/ai"  # AI 服务对外接口前缀


class Settings(HttpAppSettings):
    """定义 AI 服务的 HTTP 监听、角色与业务模块配置。"""

    model_config = SettingsConfigDict(env_prefix="AI_")

    app_name: str = "ai-server"
    app_role: str = "api"
    app_http_port: int = Field(default=8009, ge=1, le=65535)
    app_drain_timeout_s: float = Field(default=20.0, gt=0, allow_inf_nan=False)
    assistant_enabled: bool = True
    knowledge_enabled: bool = True

    catalog_redis_db: int = Field(default=0, ge=0)
    # 模型供应商目录密钥加密键；留空表示未启用目录
    llm_provider_secret: SecretStr | None = None
    # 供应商端点探测超时预算（秒）
    llm_probe_timeout_s: float = Field(default=10.0, gt=0)

    @field_validator("llm_provider_secret")
    @classmethod
    def _llm_secret_long_enough(
        cls, given: SecretStr | None
    ) -> SecretStr | None:
        """校验目录加密密钥满足最小长度要求。

        Args: given。
        """
        if (
            given is not None
            and len(given.get_secret_value()) < LLM_PROVIDER_SECRET_MIN_LENGTH
        ):
            raise ValueError("AI_LLM_PROVIDER_SECRET 至少 32 个字符")
        return given

    @model_validator(mode="after")
    def _enabled_for_role(self) -> Self:
        """校验运行角色与启用模块的组合合法性。"""
        if self.app_role not in {"api", "worker"}:
            raise ValueError("AI_APP_ROLE 必须是 api 或 worker")
        if self.app_role == "worker" and not self.knowledge_enabled:
            raise ValueError("worker 角色需要启用 AI_KNOWLEDGE_ENABLED")
        if not (self.assistant_enabled or self.knowledge_enabled):
            raise ValueError("至少启用一个 AI 功能")
        return self
