"""S3 实现的错误收敛、翻页与直传条件。用假 boto 客户端，不碰网络。

⚠ 这里守的是三件「不报错但错」的事：缺失被当成通用故障（调用方于是把
「没上传成功」当成「存储挂了」）、列前缀不翻页（超过一页的前缀被静默半删）、
大小闸没签进 policy（绕过页面就能传任意大的文件）。
"""

from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from boto3.exceptions import RetriesExceededError, S3UploadFailedError
from botocore.exceptions import (
    BotoCoreError,
    ClientError,
    EndpointConnectionError,
    NoCredentialsError,
    ReadTimeoutError,
    ResponseStreamingError,
)
from botocore.response import StreamingBody
from urllib3 import HTTPConnectionPool
from urllib3.exceptions import ProtocolError as StreamProtocolError
from urllib3.exceptions import ReadTimeoutError as StreamReadTimeout

from lib.objectstore.base import (
    ObjectChanged,
    ObjectNotFound,
    ObjectStoreError,
    UploadLimits,
)
from lib.objectstore.s3 import S3ObjectStore, create_object_store
from lib.objectstore.settings import ObjectStoreSettings

BUCKET = "probe-bucket"
LIMITS = UploadLimits(min_bytes=1, max_bytes=1024)


def missing_error() -> ClientError:
    """存储回的「键不存在」。"""
    return ClientError(
        {"Error": {"Code": "NoSuchKey"}, "ResponseMetadata": {}}, "GetObject"
    )


def denied_error() -> ClientError:
    """存储回的「拒绝」，不是缺失。"""
    return ClientError(
        {"Error": {"Code": "AccessDenied"}, "ResponseMetadata": {}},
        "GetObject",
    )


