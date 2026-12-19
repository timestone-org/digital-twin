"""S3 协议实现。只用标准 S3 API，故 MinIO / Ceph / AWS 都能接。

⚠ boto3 的客户端是同步阻塞的，每个方法都经 `asyncio.to_thread` 挪出事件循环。
客户端本身构造有成本且线程安全，故一个进程共用一个（`create_object_store`）。
"""

from __future__ import annotations

import asyncio
from contextlib import closing
from pathlib import Path
from typing import TYPE_CHECKING, Any, TypedDict, cast

import boto3
from boto3.exceptions import Boto3Error, RetriesExceededError
from boto3.s3.transfer import TransferConfig
from botocore.client import Config as BotoConfig
from botocore.exceptions import (
    BotoCoreError,
    ClientError,
    ConnectionClosedError,
    ConnectTimeoutError,
    EndpointConnectionError,
    IncompleteReadError,
    ReadTimeoutError,
    ResponseStreamingError,
)

from lib.objectstore.base import (
    ObjectChanged,
    ObjectNotFound,
    ObjectStat,
    ObjectStoreError,
    ObjectStoreUnavailable,
    PresignedPost,
    UploadLimits,
)
from lib.objectstore.settings import ObjectStoreSettings

if TYPE_CHECKING:  # pragma: no cover - 仅类型检查期，运行期不装这个包
    from mypy_boto3_s3.client import S3Client

# 「对象不存在」在不同实现里回的码不一样，三个都要认
_MISSING_CODES = frozenset({"404", "NoSuchKey", "NotFound"})
# 一次 list 的上限，超过要翻页
_PAGE_SIZE = 1000
_TEMPORARY_CODES = frozenset(
    {
        "SlowDown",
        "RequestTimeout",
        "InternalError",
        "ServiceUnavailable",
        "Throttling",
    }
)
_TEMPORARY_STATUSES = frozenset({"408", "429", "500", "502", "503", "504"})
# 服务端大对象拷贝的单次读预算下限（不低于 60s，且不自动重试）
_COPY_MIN_READ_TIMEOUT_S = 60.0
# ⚠ 托管下载默认把每次 get_object 再包 5 次重试，与客户端的重试相乘；
# 重试只留客户端那一层
_TRANSFER = TransferConfig(num_download_attempts=1)
_TEMPORARY_ERRORS = (
    ConnectTimeoutError,
    ReadTimeoutError,
    EndpointConnectionError,
    ConnectionClosedError,
    IncompleteReadError,
    ResponseStreamingError,
)


def _is_missing(error: ClientError) -> bool:
    code = str(error.response.get("Error", {}).get("Code", ""))
    status = str(
        error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "")
    )
    return code in _MISSING_CODES or status == "404"


def _is_changed(error: ClientError) -> bool:
    """识别版本条件未满足。Args: error。"""
    code = str(error.response.get("Error", {}).get("Code", ""))
    status = str(
        error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "")
    )
    return code == "PreconditionFailed" or status == "412"


def _is_invalid_range(error: ClientError) -> bool:
    """识别 0 字节对象触发的区间不可满足错误。Args: error。"""
    code = str(error.response.get("Error", {}).get("Code", ""))
    status = str(
        error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "")
    )
    return code == "InvalidRange" or status == "416"


def _is_temporary(error: ClientError) -> bool:
    """只认明确的瞬时服务端故障，身份拒绝保持永久。Args: error。"""
    status = str(
        error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "")
    )
    if status in ("401", "403"):
        return False
    code = str(error.response.get("Error", {}).get("Code", ""))
    return code in _TEMPORARY_CODES or status in _TEMPORARY_STATUSES


class _CopyCondition(TypedDict, total=False):
    CopySourceIfMatch: str


