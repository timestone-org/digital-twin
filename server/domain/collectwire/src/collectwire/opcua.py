"""OPC UA 公开证书发现的请求、应答和连接参数。"""

from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator

CERTIFICATE_DER_OPTION = "server_certificate_der"
MAX_CERTIFICATE_DER_BYTES = 16 * 1024
MAX_CERTIFICATE_BASE64_CHARS = ((MAX_CERTIFICATE_DER_BYTES + 2) // 3) * 4
MAX_ENDPOINT_LENGTH = 512


class CertificateDiscoveryIn(BaseModel):
    """操作员希望核验的 OPC UA Endpoint。"""

    model_config = ConfigDict(extra="forbid")

    endpoint: str = Field(min_length=1, max_length=MAX_ENDPOINT_LENGTH)

    @field_validator("endpoint")
    @classmethod
    def validate_endpoint(cls, value: str) -> str:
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
