"""定义上位机会话、凭据与客户端信任证书的请求与响应模型。"""

import uuid
from typing import Annotated, Final

from pydantic import StringConstraints

from opcua_server.apps.instance.schemas.common import (
    InputModel,
    OutputModel,
    Trimmed,
    Utc,
)

MAX_USERNAME_LENGTH: Final[int] = 64  # 用户名最大长度
MAX_PASSWORD_LENGTH: Final[int] = 128  # 口令最大长度

Username = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=MAX_USERNAME_LENGTH,
        pattern=r"^[A-Za-z0-9._-]+$",
    ),
]
Password = Annotated[
    str, StringConstraints(min_length=12, max_length=MAX_PASSWORD_LENGTH)
]


class SessionOut(OutputModel):
    """表示一条在线的上位机会话信息。"""

    session_id: str
    peer: str
    username: str | None = None
    connected_at: Utc


class CredentialOut(OutputModel):
    """表示实例凭据摘要，不包含明文口令。"""

    id: uuid.UUID
    instance_id: uuid.UUID
    username: str
    created_at: Utc


class CredentialCreatedOut(OutputModel):
    """表示新建实例凭据的结果，仅此时返回一次明文口令。"""

    credential: CredentialOut
    password: str


class CredentialCreateIn(InputModel):
    """定义创建实例凭据的请求参数；未提供口令时自动生成。"""

    username: Username
    password: Password | None = None


class TrustedCertificateOut(OutputModel):
    """表示已登记的受信任客户端证书信息。"""

    id: uuid.UUID
    instance_id: uuid.UUID
    fingerprint: str
    subject: str
    expires_at: Utc | None = None
    created_at: Utc


class TrustedCertificateCreateIn(InputModel):
    """定义登记受信任客户端证书的请求参数，仅接受公钥。"""

    certificate_pem: Trimmed