class S3ObjectStore:
    """一个桶的字节面。键的形状由调用方决定，本类不认识任何业务概念。"""

    def __init__(
        self,
        client: S3Client,
        bucket: str,
        public_base: str = "",
        *,
        write_client: S3Client | None = None,
        copy_client: S3Client | None = None,
    ) -> None:
        self._client = client
        # ⚠ 写操作超时按不可重试处理（total_max_attempts=1）；
        # 服务端大对象拷贝使用独立的读超时预算，同样禁用自动重试。
        self._write_client = write_client or client
        self._copy_client = copy_client or self._write_client
        self._bucket = bucket
        # 浏览器侧的直传落点；空串表示原样用签出来的地址（测试与本机直连）
        self._public_base = public_base

    async def put_bytes(
        self, key: str, data: bytes, *, content_type: str
    ) -> None:
        """写一个对象，已存在即覆盖。"""
        await self._call(
            self._write_client.put_object,
            Bucket=self._bucket,
            Key=key,
            Body=data,
            ContentType=content_type,
        )

    async def put_if_absent(
        self, key: str, data: bytes, *, content_type: str
    ) -> bool:
        """原子创建对象。Args: key, data, content_type。"""
        try:
            await self._call(
                self._write_client.put_object,
                Bucket=self._bucket,
                Key=key,
                Body=data,
                ContentType=content_type,
                IfNoneMatch="*",
            )
        except ObjectChanged:
            return False
        return True

    async def get_bytes(self, key: str) -> bytes:
        """读一个对象；不存在抛 `ObjectNotFound`。"""
        return cast(
            bytes,
            await self._call(
                self._get_bytes,
                key=key,
                is_read=True,
                object_key=key,
            ),
        )

    def _get_bytes(self, object_key: str) -> bytes:
        """在线程中读取并关闭响应体，避免异常或取消泄漏连接池。

        Args: object_key。
        """
        response = self._client.get_object(Bucket=self._bucket, Key=object_key)
        with closing(response["Body"]) as body:
            return body.read()

    async def read_prefix(
        self, key: str, *, max_bytes: int, expected_etag: str
    ) -> bytes:
        """读取指定版本的前缀。Args: key, max_bytes, expected_etag。"""
        if max_bytes <= 0:
            raise ValueError("前缀长度必须为正数")
        return cast(
            bytes,
            await self._call(
                self._read_prefix,
                key=key,
                is_read=True,
                object_key=key,
                max_bytes=max_bytes,
                expected_etag=expected_etag,
            ),
        )

    def _read_prefix(
        self, object_key: str, max_bytes: int, expected_etag: str
    ) -> bytes:
        """在线程中读取并关闭响应体；0 字节对象按空前缀返回。

        Args: object_key, max_bytes, expected_etag。
        """
        try:
            response = self._client.get_object(
                Bucket=self._bucket,
                Key=object_key,
                Range=f"bytes=0-{max_bytes - 1}",
                IfMatch=f'"{expected_etag}"',
            )
        except ClientError as error:
            if _is_invalid_range(error):
                return b""
            raise
        with closing(response["Body"]) as body:
            return body.read(max_bytes)

    async def download_to(self, key: str, path: Path) -> None:
        """把对象流式写进本地文件，不整份过内存；不存在抛 `ObjectNotFound`。"""
        await self._call(
            self._client.download_file,
            Bucket=self._bucket,
            Key=key,
            Filename=str(path),
            Config=_TRANSFER,
            key=key,
            is_read=True,
        )

    async def upload_from(
        self, key: str, path: Path, *, content_type: str
    ) -> None:
        """把本地文件流式写成一个对象；大文件由托管传输分片上传。"""
        await self._call(
            self._write_client.upload_file,
            Filename=str(path),
            Bucket=self._bucket,
            Key=key,
            ExtraArgs={"ContentType": content_type},
        )

    async def stat(self, key: str) -> ObjectStat | None:
        """取元信息；不存在给 None。"""
        try:
            head = await self._call(
                self._client.head_object,
                Bucket=self._bucket,
                Key=key,
                key=key,
                is_read=True,
            )
        except ObjectNotFound:
            return None
        raw = cast(dict[str, Any], head)
        return ObjectStat(
            key=key,
            size_bytes=int(raw.get("ContentLength", 0)),
            content_type=str(raw.get("ContentType", "")),
            etag=str(raw.get("ETag", "")).strip('"'),
        )

    async def copy(
        self,
        source_key: str,
        target_key: str,
        *,
        expected_etag: str | None = None,
    ) -> None:
        """服务端内复制。Args: source_key, target_key, expected_etag。"""
        condition: _CopyCondition = {}
        if expected_etag is not None:
            condition["CopySourceIfMatch"] = f'"{expected_etag}"'
        await self._call(
            self._copy_client.copy_object,
            Bucket=self._bucket,
            Key=target_key,
            CopySource={"Bucket": self._bucket, "Key": source_key},
            key=source_key,
            **condition,
        )

    async def delete(self, key: str) -> None:
        """删一个对象。删不存在的键不是错误。"""
        await self._call(
            self._write_client.delete_object, Bucket=self._bucket, Key=key
        )

    async def delete_prefix(self, prefix: str) -> int:
        """删掉整个前缀，返回删掉的对象数。"""
        keys = await self.list_prefix(prefix)
        for key in keys:
            await self.delete(key)
        return len(keys)

    async def list_prefix(self, prefix: str) -> list[str]:
        """列出前缀下的全部键，按字典序。

        ⚠ 必须翻页：只取第一页时，超过一页的前缀会被静默地只删掉前 1000 个，
        而返回值看起来一切正常。
        """
        found: list[str] = []
        token: str | None = None
        while True:
            extra = {"ContinuationToken": token} if token is not None else {}
            page = cast(
                dict[str, Any],
                await self._call(
                    self._client.list_objects_v2,
                    Bucket=self._bucket,
                    Prefix=prefix,
                    MaxKeys=_PAGE_SIZE,
                    is_read=True,
                    **extra,
                ),
            )
            found.extend(str(item["Key"]) for item in page.get("Contents", []))
            token = page.get("NextContinuationToken")
            if token is None:
                return sorted(found)

    async def presign_post(
        self, key: str, *, content_type: str, limits: UploadLimits, ttl_s: int
    ) -> PresignedPost:
        """签发一次直传凭证；条件把键、类型与大小都钉死。

        ⚠ 大小闸签进 policy 由存储端强制：只在前端拦的话，绕过页面直接 POST
        就能上传任意大的文件，而服务端在 finalize 之前根本不知道有这回事。
        """
        conditions: list[Any] = [
            {"Content-Type": content_type},
            ["content-length-range", limits.min_bytes, limits.max_bytes],
        ]
        signed = cast(
            dict[str, Any],
            await self._call(
                self._client.generate_presigned_post,
                Bucket=self._bucket,
                Key=key,
                Fields={"Content-Type": content_type},
                Conditions=conditions,
                ExpiresIn=ttl_s,
            ),
        )
        return PresignedPost(
            # ⚠ 换成浏览器够得着的地址：签名只覆盖 policy 文档，不覆盖 URL，
            # 故换地址不会让凭证失效——只要它仍然指向同一个桶
            url=self._public_base or str(signed["url"]),
            fields={str(k): str(v) for k, v in signed["fields"].items()},
            key=key,
            expires_seconds=ttl_s,
        )

    async def _call(
        self,
        fn: Any,
        *,
        key: str | None = None,
        is_read: bool = False,
        **kwargs: Any,
    ) -> Any:
        """把同步调用挪进线程并显式分类；只有明确的瞬时读故障可重试。

        @param key 供「不存在」判定用；不传表示该操作不区分缺失
        """
        try:
            return await asyncio.to_thread(lambda: fn(**kwargs))
        except ClientError as error:
            if key is not None and _is_missing(error):
                raise ObjectNotFound(f"对象不存在：{key}") from error
            if _is_changed(error):
                raise ObjectChanged("对象版本已变化") from error
            if is_read and _is_temporary(error):
                raise ObjectStoreUnavailable("对象存储暂时不可用") from error
            raise ObjectStoreError("对象存储拒绝了一次操作") from error
        except BotoCoreError as error:
            if is_read and isinstance(error, _TEMPORARY_ERRORS):
                raise ObjectStoreUnavailable("对象存储暂时不可用") from error
            raise ObjectStoreError("对象存储操作失败") from error
        # 托管传输（download_file / upload_file）把底层故障包成自己的异常
        except Boto3Error as error:
            if is_read and isinstance(error, RetriesExceededError):
                raise ObjectStoreUnavailable("对象存储暂时不可用") from error
            raise ObjectStoreError("对象存储操作失败") from error


