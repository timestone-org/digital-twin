"""验证外部平台数据源的路径校验、响应解包、身份续签与错误处理契约。"""

import uuid
from collections.abc import Callable, Mapping
from typing import Any, cast

import httpx
import pytest

from knowledge_server.apps.knowledge.errors import (
    SourceAccessDenied,
    SourceIdentityExpired,
)
from knowledge_server.apps.knowledge.models.document import TITLE_MAX_LENGTH
from knowledge_server.apps.knowledge.schemas.source_config import (
    PlatformSourceConfig,
    check_platform_source_path,
)
from knowledge_server.apps.knowledge.services import sync_service
from knowledge_server.apps.knowledge.services.sources import (
    PLATFORM_KIND,
    DiscoveredItem,
    DiscoveredPage,
    KnowledgeSource,
    PlatformSource,
    SourceUnavailable,
)
from knowledge_server.apps.knowledge.services.sources import (
    platform_source as platform_source_module,
)
from knowledge_server.apps.knowledge.services.sources.platform_source import (
    PAGE_SIZE,
)
from lib.errors import AppError, DependencyUnavailable, ValidationFailed
from lib.stream import StreamGroup, StreamLike
from lib.testing.fake_objectstore import FakeObjectStore


def _client(
    handler: Callable[[httpx.Request], httpx.Response],
) -> httpx.AsyncClient:
    """创建挂载模拟传输层的异步客户端。Args: handler。"""
    return httpx.AsyncClient(
        base_url="http://platform",
        transport=httpx.MockTransport(handler),
    )


def _enveloped(rows: list[dict[str, Any]]) -> httpx.Response:
    """构造带统一信封的分页响应。Args: rows。"""
    return httpx.Response(
        200, json={"code": 0, "message": "ok", "data": {"items": rows}}
    )


def _source(
    handler: Callable[[httpx.Request], httpx.Response],
    headers: Mapping[str, str] | None = None,
) -> PlatformSource:
    """构造连接模拟上游的平台数据源。Args: handler, headers。"""
    return PlatformSource(client=_client(handler), headers=headers or {})


async def test_it_reads_the_repo_wide_envelope() -> None:
    """验证数据源可解析仓库统一响应信封。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回包含单行记录的信封响应。Args: request。"""
        del request
        return _enveloped([{"row_id": "1", "值": 65}])

    page = await _source(handler).discover({"path": "/api/v1/platform/x"}, None)
    assert len(page.items) == 1
    assert page.items[0].external_ref == "1"


async def test_a_bare_array_payload_also_reads() -> None:
    """验证数据源兼容解析数组形态响应体。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回数组形态的响应。Args: request。"""
        del request
        return httpx.Response(200, json={"code": 0, "data": [{"row_id": "1"}]})

    page = await _source(handler).discover({"path": "/x"}, None)
    assert len(page.items) == 1


async def test_the_content_comes_back_with_the_item() -> None:
    """验证发现结果携带条目正文并过滤空字段。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回含空字段的记录响应。Args: request。"""
        del request
        return _enveloped([{"row_id": "1", "出口温度": 65, "空的": None}])

    page = await _source(handler).discover({"path": "/x"}, None)
    body = page.items[0].content.decode("utf-8")
    assert "出口温度：65" in body
    assert "空的" not in body


async def test_the_title_carries_a_suffix() -> None:
    """验证提取标题自动补全文件后缀。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回含标题字段的记录响应。Args: request。"""
        del request
        return _enveloped([{"row_id": "1", "name": "冷却水"}])

    page = await _source(handler).discover(
        {"path": "/x", "title_field": "name"}, None
    )
    assert page.items[0].title == "冷却水.md"


@pytest.mark.parametrize(
    "name",
    ["说明" * 600, "  \n  ", "第一行\n第二行"],
    ids=["long", "blank", "multiline"],
)
async def test_a_long_or_odd_title_still_fits_the_column(name: str) -> None:
    """验证超长、空白及多行标题均被规范化至列宽约束内。Args: name。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回带指定标题值的记录响应。Args: request。"""
        del request
        return _enveloped([{"row_id": "1", "name": name}])

    page = await _source(handler).discover(
        {"path": "/x", "title_field": "name"}, None
    )
    title = page.items[0].title
    assert len(title) <= TITLE_MAX_LENGTH
    assert title.endswith(".md")
    assert "\n" not in title
    assert title.strip() != ".md"


