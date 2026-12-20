"""定义对象存储的异步操作协议、值对象与错误类型。"""

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


class ObjectStoreError(RuntimeError):
    """表示对象存储操作失败的基类异常。"""

    is_retryable: bool = False


class ObjectStoreUnavailable(ObjectStoreError):
    """表示对象存储读取暂时失败、可重试的异常。"""

    is_retryable = True


class ObjectNotFound(ObjectStoreError):
    """表示目标对象键不存在的异常。"""


class ObjectChanged(ObjectStoreError):
    """表示对象版本不再符合条件要求的异常。"""


@dataclass(frozen=True)
class ObjectStat:
    """描述对象的元信息。"""

    key: str
    size_bytes: int
    content_type: str
    etag: str


@dataclass(frozen=True)
class PresignedPost:
    """表示直传场景使用的一次性表单凭证。"""

    url: str
    fields: dict[str, str]
    key: str
    expires_seconds: int


@dataclass(frozen=True)
class UploadLimits:
    """定义直传上传的文件大小约束范围。"""

    min_bytes: int
    max_bytes: int


class ObjectStore(Protocol):
    """定义对象存储异步字节操作的统一协议。"""

    async def put_bytes(
        self, key: str, data: bytes, *, content_type: str
    ) -> None:
        """写入对象内容，已存在时覆盖。Args: key, data, content_type。"""
        ...

    async def put_if_absent(
        self, key: str, data: bytes, *, content_type: str
    ) -> bool:
        """仅在键不存在时写入对象。Args: key, data, content_type。"""
        ...

    async def get_bytes(self, key: str) -> bytes:
        """读取对象全部字节内容。Args: key。"""
        ...

    async def read_prefix(
        self, key: str, *, max_bytes: int, expected_etag: str
    ) -> bytes:
        """按指定版本读取对象的有界前缀。

        Args: key, max_bytes, expected_etag。
        """
        ...

    async def download_to(self, key: str, path: Path) -> None:
        """将对象流式下载至本地文件路径。Args: key, path。"""
        ...

    async def upload_from(
        self, key: str, path: Path, *, content_type: str
    ) -> None:
        """将本地文件流式上传为对象。Args: key, path, content_type。"""
        ...

    async def stat(self, key: str) -> ObjectStat | None:
        """查询对象元信息，不存在时返回 None。Args: key。"""
        ...

    async def copy(
        self,
        source_key: str,
        target_key: str,
        *,
        expected_etag: str | None = None,
    ) -> None:
        """在存储端复制对象，可校验源对象版本。

        Args: source_key, target_key, expected_etag。
        """
        ...

    async def delete(self, key: str) -> None:
        """删除指定对象，键不存在时忽略。Args: key。"""
        ...

    async def delete_prefix(self, prefix: str) -> int:
        """删除指定前缀下的全部对象并返回数量。Args: prefix。"""
        ...

    async def list_prefix(self, prefix: str) -> list[str]:
        """按字典序列出指定前缀下的全部对象键。Args: prefix。"""
        ...

    async def presign_post(
        self, key: str, *, content_type: str, limits: UploadLimits, ttl_s: int
    ) -> PresignedPost:
        """签发限定键、内容类型与大小范围的直传凭证。

        Args: key, content_type, limits, ttl_s。
        """
        ...
