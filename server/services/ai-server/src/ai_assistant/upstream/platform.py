"""打 platform 业务面的瘦客户端。

⚠ 它**代表用户**说话：每次调用带上边缘注入的那组签名身份头，platform 按用户
自己的权限码判定。助手因此不是绕过权限的通道——它读不到用户本来读不到的东西。

⚠ 这一层**不重试**。一条链路只有一层负责重试，而那一层是编排层
（runtime-resilience §4.2）；在这里补一层会让一次超时变成三次，把上游的预算
悄悄用光。

⚠ 失败一律抛，不返回空清单。把「取不到点位」读成「没有点位」，会让助手对着
一屏它以为空的画布下结论。

⚠ 身份头在**发出去之前**过一次 `DelegatedIdentity`：一个回合能跑几分钟，而边缘
签的那组头只有几十秒，不续的话回合后半段每一次调用都是 401。续签只发生在这一层，
调用方拿着入站那组头一路传就行（`upstream/identity.py` 的文件头记着为什么）。
"""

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

_POINTS = "/api/v1/platform/collect-points"
_SOURCES = "/api/v1/platform/collect-sources"
_DASHBOARDS = "/api/v1/platform/dashboards"
_MODULES = "/api/v1/platform/module-types"
_TABLES = "/api/v1/platform/dataset-tables"
_ASSETS = "/api/v1/platform/assets"
_OPERATORS = "/api/v1/platform/modeling-operators"
_PIPELINES = "/api/v1/platform/modeling-pipelines"
_RUNS = "/api/v1/platform/modeling-runs"
# 按编码精确找点位时最多翻几页。⚠ 有上限：短编码能模糊匹配上几千条，
# 一次「看一个点位」不该变成几十次往返
MAX_FIND_PAGES = 5


class PlatformUnavailable(DependencyUnavailable):
    """platform 没答上来。

    `upstream_status` 是 platform 回的 HTTP 状态；超时与不可达时为 None。
    ⚠ 4xx 也走这一类，调用方要按真实状态答（如 403/404）时读它。
    """

    code = 52210

    def __init__(self, message: str, *, upstream_status: int | None = None):
        """Args: message, upstream_status。"""
        super().__init__(message)
        self.upstream_status = upstream_status


class _Envelope(BaseModel):
    """统一信封，本地只取 data。"""

    data: object = None


