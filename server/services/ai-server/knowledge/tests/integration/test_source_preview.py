"""验证平台来源试读的权限、读取上限和字段映射。"""

from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import replace

import httpx
import pytest
from integration.conftest import DbStack

PATH = "/api/v1/platform/dataset-tables"  # 测试用平台来源路径
# 试读测试默认来源配置
CONFIG = {"path": PATH, "id_field": "id", "title_field": "name"}

pytestmark = pytest.mark.requires_postgres


@pytest.fixture
async def source_urls(db_stack: DbStack) -> tuple[str, str]:
    """创建测试知识库并返回来源与试读接口地址。Args: db_stack。"""
    made = await db_stack.client.post(
        "/api/v1/knowledge/knowledge-bases", json={"name": "来源试读"}
    )
    assert made.status_code == 201
    base = made.json()["data"]["id"]
    url = f"/api/v1/knowledge/knowledge-bases/{base}/sources"
    return url, f"{url}:preview"


@asynccontextmanager
async def _offer(
    stack: DbStack, data: object, *, status: int = 200
) -> AsyncIterator[list[httpx.Request]]:
    """注入返回预设响应的平台来源桩客户端。Args: stack, data, status。"""
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """记录请求并返回预设平台响应。Args: request。"""
        requests.append(request)
        return httpx.Response(status, json={"code": 0, "data": data})

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(respond), base_url="http://platform-test"
    ) as platform:
        stack.app.state.container = replace(
            stack.app.state.container, platform=platform
        )
        yield requests


async def test_preview_reads_one_row_with_caller_and_registers_nothing(
    db_stack: DbStack, source_urls: tuple[str, str]
) -> None:
    """验证试读透传调用方身份读取单条样本且不登记来源。

    Args: db_stack, source_urls。
    """
    sources, preview = source_urls
    before = (await db_stack.client.get(sources)).json()["data"]
    row = {"id": 7, "name": "动力台账", "private_note": "未选择的字段"}
    async with _offer(db_stack, {"items": [row]}) as requests:
        answer = await db_stack.client.post(preview, json=CONFIG)
    assert answer.status_code == 200
    assert answer.json()["data"] == {
        "sample": {"id": "7", "title": "动力台账", "is_title_fallback": False}
    }
    (request,) = requests
    assert request.url.path == PATH
    assert request.url.params == httpx.QueryParams("page=1&size=1")
    assert (
        request.headers["X-Auth-Sig"] == db_stack.client.headers["X-Auth-Sig"]
    )
    after = (await db_stack.client.get(sources)).json()["data"]
    assert after == before


@pytest.mark.parametrize(
    ("data", "expected", "reason"),
    [
        ({"items": []}, 200, ""),
        ({"items": [], "next": None, "has_more": False}, 400, "游标"),
        ({"items": [{"name": "无标识"}]}, 400, "行标识"),
        ({"items": "非数组"}, 502, "格式"),
    ],
    ids=["empty", "cursor", "wrong-id", "malformed"],
)
async def test_preview_distinguishes_empty_and_wrong_configuration(
    db_stack: DbStack,
    source_urls: tuple[str, str],
    data: object,
    expected: int,
    reason: str,
) -> None:
    """验证试读区分空数据与错误配置或异常格式。

    Args: db_stack, source_urls, data, expected, reason。
    """
    async with _offer(db_stack, data):
        response = await db_stack.client.post(source_urls[1], json=CONFIG)
    assert response.status_code == expected
    value = response.json()
    if reason:
        assert reason in value["message"]
    else:
        assert value["data"] == {"sample": None}


async def test_preview_reports_upstream_denial(
    db_stack: DbStack, source_urls: tuple[str, str]
) -> None:
    """验证试读透传上游拒绝状态。Args: db_stack, source_urls。"""
    async with _offer(db_stack, None, status=403):
        response = await db_stack.client.post(source_urls[1], json=CONFIG)
    assert response.status_code == 403
    assert response.json()["code"] == 42314


async def test_preview_requires_management_permission(
    db_stack: DbStack,
    source_urls: tuple[str, str],
    sign: Callable[..., dict[str, str]],
) -> None:
    """验证试读接口要求管理权限。Args: db_stack, source_urls, sign。"""
    db_stack.client.headers.update(
        sign(codes=("knowledge:use", "dataset:view"))
    )
    async with _offer(db_stack, []) as requests:
        response = await db_stack.client.post(source_urls[1], json=CONFIG)
    assert response.status_code == 403
    assert requests == []


@pytest.mark.parametrize(
    ("path", "message"),
    [
        ("/internal/v1/config", "业务接口"),
        ("/api/v1/platform/dataset-tables/table-1/records", "游标"),
    ],
    ids=["private", "known-cursor"],
)
async def test_preview_rejects_paths_before_requesting_upstream(
    db_stack: DbStack, source_urls: tuple[str, str], path: str, message: str
) -> None:
    """验证试读在请求上游前拒绝非法来源路径。

    Args: db_stack, source_urls, path, message。
    """
    async with _offer(db_stack, []) as requests:
        response = await db_stack.client.post(
            source_urls[1], json={**CONFIG, "path": path}
        )
    assert response.status_code == 400
    assert message in response.json()["message"]
    assert requests == []


async def test_preview_uses_mapped_paging_and_indicates_title_fallback(
    db_stack: DbStack, source_urls: tuple[str, str]
) -> None:
    """验证试读按映射分页参数请求并标示标题回退。

    Args: db_stack, source_urls。
    """
    row = {"id": "example", "name": None}
    async with _offer(db_stack, [row]) as requests:
        response = await db_stack.client.post(
            source_urls[1],
            json={
                **CONFIG,
                "page_param": "pageNumber",
                "size_param": "perPage",
            },
        )
    assert response.status_code == 200
    assert response.json()["data"]["sample"] == {
        "id": "example",
        "title": "example",
        "is_title_fallback": True,
    }
    (request,) = requests
    assert request.url.params == httpx.QueryParams("pageNumber=1&perPage=1")
