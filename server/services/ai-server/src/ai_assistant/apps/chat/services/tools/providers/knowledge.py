"""知识库只读工具：列库、检索与分块原文续读。"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, cast

from ai_assistant.apps.chat.services.tools.pagination import (
    ToolPage,
    page_properties,
)
from ai_assistant.upstream import KnowledgeClient
from llmcore.tools.ports import UnknownTool
from llmcore.tools.shapes import (
    ToolSpec,
    integer_schema,
    object_schema,
    string_schema,
)

ToolHandler = Callable[[dict[str, Any]], Awaitable[Any]]

DEFAULT_LIMIT = 6  # 默认检索返回条数
MAX_LIMIT = 20  # 单次检索返回条数上限
MAX_SNIPPET_CHARS = 1_200  # 单条召回正文字符上限

KNOWLEDGE_SPECS: tuple[ToolSpec, ...] = (  # 知识库工具规格
    ToolSpec(
        name="knowledge.read_chunk",
        description="按知识库与原块身份续读被截断的证据；保留出处，按next_offset读到has_more=false。块不存在时重新检索。",
        parameters=object_schema(
            {
                "base_id": string_schema("检索所用的知识库id"),
                "chunk_id": string_schema("knowledge.search返回的chunk_id"),
                "offset": {
                    "type": "integer",
                    "minimum": 0,
                    "description": "首次为0，续读取next_offset",
                },
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 8000,
                    "description": "正文字符数，默认4000，上限8000",
                },
            },
            ["base_id", "chunk_id"],
        ),
        runs_on="server",
    ),
    ToolSpec(
        name="knowledge.list_bases",
        description=(
            "列出这个人看得见的知识库。**检索之前先列一次**——库 id 只能从"
            "这里来，凭印象填一个多半是 404。"
            "⚠ 一个都没有不等于这套部署没接知识库，也可能是这个人没有权限。"
        ),
        parameters=object_schema(page_properties(), []),
        runs_on="server",
    ),
    ToolSpec(
        name="knowledge.search",
        description=(
            "在一个知识库里检索资料。"
            "⚠ **一次只问一件事**：把「A 的上限是多少，另外 B 怎么保养」拆成"
            "两次检索，混在一句里两边都召不准。"
            "⚠ 设备编号、型号、标准号（如 K1_TMT_HOT、GB/T 4728）**原样写进"
            "查询**：它们在语义上几乎没有区分度，只能靠字面命中。"
            "⚠ 召回不足时**换个说法再查一轮**（换同义词、去掉限定、只留编号），"
            "不要拿半份资料下结论。"
            "⚠ 每条回执带 `document_title` 与 `locator`，答复里每句结论后面"
            "要挂上它们——指不出出处的答案，用户没法核对，也就不敢用。"
        ),
        parameters=object_schema(
            {
                "base_id": string_schema("哪个库，取自 knowledge.list_bases"),
                "query": string_schema("要查什么，用人话描述"),
                "limit": integer_schema(
                    f"最多回几条，缺省 {DEFAULT_LIMIT}，上限 {MAX_LIMIT}"
                ),
            },
            ["base_id", "query"],
        ),
        runs_on="server",
    ),
)


@dataclass(frozen=True)
class KnowledgeTools:
    """知识库只读工具提供方。"""

    client: KnowledgeClient | None = None
    headers: dict[str, str] = field(default_factory=dict[str, str])

    name = "knowledge"  # 注册表中的来源名

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回知识库工具规格。"""
        return KNOWLEDGE_SPECS

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """按工具名执行知识库工具。Args: name, arguments。"""
        run = self._handlers().get(name)
        if run is None:
            raise UnknownTool(f"没有这个工具：{name}")
        return await run(arguments)

    def _handlers(self) -> dict[str, ToolHandler]:
        """返回工具名到处理函数的映射。"""
        return {
            "knowledge.list_bases": self._list_bases,
            "knowledge.search": self._search,
            "knowledge.read_chunk": self._read_chunk,
        }

    def _upstream(self) -> KnowledgeClient:
        """返回已配置的知识库客户端。"""
        if self.client is None:
            raise UnknownTool(
                "这套部署没有接知识库，请检查知识库模块和工具配置"
            )
        return self.client

    async def _list_bases(self, arguments: dict[str, Any]) -> Any:
        """分页列出当前用户可见的知识库。Args: arguments。"""
        page = ToolPage.parse(arguments)
        made = await self._upstream().list_bases(
            self.headers, page=page.page, size=page.limit
        )
        rows = _items_of(made)
        return {
            "bases": [
                {
                    "id": str(one.get("id", "")),
                    "name": str(one.get("name", "")),
                    "description": str(one.get("description", "")),
                    "document_count": one.get("document_count", 0),
                }
                for one in rows[: page.limit]
            ],
            **page.describe(_total_of(made, len(rows))),
            "note": (
                "需要更多时使用next_page继续查询。库 id 只能从这里来。"
                "一个都没有时，先问用户这套部署有没有"
                "建过知识库，别自己编一个 id。"
            ),
        }

    async def _search(self, arguments: dict[str, Any]) -> Any:
        """在指定知识库中检索资料。Args: arguments。"""
        base_id = _identifier(arguments, "base_id")
        made = await self._upstream().search(
            self.headers,
            base_id,
            {
                "query": _text(arguments, "query"),
                "limit": _limit(arguments.get("limit")),
                "strategy": "hybrid",
            },
        )
        return _search_result(made)

    async def _read_chunk(self, arguments: dict[str, Any]) -> object:
        """分页续读知识库分块原文。Args: arguments。"""
        return await self._upstream().read_chunk(
            self.headers,
            _identifier(arguments, "base_id"),
            _identifier(arguments, "chunk_id"),
            window=(arguments.get("offset", 0), arguments.get("limit", 4000)),
        )


