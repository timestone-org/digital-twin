"""提供基于标准 S3 协议的对象存储异步访问实现。"""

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

if TYPE_CHECKING:  # pragma: no cover  # 仅类型检查期引入
    from mypy_boto3_s3.client import S3Client

_MISSING_CODES = frozenset({"404", "NoSuchKey", "NotFound"})  # 不存在错误码
_PAGE_SIZE = 1000  # 单页列举数量上限
_TEMPORARY_CODES = frozenset(  # 瞬时故障错误码
    {
        "SlowDown",
        "RequestTimeout",
        "InternalError",
        "ServiceUnavailable",
        "Throttling",
    }
)
# 瞬时故障 HTTP 状态码
_TEMPORARY_STATUSES = frozenset({"408", "429", "500", "502", "503", "504"})
_COPY_MIN_READ_TIMEOUT_S = 60.0  # 服务端拷贝读超时下限
_TRANSFER = TransferConfig(num_download_attempts=1)  # 托管下载传输配置
_TEMPORARY_ERRORS = (  # 瞬时故障底层异常
    ConnectTimeoutError,
    ReadTimeoutError,
    EndpointConnectionError,
    ConnectionClosedError,
    IncompleteReadError,
    ResponseStreamingError,
)


def _is_missing(error: ClientError) -> bool:
    """判断错误是否表示对象不存在。

    Args: error。
    """
    code = str(error.response.get("Error", {}).get("Code", ""))
    status = str(
        error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "")
    )
    return code in _MISSING_CODES or status == "404"


def _is_changed(error: ClientError) -> bool:
    """判断错误是否表示对象版本条件未满足。Args: error。"""
    code = str(error.response.get("Error", {}).get("Code", ""))
    status = str(
        error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "")
    )
    return code == "PreconditionFailed" or status == "412"


def _is_invalid_range(error: ClientError) -> bool:
    """判断错误是否表示区间不可满足。Args: error。"""
    code = str(error.response.get("Error", {}).get("Code", ""))
    status = str(
        error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "")
    )
    return code == "InvalidRange" or status == "416"


def _is_temporary(error: ClientError) -> bool:
    """判断错误是否属于可重试的瞬时故障。Args: error。"""
    status = str(
        error.response.get("ResponseMetadata", {}).get("HTTPStatusCode", "")
    )
    if status in ("401", "403"):
        return False
    code = str(error.response.get("Error", {}).get("Code", ""))
    return code in _TEMPORARY_CODES or status in _TEMPORARY_STATUSES


class _CopyCondition(TypedDict, total=False):
    """描述服务端复制操作的版本前置条件。"""

    CopySourceIfMatch: str


class S3ObjectStore:
    """提供面向单个 S3 存储桶的异步对象操作能力。"""

    def __init__(
        self,
        client: S3Client,
        bucket: str,
        public_base: str = "",
        *,
        write_client: S3Client | None = None,
        copy_client: S3Client | None = None,
    ) -> None:
        """初始化存储桶操作实例及读写拷贝客户端。

        Args: client, bucket, public_base, write_client, copy_client。
        """
        self._client = client
        self._write_client = write_client or client
        self._copy_client = copy_client or self._write_client
        self._bucket = bucket
        self._public_base = public_base

    async def put_bytes(
        self, key: str, data: bytes, *, content_type: str
    ) -> None:
        """写入对象内容，已存在时覆盖。Args: key, data, content_type。"""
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
        """仅在键不存在时写入对象。Args: key, data, content_type。"""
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
        """读取对象全部字节内容。Args: key。"""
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
        """读取并关闭指定对象的响应内容。

        Args: object_key。
        """
        response = self._client.get_object(Bucket=self._bucket, Key=object_key)
        with closing(response["Body"]) as body:
            return body.read()

    async def read_prefix(
        self, key: str, *, max_bytes: int, expected_etag: str
    ) -> bytes:
        """按指定版本读取对象的有界前缀。

        Args: key, max_bytes, expected_etag。
        """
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
        """按版本与长度读取对象前缀，空对象返回空字节串。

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
        """将对象流式下载至本地文件路径。Args: key, path。"""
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
        """将本地文件流式上传为对象。Args: key, path, content_type。"""
        await self._call(
            self._write_client.upload_file,
            Filename=str(path),
            Bucket=self._bucket,
            Key=key,
            ExtraArgs={"ContentType": content_type},
        )

    async def stat(self, key: str) -> ObjectStat | None:
        """查询对象元信息，不存在时返回 None。Args: key。"""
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
        """在存储端复制对象，可校验源对象版本。

        Args: source_key, target_key, expected_etag。
        """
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
        """删除指定对象，键不存在时忽略。Args: key。"""
        await self._call(
            self._write_client.delete_object, Bucket=self._bucket, Key=key
        )

    async def delete_prefix(self, prefix: str) -> int:
        """删除指定前缀下的全部对象并返回数量。Args: prefix。"""
        keys = await self.list_prefix(prefix)
        for key in keys:
            await self.delete(key)
        return len(keys)

    async def list_prefix(self, prefix: str) -> list[str]:
        """按字典序列出指定前缀下的全部对象键。Args: prefix。"""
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
        """签发限定键、内容类型与大小范围的直传凭证。

        Args: key, content_type, limits, ttl_s。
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
        """执行存储操作并将底层错误归类为对象存储异常。

        Args: fn, key, is_read, kwargs。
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
    """按指定超时与尝试次数构造 S3 客户端。

    Args: settings, read_timeout_s, total_max_attempts。
    """
    return boto3.client(  # pyright: ignore[reportUnknownMemberType]  # 缺存根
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
    """根据配置创建对象存储实例。

    Args: settings。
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
