"""OPC UA 服务端证书发现与采集器公钥证书的命令契约。"""

from typing import Self
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    field_validator,
    model_validator,
)

CERTIFICATE_DER_OPTION = "server_certificate_der"  # 服务端证书 DER 选项键名
MAX_CERTIFICATE_DER_BYTES = 16 * 1024  # 证书 DER 最大字节数
# 证书 Base64 最大字符数
MAX_CERTIFICATE_BASE64_CHARS = ((MAX_CERTIFICATE_DER_BYTES + 2) // 3) * 4
MAX_ENDPOINT_LENGTH = 512  # OPC UA 端点最大字符长度


class CertificateDiscoveryIn(BaseModel):
    """操作员希望核验的 OPC UA Endpoint。"""

    model_config = ConfigDict(extra="forbid")

    endpoint: str = Field(min_length=1, max_length=MAX_ENDPOINT_LENGTH)

    @field_validator("endpoint")
    @classmethod
    def validate_endpoint(cls, value: str) -> str:
        """校验 OPC UA 端点格式并归一化输出。

        Args: value。
        """
        endpoint = urlsplit(value.strip())
        port = endpoint.port
        if (
            endpoint.scheme != "opc.tcp"
            or not endpoint.hostname
            or not port
            or endpoint.username is not None
            or endpoint.fragment
            or endpoint.query
            or any(
                char.isspace() or not char.isprintable()
                for char in value.strip()
            )
        ):
            raise ValueError(
                "请填写含端口且无账户、查询和片段的 opc.tcp Endpoint"
            )
        return endpoint.geturl()


class CertificateDiscoveryOut(BaseModel):
    """端点公开叶证书及待操作员确认的指纹。"""

    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    certificate_der: str = Field(
        min_length=1, max_length=MAX_CERTIFICATE_BASE64_CHARS
    )
    application_uri: str = Field(min_length=1, max_length=MAX_ENDPOINT_LENGTH)


class ClientCertificateIssue(BaseModel):
    """显式创建或按已确认指纹更换当前采集器的证书。"""

    model_config = ConfigDict(frozen=True, extra="forbid")

    actor_id: UUID
    expected_sha256: str | None = Field(pattern=r"^[0-9a-f]{64}$")
    confirmed: StrictBool

    @model_validator(mode="after")
    def check_confirmation(self) -> Self:
        """校验更换客户端证书时的确认标记与指纹一致性。"""
        if self.confirmed != (self.expected_sha256 is not None):
            raise ValueError("更换客户端证书需要二次确认并指定当前指纹")
        return self


class ClientCertificateReply(BaseModel):
    """当前采集器的 DER 公钥证书，显式空值表示尚未生成。"""

    model_config = ConfigDict(frozen=True, extra="forbid")

    can_replace: StrictBool = False
    certificate_der: str | None = Field(
        min_length=1,
        max_length=MAX_CERTIFICATE_BASE64_CHARS,
        pattern=r"^[A-Za-z0-9+/]+={0,2}$",
    )