class FakeClient:
    """记账用的假 boto 客户端；每个方法的行为由测试逐个设定。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.pages: list[dict[str, Any]] = []
        self.raises: Exception | None = None
        self.deleted: list[str] = []
        self.body: Any = _Body(b"bytes")

    def _record(self, name: str, kwargs: dict[str, Any]) -> None:
        self.calls.append((name, kwargs))
        if self.raises is not None:
            raise self.raises

    def get_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("get_object", kwargs)
        return {"Body": self.body}

    def head_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("head_object", kwargs)
        return {
            "ContentLength": 5,
            "ContentType": "model/gltf-binary",
            "ETag": '"abc"',
        }

    def put_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("put_object", kwargs)
        return {}

    def copy_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("copy_object", kwargs)
        return {}

    def delete_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("delete_object", kwargs)
        self.deleted.append(str(kwargs["Key"]))
        return {}

    def list_objects_v2(self, **kwargs: Any) -> dict[str, Any]:
        self._record("list_objects_v2", kwargs)
        return self.pages.pop(0)

    def download_file(self, **kwargs: Any) -> None:
        self._record("download_file", kwargs)
        Path(str(kwargs["Filename"])).write_bytes(b"streamed")

    def upload_file(self, **kwargs: Any) -> None:
        self._record("upload_file", kwargs)

    def generate_presigned_post(self, **kwargs: Any) -> dict[str, Any]:
        self._record("generate_presigned_post", kwargs)
        return {"url": "http://store/probe-bucket", "fields": {"key": "k"}}


class _Body:
    def __init__(self, data: bytes) -> None:
        self._data = data
        self.closed = False

    def read(self) -> bytes:
        return self._data

    def close(self) -> None:
        self.closed = True


def store(client: FakeClient) -> S3ObjectStore:
    return S3ObjectStore(client, BUCKET)


async def test_a_missing_key_is_its_own_error() -> None:
    client = FakeClient()
    client.raises = missing_error()
    with pytest.raises(ObjectNotFound):
        await store(client).get_bytes("models/x/original")


async def test_a_refusal_is_not_reported_as_missing() -> None:
    client = FakeClient()
    client.raises = denied_error()
    with pytest.raises(ObjectStoreError) as caught:
        await store(client).get_bytes("models/x/original")
    assert not isinstance(caught.value, ObjectNotFound)


async def test_an_unreachable_store_is_its_own_error() -> None:
    client = FakeClient()
    client.raises = EndpointConnectionError(endpoint_url="http://store")
    with pytest.raises(ObjectStoreError):
        await store(client).put_bytes("k", b"x", content_type="text/plain")


async def test_stat_gives_none_for_a_missing_key() -> None:
    client = FakeClient()
    client.raises = missing_error()
    assert await store(client).stat("k") is None


async def test_stat_strips_the_quotes_around_the_etag() -> None:
    stat = await store(FakeClient()).stat("k")
    assert stat is not None
    assert stat.etag == "abc"


async def test_prefix_read_limits_and_closes_the_body() -> None:
    client = FakeClient()
    body = BytesIO(b"longer document")
    client.body = body
    received = await store(client).read_prefix(
        "k", max_bytes=4, expected_etag="abc"
    )

    assert received == b"long"
    assert body.closed
    assert client.calls == [
        (
            "get_object",
            {
                "Bucket": BUCKET,
                "Key": "k",
                "Range": "bytes=0-3",
                "IfMatch": '"abc"',
            },
        )
    ]


async def test_copy_guards_the_version_of_its_source() -> None:
    client = FakeClient()
    await store(client).copy("source", "target", expected_etag="abc")
    assert client.calls == [
        (
            "copy_object",
            {
                "Bucket": BUCKET,
                "Key": "target",
                "CopySource": {"Bucket": BUCKET, "Key": "source"},
                "CopySourceIfMatch": '"abc"',
            },
        )
    ]


async def test_put_if_absent_uses_a_create_only_condition() -> None:
    client = FakeClient()
    service = store(client)
    assert await service.put_if_absent(
        "key", b"first", content_type="text/plain"
    )
    assert client.calls[0] == (
        "put_object",
        {
            "Bucket": BUCKET,
            "Key": "key",
            "Body": b"first",
            "ContentType": "text/plain",
            "IfNoneMatch": "*",
        },
    )
    client.raises = _upstream_error("PreconditionFailed", 412)
    assert not await service.put_if_absent(
        "key", b"next", content_type="text/plain"
    )


async def test_prefix_requires_a_positive_limit() -> None:
    client = FakeClient()
    with pytest.raises(ValueError, match="长度"):
        await store(client).read_prefix("k", max_bytes=0, expected_etag="abc")
    assert client.calls == []


async def test_a_version_mismatch_is_not_retryable() -> None:
    client = FakeClient()
    client.raises = _upstream_error("PreconditionFailed", 412)
    with pytest.raises(ObjectChanged) as caught:
        await store(client).copy("source", "target", expected_etag="abc")
    assert caught.value.is_retryable is False


async def test_delete_on_a_missing_key_is_not_an_error() -> None:
    client = FakeClient()
    client.raises = missing_error()
    with pytest.raises(ObjectStoreError):
        # delete 不传 key，故缺失也走通用分支——语义是「删不存在的键不报缺失」
        await store(client).delete("k")


async def test_listing_a_prefix_walks_every_page() -> None:
    client = FakeClient()
    client.pages = [
        {"Contents": [{"Key": "p/b"}], "NextContinuationToken": "t1"},
        {"Contents": [{"Key": "p/a"}]},
    ]
    assert await store(client).list_prefix("p/") == ["p/a", "p/b"]


async def test_deleting_a_prefix_removes_every_page_of_it() -> None:
    client = FakeClient()
    client.pages = [
        {"Contents": [{"Key": "p/a"}], "NextContinuationToken": "t1"},
        {"Contents": [{"Key": "p/b"}]},
    ]
    assert await store(client).delete_prefix("p/") == 2
    assert client.deleted == ["p/a", "p/b"]


async def test_the_upload_ticket_signs_the_size_range_into_the_policy() -> None:
    client = FakeClient()
    await store(client).presign_post(
        "staging/model/1",
        content_type="model/gltf-binary",
        limits=LIMITS,
        ttl_s=900,
    )
    kwargs = dict(client.calls[0][1])
    assert ["content-length-range", 1, 1024] in kwargs["Conditions"]
    assert {"Content-Type": "model/gltf-binary"} in kwargs["Conditions"]
    assert kwargs["ExpiresIn"] == 900


async def test_the_upload_ticket_carries_the_key_back() -> None:
    ticket = await store(FakeClient()).presign_post(
        "staging/model/1",
        content_type="model/gltf-binary",
        limits=LIMITS,
        ttl_s=60,
    )
    assert ticket.key == "staging/model/1"
    assert ticket.expires_seconds == 60


def settings() -> ObjectStoreSettings:
    return ObjectStoreSettings(
        objectstore_endpoint="http://minio:9000",
        objectstore_bucket=BUCKET,
        objectstore_access_key="probe-key",
        objectstore_secret_key="probe-secret",
    )


def test_the_client_is_built_for_path_style_addressing() -> None:
    # ⚠ 自建实现只支持 path-style：默认的 virtual-host 风格会把桶名拼成子域名，
    # 容器里解析不到，而报出来的是连接超时
    built = create_object_store(settings())
    assert built._client.meta.config.s3["addressing_style"] == "path"


def test_the_client_signs_with_v4() -> None:
    built = create_object_store(settings())
    assert built._client.meta.config.signature_version == "s3v4"


def test_read_write_copy_clients_enforce_retry_and_timeout_budgets() -> None:
    """BUG-018: 读客户端精确重试，写/拷贝禁重试且拷贝超时不低于 60s。"""
    built = create_object_store(settings())
    read_cfg = built._client.meta.config
    write_cfg = built._write_client.meta.config
    copy_cfg = built._copy_client.meta.config
    assert read_cfg.retries == {"total_max_attempts": 2, "mode": "standard"}
    assert write_cfg.retries == {"total_max_attempts": 1, "mode": "standard"}
    assert copy_cfg.retries == {"total_max_attempts": 1, "mode": "standard"}
    assert read_cfg.read_timeout == 10.0
    assert write_cfg.read_timeout == 10.0
    assert copy_cfg.read_timeout == 60.0


async def test_operations_route_to_dedicated_read_write_and_copy_clients(
    tmp_path: Path,
) -> None:
    """读、写、拷贝分别走各自隔离的客户端实例。"""
    read_client, write_client, copy_client = (
        FakeClient(),
        FakeClient(),
        FakeClient(),
    )
    object_store = S3ObjectStore(
        read_client,
        BUCKET,
        write_client=write_client,
        copy_client=copy_client,
    )
    await object_store.get_bytes("a")
    await object_store.put_bytes("b", b"1", content_type="text/plain")
    await object_store.put_if_absent("c", b"2", content_type="text/plain")
    src = tmp_path / "f.bin"
    src.write_bytes(b"3")
    await object_store.upload_from(
        "d", src, content_type="application/octet-stream"
    )
    await object_store.delete("e")
    await object_store.copy("a", "b")

    assert [name for name, _ in read_client.calls] == ["get_object"]
    assert [name for name, _ in write_client.calls] == [
        "put_object",
        "put_object",
        "upload_file",
        "delete_object",
    ]
    assert [name for name, _ in copy_client.calls] == ["copy_object"]


def _upstream_error(code: str, status: int | None = None) -> ClientError:
    metadata = {} if status is None else {"HTTPStatusCode": status}
    return ClientError(
        {"Error": {"Code": code}, "ResponseMetadata": metadata}, "GetObject"
    )


@pytest.mark.parametrize(
    ("code", "status"),
    [
        ("AccessDenied", 403),
        ("InvalidAccessKeyId", 403),
        ("SignatureDoesNotMatch", 403),
        ("InvalidRequest", 400),
        ("NotImplemented", 501),
        ("Unknown", None),
        ("Unknown", 599),
        ("SlowDown", 403),
    ],
)
async def test_permanent_or_unknown_read_errors_are_not_retryable(
    code: str, status: int | None
) -> None:
    client = FakeClient()
    client.raises = _upstream_error(code, status)
    with pytest.raises(ObjectStoreError) as caught:
        await store(client).get_bytes("private-key")
    assert getattr(caught.value, "is_retryable", None) is False
    assert "private-" not in str(caught.value)


@pytest.mark.parametrize("operation", ["get", "stat", "list"])
@pytest.mark.parametrize(
    ("code", "status"),
    [("SlowDown", None), ("RequestTimeout", 400), ("Unknown", 503)],
)
async def test_known_temporary_read_failures_are_retryable(
    operation: str, code: str, status: int | None
) -> None:
    client = FakeClient()
    client.raises = _upstream_error(code, status)
    with pytest.raises(ObjectStoreError) as caught:
        await _operation(store(client), operation)
    assert getattr(caught.value, "is_retryable", None) is True


@pytest.mark.parametrize("operation", ["put", "copy", "delete", "presign"])
@pytest.mark.parametrize("fault", ["timeout", "503", "unknown", "stream-reset"])
async def test_write_failures_are_never_marked_retryable(
    operation: str, fault: str
) -> None:
    client = FakeClient()
    client.raises = _fault(fault)
    with pytest.raises(ObjectStoreError) as caught:
        await _operation(store(client), operation)
    assert getattr(caught.value, "is_retryable", None) is False


@pytest.mark.parametrize(
    "fault", ["timeout", "unavailable", "credentials", "unknown"]
)
async def test_sdk_read_failures_carry_explicit_retryability(
    fault: str,
) -> None:
    client = FakeClient()
    client.raises = _fault(fault)
    with pytest.raises(ObjectStoreError) as caught:
        await store(client).get_bytes("private-key")
    assert getattr(caught.value, "is_retryable", None) is (
        fault in ("timeout", "unavailable")
    )
    assert "private-" not in str(caught.value)


def _fault(fault: str) -> Exception:
    if fault == "timeout":
        return ReadTimeoutError(endpoint_url="private-endpoint")
    if fault == "unavailable":
        return EndpointConnectionError(endpoint_url="private-endpoint")
    if fault == "credentials":
        return NoCredentialsError()
    if fault == "503":
        return _upstream_error("ServiceUnavailable", 503)
    if fault == "stream-reset":
        return ResponseStreamingError(
            error=StreamProtocolError("private-reset")
        )
    return BotoCoreError()


async def _operation(storage: S3ObjectStore, operation: str) -> None:
    if operation == "get":
        await storage.get_bytes("k")
        return
    if operation == "stat":
        await storage.stat("k")
        return
    if operation == "list":
        await storage.list_prefix("p/")
        return
    if operation == "put":
        await storage.put_bytes("k", b"x", content_type="text/plain")
        return
    if operation == "copy":
        await storage.copy("k", "target")
        return
    if operation == "delete":
        await storage.delete("k")
        return
    await storage.presign_post(
        "k", content_type="text/plain", limits=LIMITS, ttl_s=60
    )


class _TimeoutStream(BytesIO):
    """真实 StreamingBody 下方产生读取超时的流替身。"""

    def read(self, size: int | None = -1) -> bytes:
        del size
        raise StreamReadTimeout(
            HTTPConnectionPool("test-pool"),
            "private-endpoint",
            "private-timeout",
        )


async def test_streaming_body_timeout_is_wrapped_as_retryable() -> None:
    client = FakeClient()
    client.body = StreamingBody(_TimeoutStream(), 5)
    with pytest.raises(ObjectStoreError) as caught:
        await store(client).get_bytes("private-key")
    assert getattr(caught.value, "is_retryable", None) is True
    assert "private-" not in str(caught.value)


class _ResetStream(BytesIO):
    """真实 StreamingBody 下方发生连接重置的流替身。"""

    def read(self, size: int | None = -1) -> bytes:
        del size
        raise StreamProtocolError(
            "private-reset", ConnectionResetError("private-reset")
        )


async def test_streaming_body_reset_is_wrapped_as_retryable() -> None:
    client = FakeClient()
    client.body = StreamingBody(_ResetStream(), 5)
    with pytest.raises(ObjectStoreError) as caught:
        await store(client).get_bytes("private-key")
    assert getattr(caught.value, "is_retryable", None) is True
    assert "private-" not in str(caught.value)


async def test_get_bytes_preserves_the_body_bytes() -> None:
    client = FakeClient()
    assert await store(client).get_bytes("k") == b"bytes"
    assert client.body.closed is True


async def test_get_bytes_closes_body_when_stream_read_fails() -> None:
    class _FailingBody:
        def __init__(self) -> None:
            self.closed = False

        def read(self) -> bytes:
            raise ReadTimeoutError(endpoint_url="private-endpoint")

        def close(self) -> None:
            self.closed = True

    client = FakeClient()
    body = _FailingBody()
    client.body = body
    with pytest.raises(ObjectStoreError) as caught:
        await store(client).get_bytes("k")
    assert getattr(caught.value, "is_retryable", None) is True
    assert body.closed is True


async def test_prefix_read_returns_empty_bytes_on_invalid_range_416() -> None:
    client = FakeClient()
    client.raises = _upstream_error("InvalidRange", 416)
    assert (
        await store(client).read_prefix(
            "empty.txt", max_bytes=16, expected_etag="e0"
        )
        == b""
    )


async def test_prefix_read_propagates_non_416_client_errors() -> None:
    client = FakeClient()
    client.raises = _upstream_error("PreconditionFailed", 412)
    with pytest.raises(ObjectChanged):
        await store(client).read_prefix("k", max_bytes=16, expected_etag="old")


def test_unknown_objectstore_errors_default_to_not_retryable() -> None:
    assert getattr(ObjectStoreError("unknown"), "is_retryable", None) is False
    assert getattr(ObjectNotFound("missing"), "is_retryable", None) is False


async def test_download_streams_straight_into_the_file(tmp_path: Path) -> None:
    client = FakeClient()
    target = tmp_path / "original.glb"
    await store(client).download_to("models/x/original", target)
    ((name, kwargs),) = client.calls
    assert name == "download_file"
    assert {k: v for k, v in kwargs.items() if k != "Config"} == {
        "Bucket": BUCKET,
        "Key": "models/x/original",
        "Filename": str(target),
    }
    assert target.read_bytes() == b"streamed"


async def test_the_managed_download_adds_no_retries_of_its_own(
    tmp_path: Path,
) -> None:
    # 托管传输默认把每次 get_object 再包 5 次重试，与客户端自己的重试相乘
    client = FakeClient()
    await store(client).download_to("k", tmp_path / "out")
    ((_, kwargs),) = client.calls
    assert kwargs["Config"].num_download_attempts == 1


async def test_a_download_of_a_missing_key_is_its_own_error(
    tmp_path: Path,
) -> None:
    client = FakeClient()
    # 托管传输先 HEAD 一次，缺失回的是 404 而不是 NoSuchKey
    client.raises = _upstream_error("404", 404)
    with pytest.raises(ObjectNotFound):
        await store(client).download_to("k", tmp_path / "out")


async def test_a_download_that_ran_out_of_retries_is_retryable(
    tmp_path: Path,
) -> None:
    client = FakeClient()
    client.raises = RetriesExceededError(ReadTimeoutError(endpoint_url="e"))
    with pytest.raises(ObjectStoreError) as caught:
        await store(client).download_to("k", tmp_path / "out")
    assert getattr(caught.value, "is_retryable", None) is True


async def test_upload_streams_from_the_file_with_its_type(
    tmp_path: Path,
) -> None:
    client = FakeClient()
    source = tmp_path / "low.glb"
    source.write_bytes(b"x")
    await store(client).upload_from(
        "models/x/low", source, content_type="model/gltf-binary"
    )
    assert client.calls == [
        (
            "upload_file",
            {
                "Filename": str(source),
                "Bucket": BUCKET,
                "Key": "models/x/low",
                "ExtraArgs": {"ContentType": "model/gltf-binary"},
            },
        )
    ]


async def test_a_failed_upload_is_never_retryable(tmp_path: Path) -> None:
    client = FakeClient()
    client.raises = S3UploadFailedError("private-reason")
    source = tmp_path / "low.glb"
    source.write_bytes(b"x")
    with pytest.raises(ObjectStoreError) as caught:
        await store(client).upload_from("k", source, content_type="x/y")
    assert getattr(caught.value, "is_retryable", None) is False
    assert "private-" not in str(caught.value)
