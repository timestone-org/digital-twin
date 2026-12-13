"""AI 服务进程与功能装配配置。"""

from typing import Self

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import SettingsConfigDict

from ai_server.catalog_settings import LLM_PROVIDER_SECRET_MIN_LENGTH
from lib.config import HttpAppSettings

API_PREFIX = "/api/v1/ai"


class Settings(HttpAppSettings):
    """HTTP 监听、运行角色与启用的业务模块。"""

    model_config = SettingsConfigDict(env_prefix="AI_")

    app_name: str = "ai-server"
    app_role: str = "api"
    app_http_port: int = Field(default=8009, ge=1, le=65535)
    app_drain_timeout_s: float = Field(default=20.0, gt=0, allow_inf_nan=False)
    assistant_enabled: bool = True
    knowledge_enabled: bool = True

    catalog_redis_db: int = Field(default=0, ge=0)
    # 模型供应商目录（ADR-0041）：供应商密钥的加密密钥（Fernet 密钥由它派生）。
    # ⚠ 密钥类无默认值。留空即本部署**没开目录**：对外端点回 503、内部目录回空，
    # 助手与知识库退回各自环境变量配的那一档——不是启动失败，这套环境就没接。
    # 换钥后旧密文解不开：那一路整路不下发并响亮记日志，界面上重填密钥即恢复
    llm_provider_secret: SecretStr | None = None
    # 探一次端点通不通的预算。⚠ 必须小于浏览器那侧的请求预算（web 的
    # `REQUEST_TIMEOUT_MS`），否则界面先放弃、这边还在等一个慢端点
    llm_probe_timeout_s: float = Field(default=10.0, gt=0)

    @field_validator("llm_provider_secret")
    @classmethod
    def _llm_secret_long_enough(
        cls, given: SecretStr | None
    ) -> SecretStr | None:
        """配了就得够长：短钥派生出的密文钥等于没加密。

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
        if self.app_role not in {"api", "worker"}:
            raise ValueError("AI_APP_ROLE 必须是 api 或 worker")
        if self.app_role == "worker" and not self.knowledge_enabled:
            raise ValueError("worker 角色需要启用 AI_KNOWLEDGE_ENABLED")
        if not (self.assistant_enabled or self.knowledge_enabled):
            raise ValueError("至少启用一个 AI 功能")
        return self
