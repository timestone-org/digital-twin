"""定义 S3 兼容对象存储的连接配置模型。"""

from pydantic import Field, SecretStr

from lib.config import EnvSettings


class ObjectStoreSettings(EnvSettings):
    """描述 S3 兼容对象存储的连接与超时参数。"""

    objectstore_endpoint: str
    objectstore_public_base: str = "/oss/"
    objectstore_bucket: str = Field(min_length=3)
    objectstore_access_key: SecretStr = Field(min_length=3)
    objectstore_secret_key: SecretStr = Field(min_length=8)
    objectstore_region: str = "us-east-1"
    objectstore_path_style_enabled: bool = True
    objectstore_connect_timeout_s: float = 3.0
    objectstore_read_timeout_s: float = 10.0
    objectstore_max_attempts: int = 2

    def objectstore_target(self) -> str:
        """返回不含凭据的可观测连接目标标识。"""
        return f"{self.objectstore_endpoint}/{self.objectstore_bucket}"
