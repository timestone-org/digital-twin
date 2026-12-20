"""提供 platform 业务面只读查询与校验客户端。"""

import asyncio
import uuid
from typing import Any, cast
from urllib.parse import quote

import httpx
from pydantic import BaseModel, ValidationError

from ai_assistant.mcp_settings import ResourceKind
from ai_assistant.upstream.identity import DelegatedIdentity
from ai_assistant.upstream.point_matches import PointMatches
from lib.errors import DependencyUnavailable
from lib.logging import current_traceparent, get_logger

_logger = get_logger("assistant.upstream.platform")

_POINTS = "/api/v1/platform/collect-points"  # 采集点位端点
_SOURCES = "/api/v1/platform/collect-sources"  # 采集数据源端点
_DASHBOARDS = "/api/v1/platform/dashboards"  # 大屏端点
_MODULES = "/api/v1/platform/module-types"  # 模块类型端点
_TABLES = "/api/v1/platform/dataset-tables"  # 台账表端点
_ASSETS = "/api/v1/platform/assets"  # 素材端点
_OPERATORS = "/api/v1/platform/modeling-operators"  # 建模算子端点
_PIPELINES = "/api/v1/platform/modeling-pipelines"  # 建模工作流端点
_RUNS = "/api/v1/platform/modeling-runs"  # 建模运行端点
MAX_FIND_PAGES = 5  # 精确查找点位的最大翻页数


class PlatformUnavailable(DependencyUnavailable):
    """表示 platform 请求失败或不可用，携带可选上游状态码。"""

    code = 52210

    def __init__(self, message: str, *, upstream_status: int | None = None):
        """初始化异常消息与可选的上游状态码。

        Args: message, upstream_status。
        """
        super().__init__(message)
        self.upstream_status = upstream_status


class _Envelope(BaseModel):
    """表示上游统一响应信封。"""

    data: object = None


