"""提供用于测试的对象存储替身实现，模拟对象读写、复制、列举与直传凭证签发。"""

import asyncio
from hashlib import sha256
from pathlib import Path

from lib.objectstore.base import (
    ObjectChanged,
    ObjectNotFound,
    ObjectStat,
    PresignedPost,
    UploadLimits,
)

_FAKE_HOST = "https://objectstore.test"  # 测试直传凭证示例主机


class FakeObjectStore:
    """模拟单个存储桶读写与直传凭证签发的测试替身。"""

    def __init__(self, bucket: str = "test-bucket") -> None:
        """初始化测试存储桶名称与对象记录容器。Args: bucket。"""
        self.bucket = bucket
        self.objects: dict[str, tuple[bytes, str]] = {}
        """签发过的直传凭证，按键记账，供测试断言条件是否钉死。"""
        self.presigned: list[PresignedPost] = []

    async def put_bytes(
        self, key: str, data: bytes, *, content_type: str
    ) -> None:
        """写入对象字节内容与媒体类型。Args: key, data, content_type。"""
        self.objects[key] = (data, content_type)

    async def put_if_absent(
        self, key: str, data: bytes, *, content_type: str
    ) -> bool:
        """仅在键不存在时写入对象内容。Args: key, data, content_type。"""
        if key in self.objects:
            return False
        self.objects[key] = (data, content_type)
        return True

    async def get_bytes(self, key: str) -> bytes:
        """读取指定键的对象字节内容。Args: key。"""
        return self._current(key, None)[0]

    async def read_prefix(
        self, key: str, *, max_bytes: int, expected_etag: str
    ) -> bytes:
        """按版本校验读取指定对象的前缀字节。

        Args: key, max_bytes, expected_etag。
        """
        if max_bytes <= 0:
            raise ValueError("前缀长度必须为正数")
        return self._current(key, expected_etag)[0][:max_bytes]

    async def download_to(self, key: str, path: Path) -> None:
        """将指定对象内容写入本地文件路径。Args: key, path。"""
        found = self.objects.get(key)
        if found is None:
            raise ObjectNotFound(f"对象不存在：{key}")
        await asyncio.to_thread(path.write_bytes, found[0])

    async def upload_from(
        self, key: str, path: Path, *, content_type: str
    ) -> None:
        """从本地文件读取内容并写入指定对象键。

        Args: key, path, content_type。
        """
        data = await asyncio.to_thread(path.read_bytes)
        self.objects[key] = (data, content_type)

    async def stat(self, key: str) -> ObjectStat | None:
        """查询指定对象的元数据，不存在时返回空。Args: key。"""
        found = self.objects.get(key)
        if found is None:
            return None
        data, content_type = found
        return ObjectStat(
            key=key,
            size_bytes=len(data),
            content_type=content_type,
            etag=sha256(data).hexdigest(),
        )

    async def copy(
        self,
        source_key: str,
        target_key: str,
        *,
        expected_etag: str | None = None,
    ) -> None:
        """在满足版本条件时复制对象到目标键。

        Args: source_key, target_key, expected_etag。
        """
        self.objects[target_key] = self._current(source_key, expected_etag)

    def _current(
        self, key: str, expected_etag: str | None
    ) -> tuple[bytes, str]:
        """获取指定对象并校验可选的版本标识。Args: key, expected_etag。"""
        found = self.objects.get(key)
        if found is None:
            raise ObjectNotFound(f"对象不存在：{key}")
        if (
            expected_etag is not None
            and sha256(found[0]).hexdigest() != expected_etag
        ):
            raise ObjectChanged("对象版本已变化")
        return found

    async def delete(self, key: str) -> None:
        """删除指定键的对象。Args: key。"""
        self.objects.pop(key, None)

    async def delete_prefix(self, prefix: str) -> int:
        """删除指定前缀下的全部对象并返回删除数量。Args: prefix。"""
        doomed = [key for key in self.objects if key.startswith(prefix)]
        for key in doomed:
            del self.objects[key]
        return len(doomed)

    async def list_prefix(self, prefix: str) -> list[str]:
        """按字典序返回匹配指定前缀的对象键列表。Args: prefix。"""
        return sorted(key for key in self.objects if key.startswith(prefix))

    async def presign_post(
        self, key: str, *, content_type: str, limits: UploadLimits, ttl_s: int
    ) -> PresignedPost:
        """生成包含上传约束字段的模拟直传凭证并记录。

        Args: key, content_type, limits, ttl_s。
        """
        ticket = PresignedPost(
            url=f"{_FAKE_HOST}/{self.bucket}",
            fields={
                "key": key,
                "Content-Type": content_type,
                "x-fake-min": str(limits.min_bytes),
                "x-fake-max": str(limits.max_bytes),
            },
            key=key,
            expires_seconds=ttl_s,
        )
        self.presigned.append(ticket)
        return ticket