async def test_a_full_url_is_refused() -> None:
    """验证数据源拒绝传入完整外部地址。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回空记录列表响应。Args: request。"""
        del request
        return _enveloped([])

    with pytest.raises(AppError, match="平台路径") as caught:
        await _source(handler).discover(
            {"path": "http://192.168.0.1/admin"}, None
        )
    assert caught.value.code == 40001
    assert caught.value.http_status == 400
    assert caught.value.is_retryable is False


async def test_an_upstream_error_is_retryable() -> None:
    """验证上游服务不可用错误标记为可重试。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回上游不可用状态。Args: request。"""
        del request
        return httpx.Response(503)

    with pytest.raises(SourceUnavailable) as caught:
        await _source(handler).discover({"path": "/x"}, None)
    assert caught.value.is_retryable is True


async def test_the_identity_headers_are_forwarded_verbatim() -> None:
    """验证身份签名请求头被原样转发至上游。"""
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求头并返回空列表。Args: request。"""
        seen.update(dict(request.headers))
        return _enveloped([])

    await _source(handler, {"X-Auth-Sig": "abc"}).discover({"path": "/x"}, None)
    assert seen["x-auth-sig"] == "abc"


async def test_a_full_page_means_there_is_more() -> None:
    """验证满页结果返回下一页游标。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回满页记录响应。Args: request。"""
        del request
        return _enveloped([{"row_id": str(one)} for one in range(PAGE_SIZE)])

    page = await _source(handler).discover({"path": "/x"}, None)
    assert page.cursor == "2"


async def test_a_short_page_means_the_end() -> None:
    """验证不足一页的结果返回空游标表示结束。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回单条记录响应。Args: request。"""
        del request
        return _enveloped([{"row_id": "1"}])

    page = await _source(handler).discover({"path": "/x"}, "3")
    assert page.cursor is None


async def test_fetch_refuses_instead_of_returning_nothing() -> None:
    """验证单独拉取操作明确报错且不泄漏内部引用。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回空记录列表响应。Args: request。"""
        del request
        return _enveloped([])

    with pytest.raises(AppError) as caught:
        await _source(handler).fetch({}, "private-item-ref")
    assert caught.value.code == 52302
    assert caught.value.is_retryable is False
    assert "private-" not in str(caught.value)


def test_it_satisfies_the_source_protocol() -> None:
    """验证平台数据源满足统一来源协议与配置要求。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """返回空记录列表响应。Args: request。"""
        del request
        return _enveloped([])

    made = _source(handler)
    assert isinstance(made, KnowledgeSource)
    assert made.kind == PLATFORM_KIND


@pytest.mark.parametrize(
    ("status", "expected_status", "expected_code", "is_retryable"),
    [
        (401, 401, 42315, False),
        (403, 403, 42314, False),
        (400, 502, 52302, False),
        (404, 502, 52302, False),
        (410, 502, 52302, False),
        (422, 502, 52302, False),
        (501, 502, 52302, False),
        (505, 502, 52302, False),
        (408, 502, 52301, True),
        (429, 502, 52301, True),
        (500, 502, 52301, True),
        (502, 502, 52301, True),
        (503, 502, 52301, True),
        (504, 502, 52301, True),
    ],
)
async def test_upstream_errors_are_safe_domain_responses(
    status: int, expected_status: int, expected_code: int, is_retryable: bool
) -> None:
    """验证上游错误码映射为安全领域错误。

    Args: status, expected_status, expected_code, is_retryable。
    """

    def handler(_request: httpx.Request) -> httpx.Response:
        """返回指定错误状态与敏感响应体。Args: _request。"""
        return httpx.Response(status, text="private-upstream-body")

    async with _client(handler) as client:
        source = PlatformSource(client=client, headers={})
        with pytest.raises(AppError) as caught:
            await source.discover({"path": "/private-platform-path"}, None)
    assert caught.value.http_status == expected_status
    assert caught.value.code == expected_code
    assert caught.value.is_retryable is is_retryable
    assert "private-" not in str(caught.value)