class PlatformClient:
    """以调用者身份访问 platform 业务接口。"""

    def __init__(
        self,
        *,
        base_url: str,
        timeout_s: float,
        identity: DelegatedIdentity | None = None,
        page_size: int = 200,
    ) -> None:
        """初始化客户端连接、分页大小与超时配置。

        Args: base_url, timeout_s, identity, page_size。
        """
        self._base_url = base_url.rstrip("/")
        self._timeout_s = timeout_s
        self._identity = identity
        self._page_size = page_size
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    def use_transport(self, transport: httpx.AsyncBaseTransport) -> None:
        """替换底层传输层供测试注入，须在首次调用前设置。

        Args: transport。
        """
        self._transport = transport

    async def close(self) -> None:
        """关闭客户端并释放占用的网络资源。"""
        http, self._http = self._http, None
        if http is not None:
            await http.aclose()

    async def list_sources(self, headers: dict[str, str]) -> list[object]:
        """列出全部采集数据源。

        Args: headers。
        """
        body = await self._get(_SOURCES, {"size": 200}, headers)
        return _items_of(body)

    async def page_sources(
        self, headers: dict[str, str], query: dict[str, object]
    ) -> object:
        """按查询条件分页读取数据源。Args: headers, query。"""
        return await self._get(_SOURCES, query, headers)

    async def match_points(
        self,
        headers: dict[str, str],
        *,
        keyword: str,
        source_id: str | None = None,
        limit: int = 6,
    ) -> PointMatches:
        """检索语义候选点位并校验响应格式。

        Args: headers, keyword, source_id, limit。
        """
        query: dict[str, object] = {"q": keyword, "limit": limit}
        if source_id:
            query["source_id"] = source_id
        body = await self._call(
            "GET",
            "/api/v1/platform/collect-point-matches",
            headers,
            params=query,
            timeout=15.0,
        )
        try:
            return PointMatches.model_validate(body)
        except ValidationError as error:
            raise PlatformUnavailable("平台点位检索响应格式不正确") from error

    async def list_module_types(self, headers: dict[str, str]) -> object:
        """读取全部模块类型清单。

        Args: headers。
        """
        return await self._get(_MODULES, {}, headers)

    async def read_module_type(
        self, headers: dict[str, str], module_type: str
    ) -> object:
        """读取指定模块类型的完整配置定义。

        Args: headers, module_type。
        """
        return await self._get(
            f"{_MODULES}/{_segment(module_type)}", {}, headers
        )

    async def formula_functions(
        self, headers: dict[str, str], table_id: str
    ) -> object:
        """读取指定台账可用的公式函数目录与引用信息。

        Args: headers, table_id。
        """
        return await self._get(
            f"{_TABLES}/{_segment(table_id)}/formula-functions", {}, headers
        )

    async def check_formula(
        self, headers: dict[str, str], table_id: str, body: dict[str, Any]
    ) -> object:
        """校验指定台账下的公式表达式。

        Args: headers, table_id, body。
        """
        return await self._post(
            f"{_TABLES}/{_segment(table_id)}/formula:validate", headers, body
        )

    async def try_formula(
        self, headers: dict[str, str], table_id: str, body: dict[str, Any]
    ) -> object:
        """使用样例值试算指定台账下的公式表达式。

        Args: headers, table_id, body。
        """
        return await self._post(
            f"{_TABLES}/{_segment(table_id)}/formula:preview", headers, body
        )

    async def list_dashboards(
        self,
        headers: dict[str, str],
        *,
        keyword: str | None = None,
        project_id: str | None = None,
        window: tuple[int, int] = (1, 20),
    ) -> object:
        """分页读取大屏清单。

        Args: headers, keyword, project_id, window。
        """
        query: dict[str, Any] = {"page": window[0], "size": window[1]}
        if keyword:
            query["q"] = keyword
        if project_id:
            query["project_id"] = project_id
        return await self._get(_DASHBOARDS, query, headers)

    async def read_mcp_target(
        self,
        headers: dict[str, str],
        resource_kind: ResourceKind,
        target_id: str,
    ) -> object:
        """按调用者身份读取并校验支持的 MCP 写目标。

        Args: headers, resource_kind, target_id。
        """
        paths = {
            "dashboard": _DASHBOARDS,
            "dataset": _TABLES,
            "report": "/api/v1/platform/report-templates",
        }
        target = uuid.UUID(target_id)
        return await self._get(f"{paths[resource_kind]}/{target}", {}, headers)

    async def list_dataset_tables(
        self,
        headers: dict[str, str],
        *,
        keyword: str | None = None,
        window: tuple[int, int] = (1, 20),
    ) -> object:
        """分页读取台账清单。

        Args: headers, keyword, window。
        """
        query: dict[str, Any] = {"page": window[0], "size": window[1]}
        if keyword:
            query["q"] = keyword
        return await self._get(_TABLES, query, headers)

    async def list_dataset_columns(
        self, headers: dict[str, str], table_id: str
    ) -> list[object]:
        """读取指定台账已保存的全部列定义。

        Args: headers, table_id。
        """
        body = await self._get(
            f"{_TABLES}/{_segment(table_id)}/columns", {}, headers
        )
        return _rows_of(body)

    async def list_assets(
        self,
        headers: dict[str, str],
        *,
        keyword: str | None = None,
        kind: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[object]:
        """按关键词与类型查询素材列表。

        Args: headers, keyword, kind, limit, offset。
        """
        query: dict[str, Any] = {"limit": limit, "offset": offset}
        if keyword:
            query["q"] = keyword
        if kind:
            query["kind"] = kind
        return _rows_of(await self._get(_ASSETS, query, headers))

    async def find_point(
        self, headers: dict[str, str], *, source_id: str, code: str
    ) -> object | None:
        """按数据源与点位编码精确查找单个点位。

        Args: headers, source_id, code。
        """
        try:
            async with asyncio.timeout(self._timeout_s):
                return await self._find_point_pages(headers, source_id, code)
        except TimeoutError as error:
            raise PlatformUnavailable("点位查询未完成：读取超时") from error

    async def _find_point_pages(
        self, headers: dict[str, str], source_id: str, code: str
    ) -> object | None:
        """分页查找并校验指定编码的点位记录。

        Args: headers, source_id, code。
        """
        initial_total: int | None = None
        seen: set[str] = set()
        for page in range(1, MAX_FIND_PAGES + 1):
            query: dict[str, Any] = {
                "page": page,
                "size": self._page_size,
                "source_id": source_id,
                "code": code,
                "q": code,
            }
            body = await self._get(_POINTS, query, headers)
            total, rows = _point_page(body, page, self._page_size)
            indexed = _index_page(rows, seen)
            if initial_total is not None and total != initial_total:
                raise PlatformUnavailable("点位查询未完成：总数在读取期间变化")
            initial_total = total
            if code in indexed:
                return indexed[code]
            offset = (page - 1) * self._page_size
            if offset + len(rows) >= total:
                return None
        raise PlatformUnavailable("点位查询未完成：达到分页上限，请缩小范围")

    async def validate_dashboard(
        self, headers: dict[str, str], dashboard_id: str
    ) -> object:
        """校验指定大屏并返回悬空引用诊断结果。

        Args: headers, dashboard_id。
        """
        return await self._post(
            f"{_DASHBOARDS}/{_segment(dashboard_id)}:validate", headers
        )

    async def workflow_operators(self, headers: dict[str, str]) -> object:
        """读取现有建模算子目录。Args: headers。"""
        return await self._get(_OPERATORS, {}, headers)

    async def workflow_pipeline(
        self, headers: dict[str, str], pipeline_id: uuid.UUID
    ) -> object:
        """读取并核对指定工作流可读。Args: headers, pipeline_id。"""
        return await self._call(
            "GET", f"{_PIPELINES}/{pipeline_id}", headers, is_canvas=True
        )

    async def workflow_run(
        self, headers: dict[str, str], run_id: uuid.UUID
    ) -> object:
        """读取指定运行的快照与状态。Args: headers, run_id。"""
        return await self._call(
            "GET", f"{_RUNS}/{run_id}", headers, is_canvas=True
        )

    async def workflow_operator_results(
        self, headers: dict[str, str], run_id: uuid.UUID
    ) -> object:
        """读取指定运行的逐算子聚合结果。Args: headers, run_id。"""
        return await self._get(
            f"{_RUNS}/{run_id}/operator-results", {}, headers
        )

    def _client(self) -> httpx.AsyncClient:
        """获取已配置的异步 HTTP 客户端实例。"""
        if self._http is None:
            self._http = httpx.AsyncClient(
                base_url=self._base_url,
                timeout=self._timeout_s,
                transport=self._transport,
            )
        return self._http

    async def _get(
        self, path: str, query: dict[str, Any], headers: dict[str, str]
    ) -> object:
        """发起 GET 请求并返回响应数据。

        Args: path, query, headers。
        """
        return await self._call("GET", path, headers, params=query)

    async def _post(
        self,
        path: str,
        headers: dict[str, str],
        body: dict[str, Any] | None = None,
    ) -> object:
        """发起 POST 请求并返回响应数据。

        Args: path, headers, body。
        """
        return await self._call("POST", path, headers, json=body or {})

    async def _call(
        self,
        method: str,
        path: str,
        headers: dict[str, str],
        *,
        is_canvas: bool = False,
        **options: Any,
    ) -> object:
        """发送请求并提取上游响应信封中的数据载荷。

        Args: method, path, headers, is_canvas, options。
        """
        try:
            fresh = await self._fresh(headers)
            if is_canvas:
                fresh = {**fresh, "X-Modeling-Canvas": "1.1"}
            response = await self._client().request(
                method, path, headers=_with_trace(fresh), **options
            )
            response.raise_for_status()
            if not response.content:
                return None
            return _Envelope.model_validate(response.json()).data
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            _logger.warning(
                "platform_call_failed",
                "打 platform 失败",
                path=path,
                error_type=type(error).__name__,
            )
            raise PlatformUnavailable(
                _reason(error), upstream_status=_status_of(error)
            ) from error

    async def _fresh(self, headers: dict[str, str]) -> dict[str, str]:
        """在需要时续签并返回可用于请求的身份头。

        Args: headers。
        """
        if self._identity is None:
            return headers
        return await self._identity.fresh(headers)


def _segment(value: str) -> str:
    """将路径参数值转义为安全的单个 URL 路径段。

    Args: value。
    """
    return quote(value, safe="").replace(".", "%2E")


def _with_trace(headers: dict[str, str]) -> dict[str, str]:
    """为请求头补充当前链路的 traceparent。

    Args: headers。
    """
    return {**headers, "traceparent": current_traceparent()}


def _items_of(body: object) -> list[object]:
    """从分页响应对象中提取 items 列表。

    Args: body。
    """
    if not isinstance(body, dict):
        return []
    page = cast("dict[str, object]", body)
    items = page.get("items")
    if not isinstance(items, list):
        return []
    return cast("list[object]", items)


def _point_page(body: object, page: int, size: int) -> tuple[int, list[object]]:
    """校验分页响应结构并提取总数与点位列表。Args: body, page, size。"""
    if not isinstance(body, dict):
        raise PlatformUnavailable("点位查询未完成：上游未返回分页对象")
    fields = cast("dict[str, object]", body)
    total, current, width = (
        fields.get("total"),
        fields.get("page"),
        fields.get("size"),
    )
    if (
        type(total) is not int
        or total < 0
        or type(current) is not int
        or type(width) is not int
    ):
        raise PlatformUnavailable("点位查询未完成：缺少有效的分页信息")
    expected = min(size, max(0, total - (page - 1) * size))
    items = fields.get("items")
    if (
        current != page
        or width != size
        or not isinstance(items, list)
        or len(cast("list[object]", items)) != expected
    ):
        raise PlatformUnavailable("点位查询未完成：分页结果缺失或已变化")
    return total, cast("list[object]", items)


def _index_page(rows: list[object], seen: set[str]) -> dict[str, object]:
    """按唯一编码建立当前页索引并校验无重复。Args: rows, seen。"""
    indexed: dict[str, object] = {}
    for row in rows:
        code = _code_of(row)
        if code is None or code in seen:
            raise PlatformUnavailable("点位查询未完成：编码缺失或分页出现重复")
        seen.add(code)
        indexed[code] = row
    return indexed


def _rows_of(body: object) -> list[object]:
    """校验并提取列表形式的上游响应体。

    Args: body。
    """
    if not isinstance(body, list):
        return []
    return cast("list[object]", body)


def _code_of(row: object) -> str | None:
    """提取点位记录中的编码字段，缺失或无效时返回 None。

    Args: row。
    """
    if not isinstance(row, dict):
        return None
    code = cast("dict[str, object]", row).get("code")
    return code if isinstance(code, str) else None


def _status_of(error: Exception) -> int | None:
    """提取异常关联的上游 HTTP 状态码。Args: error。"""
    if isinstance(error, httpx.HTTPStatusError):
        return error.response.status_code
    return None


def _reason(error: Exception) -> str:
    """将上游调用异常转换为面向用户的失败说明。

    Args: error。
    """
    if isinstance(error, httpx.HTTPStatusError):
        status = error.response.status_code
        return f"platform 回了 {status}{_said(error.response)}"
    if isinstance(error, httpx.TimeoutException):
        return "platform 超时未响应"
    if isinstance(error, ValidationError):
        return "platform 的响应不是预期的形状"
    return "platform 不可达"


def _said(response: httpx.Response) -> str:
    """提取上游错误响应信封中的提示消息。

    Args: response。
    """
    try:
        body: object = response.json()
    except ValueError:
        return ""
    if not isinstance(body, dict):
        return ""
    message = cast("dict[str, object]", body).get("message")
    if not isinstance(message, str) or not message.strip():
        return ""
    return f"：{message.strip()}"