class PlatformClient:
    """构造不连网；连接池一个进程一份。"""

    def __init__(
        self,
        *,
        base_url: str,
        timeout_s: float,
        identity: DelegatedIdentity | None = None,
        page_size: int = 200,
    ) -> None:
        """按地址与超时初始化。

        ⚠ `identity` 不接的话身份头**原样发出**，回合跑过几十秒之后一律 401。
        它只在用例里可以是 None，装配一定接上，由契约测试守着。

        Args: base_url, timeout_s, identity（到期前换新的那一件）,
            page_size（一次拉多少条点位）。
        """
        self._base_url = base_url.rstrip("/")
        self._timeout_s = timeout_s
        self._identity = identity
        self._page_size = page_size
        # 传输层留成可替换的：用例验的是调用形状与失败处置，不是 httpx 本身
        self._transport: httpx.AsyncBaseTransport | None = None
        self._http: httpx.AsyncClient | None = None

    def use_transport(self, transport: httpx.AsyncBaseTransport) -> None:
        """换掉传输层。只给测试用；必须在第一次调用之前换。

        Args: transport。
        """
        self._transport = transport

    async def close(self) -> None:
        """关连接池。装了就要关，否则退出时留下一组还开着的 socket。"""
        http, self._http = self._http, None
        if http is not None:
            await http.aclose()

    async def list_sources(self, headers: dict[str, str]) -> list[object]:
        """列出全部采集数据源。

        Args: headers（要转发的身份头）。
        """
        body = await self._get(_SOURCES, {"size": 200}, headers)
        return _items_of(body)

    async def page_sources(
        self, headers: dict[str, str], query: dict[str, object]
    ) -> object:
        """按页读取数据源；Args: headers, query。"""
        return await self._get(_SOURCES, query, headers)

    async def match_points(
        self,
        headers: dict[str, str],
        *,
        keyword: str,
        source_id: str | None = None,
        limit: int = 6,
    ) -> PointMatches:
        """读取平台语义候选并校验响应。

        Args: headers, keyword, source_id, limit。
        """
        query: dict[str, object] = {"q": keyword, "limit": limit}
        if source_id:
            query["source_id"] = source_id
        # ⚠ 平台嵌入最长8秒，另留目录和数据库查询预算；普通业务请求仍用原超时。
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
        """取整份模块清单。

        ⚠ 它是**唯一的模块真源**：模块有什么配置字段、字段什么类型、有哪些
        可选值全在里面。没有它，助手要摆一个模块就只能凭印象填键名，而写错的
        键存得下去、也不报错，画面上表现为「配了没反应」。

        Args: headers。
        """
        return await self._get(_MODULES, {}, headers)

    async def read_module_type(
        self, headers: dict[str, str], module_type: str
    ) -> object:
        """取一个模块类型的完整清单。

        Args: headers, module_type。
        """
        return await self._get(
            f"{_MODULES}/{_segment(module_type)}", {}, headers
        )

    async def formula_functions(
        self, headers: dict[str, str], table_id: str
    ) -> object:
        """取一张台账能用的函数目录、可引用的列与表、公式库。

        Args: headers, table_id。
        """
        return await self._get(
            f"{_TABLES}/{_segment(table_id)}/formula-functions", {}, headers
        )

    async def check_formula(
        self, headers: dict[str, str], table_id: str, body: dict[str, Any]
    ) -> object:
        """校验一条公式。

        ⚠ 公式写错回的是 **200 + `is_ok=false`**，不是 HTTP 错误。把它当成
        调用失败的话，助手会以为是自己这一侧坏了，而真正该看的那句错在体里。

        Args: headers, table_id, body。
        """
        return await self._post(
            f"{_TABLES}/{_segment(table_id)}/formula:validate", headers, body
        )

    async def try_formula(
        self, headers: dict[str, str], table_id: str, body: dict[str, Any]
    ) -> object:
        """用一组样例值试算一条公式。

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
        """按窗口读取一页大屏清单。

        Args: headers, keyword（按名字模糊筛）, project_id（限定项目）。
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
        """使用实际调用者身份验证已支持的 MCP 写目标。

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
        """按窗口读取一页台账清单。

        Args: headers, keyword（按名称与编码模糊筛）。
        """
        query: dict[str, Any] = {"page": window[0], "size": window[1]}
        if keyword:
            query["q"] = keyword
        return await self._get(_TABLES, query, headers)

    async def list_dataset_columns(
        self, headers: dict[str, str], table_id: str
    ) -> list[object]:
        """一张台账已保存的全部列。集合有界，上游不分页。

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
        """按关键词与类型列素材，新的在前。上游不给总数，只给这一窗。

        Args: headers, keyword（按名字模糊筛）, kind（素材类型）, limit。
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
        """按 `(source_id, code)` 找那一个点位；没有就给 None。

        新平台按 `code` 精确筛选。旧平台忽略它，按 `q` 模糊查找，仍需逐页按原
        编码核对。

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
        """让 platform 自检一张大屏，列出全部悬空引用。

        Args: headers, dashboard_id。
        """
        return await self._post(
            f"{_DASHBOARDS}/{_segment(dashboard_id)}:validate", headers
        )

    async def workflow_operators(self, headers: dict[str, str]) -> object:
        """读取现有算子目录。Args: headers。"""
        return await self._get(_OPERATORS, {}, headers)

    async def workflow_pipeline(
        self, headers: dict[str, str], pipeline_id: uuid.UUID
    ) -> object:
        """核对工作流可读。Args: headers, pipeline_id。"""
        return await self._call(
            "GET", f"{_PIPELINES}/{pipeline_id}", headers, is_canvas=True
        )

    async def workflow_run(
        self, headers: dict[str, str], run_id: uuid.UUID
    ) -> object:
        """读取一轮运行的快照和状态。Args: headers, run_id。"""
        return await self._call(
            "GET", f"{_RUNS}/{run_id}", headers, is_canvas=True
        )

    async def workflow_operator_results(
        self, headers: dict[str, str], run_id: uuid.UUID
    ) -> object:
        """一次读取该运行的逐算子聚合结果。Args: headers, run_id。"""
        return await self._get(
            f"{_RUNS}/{run_id}/operator-results", {}, headers
        )

    def _client(self) -> httpx.AsyncClient:
        """一个进程一份，懒建。

        ⚠ 每次调用现造一个再关掉，等于每次都重新握一次 TCP 手，
        keep-alive 一次都用不上；懒建是因为装配跑在事件循环之外。
        """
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
        return await self._call("GET", path, headers, params=query)

    async def _post(
        self,
        path: str,
        headers: dict[str, str],
        body: dict[str, Any] | None = None,
    ) -> object:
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
        """发一次并从信封里取 data。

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
            # ⚠ 204 没有响应体：照常去解信封的话，一次**成功**的删除会被读成
            # 「响应不是预期的形状」，而调用方据此告诉用户没删掉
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
        """把快到期的身份头换成新的。没接续签件时原样交回。

        Args: headers。
        """
        if self._identity is None:
            return headers
        return await self._identity.fresh(headers)


def _segment(value: str) -> str:
    """把一段 id 转义成单个路径段。

    ⚠ 不转义的话 `?`、`#`、`/` 与 `..` 能让一段 id 改写整条路径，把只读调用
    拐到写端点上。

    Args: value。
    """
    # 点号也转：`quote` 留着它，而单独一段 `..` 会被当成上一级目录
    return quote(value, safe="").replace(".", "%2E")


def _with_trace(headers: dict[str, str]) -> dict[str, str]:
    """加上 traceparent。

    ⚠ 不带的话链路在「助手 → platform」这一跳断开，而那一跳正是「点位到底
    取没取到」的答案所在。

    Args: headers。
    """
    return {**headers, "traceparent": current_traceparent()}


def _items_of(body: object) -> list[object]:
    """从分页体里取 items；不是分页体就当空。

    ⚠ 逐层收窄而不是原样透传：信封里的 `data` 是 `object`，直接下标会把未知
    类型一路带进业务层，而 pyright strict 会在几个文件之外才报出来。

    Args: body。
    """
    if not isinstance(body, dict):
        return []
    # ⚠ 收窄一次而不是遍历重建：`isinstance(x, dict)` 从 `object` narrow 出来的
    # 是 `dict[Unknown, Unknown]`，遍历它的键值同样是未知的
    page = cast("dict[str, object]", body)
    items = page.get("items")
    if not isinstance(items, list):
        return []
    return cast("list[object]", items)


def _point_page(body: object, page: int, size: int) -> tuple[int, list[object]]:
    """确认页号、页大小和实际返回数量。Args: body, page, size。"""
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
    """按源内唯一编码检测跨页漂移。Args: rows, seen。"""
    indexed: dict[str, object] = {}
    for row in rows:
        code = _code_of(row)
        if code is None or code in seen:
            raise PlatformUnavailable("点位查询未完成：编码缺失或分页出现重复")
        seen.add(code)
        indexed[code] = row
    return indexed


def _rows_of(body: object) -> list[object]:
    """收下「data 直接就是数组」的响应体；不是数组就当空。

    Args: body。
    """
    if not isinstance(body, list):
        return []
    return cast("list[object]", body)


def _code_of(row: object) -> str | None:
    """取一行点位的编码，取不出就给 None。

    Args: row。
    """
    if not isinstance(row, dict):
        return None
    code = cast("dict[str, object]", row).get("code")
    return code if isinstance(code, str) else None


def _status_of(error: Exception) -> int | None:
    """上游回的 HTTP 状态；没回到响应时给 None。Args: error。"""
    if isinstance(error, httpx.HTTPStatusError):
        return error.response.status_code
    return None


def _reason(error: Exception) -> str:
    """给人看的失败原因。

    ⚠ 不带 URL 与密钥，只带异常类型与状态码：这句话会显示在界面上。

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
    """上游信封里那句话，取不出就不带。

    ⚠ 光一个状态码不够：400 的正文里指着是哪一个字段写错了，只报「回了 400」
    的话，调用方知道不行却不知道改哪儿，于是原样再试一次。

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