@pytest.mark.parametrize(
    "error_type",
    [
        httpx.ReadTimeout,
        httpx.ConnectError,
        httpx.ReadError,
        httpx.RemoteProtocolError,
    ],
)
async def test_transport_failure_is_safe_without_retrying(
    error_type: type[httpx.TransportError],
) -> None:
    """验证可重试传输异常不重复请求且脱敏。Args: error_type。"""
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求并抛出指定传输异常。Args: request。"""
        requests.append(request)
        raise error_type("private-transport-details", request=request)

    async with _client(handler) as client:
        source = PlatformSource(client=client, headers={})
        with pytest.raises(SourceUnavailable) as caught:
            await source.discover({"path": "/private-platform-path"}, None)
    assert len(requests) == 1
    assert caught.value.http_status == 502
    assert caught.value.is_retryable is True
    assert "private-" not in str(caught.value)


async def test_an_invalid_upstream_url_is_not_retryable() -> None:
    """验证非法上游地址错误不可重试且脱敏。"""

    def handler(_request: httpx.Request) -> httpx.Response:
        """抛出非法地址异常。Args: _request。"""
        raise httpx.InvalidURL("private-invalid-url-details")

    async with _client(handler) as client:
        source = PlatformSource(client=client, headers={})
        with pytest.raises(AppError) as caught:
            await source.discover({"path": "/private-platform-path"}, None)
    assert caught.value.code == 52302
    assert caught.value.is_retryable is False
    assert "private-" not in str(caught.value)


@pytest.mark.parametrize(
    "error_type", [httpx.UnsupportedProtocol, httpx.LocalProtocolError]
)
async def test_a_permanent_transport_error_is_not_retryable(
    error_type: type[httpx.TransportError],
) -> None:
    """验证永久性传输错误不可重试且脱敏。Args: error_type。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """抛出指定永久性传输异常。Args: request。"""
        raise error_type("private-protocol-details", request=request)

    async with _client(handler) as client:
        source = PlatformSource(client=client, headers={})
        with pytest.raises(AppError) as caught:
            await source.discover({"path": "/private-platform-path"}, None)
    assert caught.value.code == 52302
    assert caught.value.is_retryable is False
    assert "private-" not in str(caught.value)


class _StubIdentity:
    """按页返回新签名头，或在设定时抛出续签失败。"""

    def __init__(self, *, error: Exception | None = None) -> None:
        """初始化续签调用记录与预设错误。Args: error。"""
        self.calls: list[dict[str, str]] = []
        self._error = error

    async def fresh(self, headers: dict[str, str]) -> dict[str, str]:
        """返回更新后的签名头或抛出预设异常。Args: headers。"""
        self.calls.append(dict(headers))
        if self._error is not None:
            raise self._error
        return {**headers, "X-Auth-Sig": f"sig-{len(self.calls)}"}


