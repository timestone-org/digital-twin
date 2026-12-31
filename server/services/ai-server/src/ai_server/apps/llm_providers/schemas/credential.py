"""订阅账号登录态及设备码登录流程的出入参模型。"""

import uuid

from pydantic import Field

from ai_server.apps.llm_providers.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)


class LlmCredentialOut(OutputModel):
    """供应商登录态响应模型。"""

    provider_id: uuid.UUID
    is_connected: bool  # 是否已登录
    account_label: str | None = None  # 账号标识掩码
    plan_label: str | None = None  # 订阅档位标识
    expires_at: Utc | None = None
    last_refresh_at: Utc | None = None
    last_error: str | None = None  # 最近一次续期失败原因


class LlmDeviceLoginStartOut(OutputModel):
    """设备码登录发起响应模型。"""

    ref: str  # 登录会话句柄
    user_code: str  # 用户校验码
    verification_uri: str
    interval_s: int  # 建议轮询间隔（秒）
    expires_in_s: int


class LlmDeviceLoginPollIn(InputModel):
    """设备码登录轮询请求模型。"""

    ref: str = Field(min_length=1, max_length=128)


class LlmDeviceLoginPollOut(OutputModel):
    """设备码登录轮询响应模型。"""

    is_done: bool
    interval_s: int  # 下次轮询间隔（秒）
    credential: LlmCredentialOut | None = None  # 完成后的登录态


class LlmCredentialTokenOut(OutputModel):
    """内部接口下发的短时访问令牌模型。"""

    access_token: str
    expires_at: Utc
    account_id: str | None = None  # 上游账号标识
    plan_type: str | None = None
