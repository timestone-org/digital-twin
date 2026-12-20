"""定义实例管理相关的请求与响应模型。"""

import uuid
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from opcua_server.apps.instance.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

InstanceName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=64,
        pattern=r"^[A-Za-z][A-Za-z0-9_-]*$",
    ),
]
EndpointPath = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=128, pattern=r"^/.*$"
    ),
]
NamespaceUri = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
]
Description = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=255)
]

SecurityPolicy = Literal[
    "NoSecurity",
    "Basic256Sha256_Sign",
    "Basic256Sha256_SignAndEncrypt",
    "Aes128Sha256RsaOaep_Sign",
    "Aes128Sha256RsaOaep_SignAndEncrypt",
    "Aes256Sha256RsaPss_Sign",
    "Aes256Sha256RsaPss_SignAndEncrypt",
]


class CertificateOut(OutputModel):
    """表示可对外展示的实例证书信息。"""

    fingerprint: str | None = None
    subject: str | None = None
    expires_at: Utc | None = None
    is_download_supported: bool = True


class InstanceOut(OutputModel):
    """表示实例详情响应。"""

    id: uuid.UUID
    name: str
    description: str | None = None
    endpoint_path: str
    port: int
    namespace_uri: str
    security_policies: list[str]
    is_anonymous_allowed: bool
    is_autostart: bool
    desired_state: str
    is_running: bool
    has_pending_restart: bool
    pending_fields: list[str] = Field(default_factory=list[str])
    endpoint_url: str
    node_count: int
    session_count: int
    certificate: CertificateOut
    created_at: Utc
    updated_at: Utc


class InstanceCreateIn(InputModel):
    """表示创建实例的请求参数。"""

    name: InstanceName
    description: Description | None = None
    namespace_uri: NamespaceUri
    endpoint_path: EndpointPath = "/digitaltwin"
    security_policies: list[SecurityPolicy] = Field(min_length=1)
    is_anonymous_allowed: bool = False
    is_autostart: bool = False
    port: int | None = Field(default=None, ge=1, le=65535)


class InstanceUpdateIn(InputModel):
    """表示更新实例配置的请求参数。"""

    name: InstanceName | None = None
    description: Description | None = None
    namespace_uri: NamespaceUri | None = None
    endpoint_path: EndpointPath | None = None
    security_policies: list[SecurityPolicy] | None = Field(
        default=None, min_length=1
    )
    is_anonymous_allowed: bool | None = None
    is_autostart: bool | None = None


class InstanceActionOut(OutputModel):
    """表示实例启停操作的结果响应。"""

    id: uuid.UUID
    is_running: bool
    desired_state: str
    endpoint_url: str


class PortPoolOut(OutputModel):
    """表示可用端口池的占用概况。"""

    total: int
    used: int
    available: int
    max_instances: int
    instance_count: int
    free_ports: list[int]