def _build_client(
    settings: ObjectStoreSettings,
    *,
    read_timeout_s: float,
    total_max_attempts: int,
) -> S3Client:
    """按给定的读超时与总尝试次数构造 boto3 S3 客户端。

    ⚠ standard 模式下必须使用 `total_max_attempts` 而非 `max_attempts`：
    botocore 会把 `max_attempts` 加一视作总尝试次数，导致多出一次重试。

    Args: settings, read_timeout_s, total_max_attempts。
    """
    # pyright: ignore 的理由 —— boto3.client 的重载覆盖上百个服务，只有装了
    # stubs 的那一个有真类型，其余一律 Unknown，整个符号于是被判成部分未知。
    # 返回值这一侧已由 S3Client 标注钉住，未知只停在这一行。
    return boto3.client(  # pyright: ignore[reportUnknownMemberType]
        "s3",
        endpoint_url=settings.objectstore_endpoint,
        aws_access_key_id=settings.objectstore_access_key.get_secret_value(),
        aws_secret_access_key=(
            settings.objectstore_secret_key.get_secret_value()
        ),
        region_name=settings.objectstore_region,
        config=BotoConfig(
            signature_version="s3v4",
            s3={
                "addressing_style": (
                    "path"
                    if settings.objectstore_path_style_enabled
                    else "auto"
                )
            },
            connect_timeout=settings.objectstore_connect_timeout_s,
            read_timeout=read_timeout_s,
            retries={
                "total_max_attempts": total_max_attempts,
                "mode": "standard",
            },
        ),
    )


def create_object_store(settings: ObjectStoreSettings) -> S3ObjectStore:
    """按配置造一个对象存储实例；读、写、服务端拷贝使用各自独立的超时与重试策略。

    @param settings 连接组
    """
    read_client = _build_client(
        settings,
        read_timeout_s=settings.objectstore_read_timeout_s,
        total_max_attempts=settings.objectstore_max_attempts,
    )
    write_client = _build_client(
        settings,
        read_timeout_s=settings.objectstore_read_timeout_s,
        total_max_attempts=1,
    )
    copy_client = _build_client(
        settings,
        read_timeout_s=max(
            settings.objectstore_read_timeout_s, _COPY_MIN_READ_TIMEOUT_S
        ),
        total_max_attempts=1,
    )
    return S3ObjectStore(
        read_client,
        settings.objectstore_bucket,
        settings.objectstore_public_base,
        write_client=write_client,
        copy_client=copy_client,
    )