def _search_result(made: object) -> dict[str, Any]:
    """整理检索结果并保留说明信息。Args: made。"""
    if not isinstance(made, dict):
        return {"hits": [], "note": "知识库回了一个读不懂的形状"}
    body = cast("dict[str, Any]", made)
    hits = body.get("hits")
    rows = cast("list[Any]", hits) if isinstance(hits, list) else []
    return {
        "hits": [
            _hit_of(cast("dict[str, Any]", one))
            for one in rows
            if isinstance(one, dict)
        ],
        "strategy": body.get("strategy", ""),
        "rounds": body.get("rounds", 0),
        "is_complete": body.get("is_complete") is True,
        "note": body.get("note", ""),
    }


def _hit_of(row: dict[str, Any]) -> dict[str, Any]:
    """将单条检索命中整理为对外结构。Args: row。"""
    locator = row.get("locator")
    where = ""
    if isinstance(locator, dict):
        where = str(cast("dict[str, Any]", locator).get("label", ""))
    text = str(row.get("text", ""))
    is_truncated = len(text) > MAX_SNIPPET_CHARS
    return {
        "document_id": row.get("document_id", ""),
        "chunk_id": row.get("chunk_id", ""),
        "document_title": row.get("document_title", ""),
        "locator": where,
        "heading_path": row.get("heading_path", ""),
        "text": text[:MAX_SNIPPET_CHARS],
        "is_truncated": is_truncated,
        "total_chars": len(text),
        "next_offset": MAX_SNIPPET_CHARS if is_truncated else None,
        "score": row.get("score", 0),
        "why": row.get("why", ""),
    }


def _items_of(made: object) -> list[dict[str, Any]]:
    """提取响应中的条目列表。Args: made。"""
    if not isinstance(made, dict):
        return []
    items = cast("dict[str, Any]", made).get("items")
    if not isinstance(items, list):
        return []
    return [one for one in cast("list[Any]", items) if isinstance(one, dict)]


def _text(arguments: dict[str, Any], name: str) -> str:
    """读取并校验非空字符串参数。Args: arguments, name。"""
    given = arguments.get(name)
    if not isinstance(given, str) or not given.strip():
        raise UnknownTool(f"少了参数 {name}")
    return given.strip()


def _identifier(arguments: dict[str, Any], name: str) -> str:
    """验证资源标识并取其标准 UUID 形式。Args: arguments, name。"""
    given = _text(arguments, name)
    try:
        return str(uuid.UUID(given))
    except ValueError as error:
        raise UnknownTool(f"参数 {name} 不是合法 id") from error


def _limit(given: object) -> int:
    """规范化检索条数上限。Args: given。"""
    if not isinstance(given, int) or given < 1:
        return DEFAULT_LIMIT
    return min(given, MAX_LIMIT)


def _total_of(made: object, fallback: int) -> int:
    """提取响应总数或使用回退值。Args: made, fallback。"""
    if isinstance(made, dict):
        total = cast("dict[str, object]", made).get("total")
        if type(total) is int:
            return total
    return fallback