async def test_platform_source_refreshes_identity_headers_per_page() -> None:
    """验证跨页同步在每页请求前刷新委托身份头。"""
    seen_signatures: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录签名头并返回满页响应。Args: request。"""
        seen_signatures.append(request.headers["X-Auth-Sig"])
        return _enveloped([{"row_id": str(one)} for one in range(PAGE_SIZE)])

    refresher = _StubIdentity()
    async with _client(handler) as client:
        source = PlatformSource(
            client=client,
            headers={"X-Auth-Sig": "stale"},
            identity=refresher,
        )
        first = await source.discover({"path": "/api/v1/platform/x"}, None)
        second = await source.discover(
            {"path": "/api/v1/platform/x"}, first.cursor
        )
    assert first.cursor == "2"
    assert second.cursor == "3"
    assert seen_signatures == ["sig-1", "sig-2"]


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (401, SourceIdentityExpired),
        (403, SourceAccessDenied),
        (503, SourceUnavailable),
    ],
)
async def test_identity_refresh_failure_maps_to_source_error(
    status: int, expected: type[AppError]
) -> None:
    """验证身份续签失败映射为对应来源错误。Args: status, expected。"""
    cause = httpx.HTTPStatusError(
        "auth rejected",
        request=httpx.Request("GET", "http://auth/internal"),
        response=httpx.Response(status),
    )
    failure = DependencyUnavailable("auth unavailable")
    failure.__cause__ = cause
    refresher = _StubIdentity(error=failure)
    async with _client(lambda _request: _enveloped([])) as client:
        source = PlatformSource(
            client=client,
            headers={"X-Auth-Sig": "stale"},
            identity=refresher,
        )
        with pytest.raises(expected):
            await source.discover({"path": "/api/v1/platform/x"}, None)


class _PagedStubSource:
    """按游标持续返回单条记录的测试分页数据源。"""

    kind: str = PLATFORM_KIND

    def __init__(self) -> None:
        """初始化已读页数统计。"""
        self.pages_read = 0

    async def discover(
        self, config: Mapping[str, Any], cursor: str | None
    ) -> DiscoveredPage:
        """返回包含单条记录与下一页游标的结果。Args: config, cursor。"""
        del config
        self.pages_read += 1
        page = int(cursor) if cursor else 1
        item = DiscoveredItem(
            external_ref=f"row-{page}",
            title=f"doc-{page}.md",
            media_type="text/markdown",
            byte_size=3,
            content=b"abc",
        )
        return DiscoveredPage(items=(item,), cursor=str(page + 1))

    async def fetch(self, config: Mapping[str, Any], ref: str) -> Any:
        """断言同步流程不调用单独拉取接口。Args: config, ref。"""
        del config, ref
        raise AssertionError("unexpected fetch")


async def test_sync_prepare_stops_when_duration_budget_elapsed() -> None:
    """验证同步跨页达到时间预算时提前停止并保留游标。"""
    ticks = iter([0.0, 95.0])
    source = _PagedStubSource()
    deps = sync_service.SyncDeps(
        sources=(source,),
        store=FakeObjectStore(),
        stream=cast(StreamLike, object()),
        group=StreamGroup(stream="s", group="g", consumer="c"),
        max_pages=20,
        max_duration_s=90.0,
        monotonic=lambda: next(ticks),
    )
    state = sync_service._SourceState(
        id=uuid.uuid4(),
        base_id=uuid.uuid4(),
        kind=PLATFORM_KIND,
        config={},
        cursor=None,
        synced_at=None,
    )
    keys: list[str] = []
    batch = await sync_service._prepare(deps, state, keys)
    assert source.pages_read == 1
    assert len(batch.documents) == 1
    assert batch.cursor == "2"


async def test_preview_validates_path_once_and_discover_still_validates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证试读仅执行一次路径校验且发现流程仍校验原始配置路径。

    Args: monkeypatch。
    """
    checked: list[str] = []

    def _spy(path: str) -> httpx.URL:
        """记录路径校验次数并委托真实校验函数。Args: path。"""
        checked.append(path)
        return check_platform_source_path(path)

    monkeypatch.setattr(
        platform_source_module, "check_platform_source_path", _spy
    )

    def handler(request: httpx.Request) -> httpx.Response:
        """返回单条样例记录。Args: request。"""
        del request
        return _enveloped([{"row_id": "r1", "name": "台账"}])

    source = _source(handler)
    preview = await source.preview(
        PlatformSourceConfig(
            path="/api/v1/platform/dataset-tables", title_field="name"
        )
    )
    assert preview.sample is not None
    assert preview.sample.id == "r1"
    assert checked == ["/api/v1/platform/dataset-tables"]

    checked.clear()
    await source.discover({"path": "/api/v1/platform/dataset-tables"}, None)
    assert checked == ["/api/v1/platform/dataset-tables"]

    for bad_path, keyword in (
        ("/internal/v1/config", "业务接口"),
        ("/api/v1/platform/dataset-tables/t1/records", "游标"),
        ("/api/v1/auth/users", "业务接口"),
    ):
        with pytest.raises(ValidationFailed, match=keyword) as caught:
            await source.preview(PlatformSourceConfig(path=bad_path))
        assert caught.value.http_status == 400
