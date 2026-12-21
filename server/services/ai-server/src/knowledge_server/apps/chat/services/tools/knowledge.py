"""提供知识库列表、检索与原文块读取的只读服务端工具。

参见 docs/KNOWLEDGE_CHAT_DESIGN.md §3、ADR-0035、ADR-0044。
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from knowledge_server.apps.chat.services import budget
from knowledge_server.apps.chat.services.citations import Cited, Ledger
from knowledge_server.apps.chat.services.scope import BaseScope
from knowledge_server.apps.knowledge.services import (
    HitOut,
    KnowledgeBaseNotFound,
    RetrievalUnavailable,
    SearchIn,
    chunk_service,
    library_service,
    search_service,
)
from knowledge_server.apps.knowledge.services.retrieval import (
    RetrievalStrategy,
)
from llmcore.tools.ports import UnknownTool
from llmcore.tools.shapes import (
    ToolSpec,
    integer_schema,
    object_schema,
    string_schema,
)

ToolHandler = Callable[[dict[str, Any]], Awaitable[Any]]
Sessions = Callable[[], Any]

LIST_BASES = "kb.list_bases"  # 列出知识库工具名
SEARCH = "kb.search"  # 检索知识库片段工具名
READ_CHUNK = "kb.read_chunk"  # 读取原文块及相邻块工具名

EMPTY_LIBRARY = (  # 选中知识库为空时的提示文本
    "当前选中的知识库还没有文档。请先上传资料，或切换到有资料的知识库。"
)
DEFAULT_LIMIT = 6  # 检索默认返回条数
MAX_LIMIT = 20  # 检索单次返回上限条数
MAX_BASES = 50  # 列表工具单次返回知识库上限
MAX_SNIPPET_CHARS = 1_200  # 单条召回片段默认最大字符数
NEIGHBOURS = 1  # 读取原文块时前后携带的相邻块数量

KNOWLEDGE_SPECS: tuple[ToolSpec, ...] = (  # 知识库服务端工具规格列表
    ToolSpec(
        name=LIST_BASES,
        description="列出会话范围内知识库及文档预览，库 ID 取自此结果。",
        parameters=object_schema({}, []),
        runs_on="server",
    ),
    ToolSpec(
        name=SEARCH,
        description=(
            "检索范围内知识库，base_id 取自 kb.list_bases；"
            "多短词默认6条，未命中重试，每条结论末必贴①②。"
        ),
        parameters=object_schema(
            {
                "base_id": string_schema("哪个库，取自 kb.list_bases"),
                "query": string_schema("要查什么，用人话描述"),
                "limit": integer_schema(
                    f"最多回几条，缺省 {DEFAULT_LIMIT}，上限 {MAX_LIMIT}"
                ),
            },
            ["base_id", "query"],
        ),
        runs_on="server",
    ),
    ToolSpec(
        name=READ_CHUNK,
        description=(
            "读召回块及相邻块；勿重复读同chunk_id，查他页改用kb.search。"
        ),
        parameters=object_schema(
            {"chunk_id": string_schema("哪一块，取自 kb.search 的回执")},
            ["chunk_id"],
        ),
        runs_on="server",
    ),
)


@dataclass(frozen=True)
class KnowledgeTools:
    """封装知识库只读工具的规格声明与执行逻辑。"""

    sessions: Sessions  # 数据库会话工厂
    strategies: tuple[RetrievalStrategy, ...]  # 可用检索策略集合
    scope: BaseScope  # 当前会话允许访问的知识库范围
    ledger: Ledger  # 当前回合引用角标账本
    result_chars: int = 0  # 单次检索回执字符预算，0 表示采用默认值

    name = "knowledge"  # 工具提供方注册名

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回本工具提供方声明的全部知识库工具规格。"""
        return KNOWLEDGE_SPECS

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """按名称分派并执行对应的知识库工具。

        Args: name, arguments。
        """
        run = self._handlers().get(name)
        if run is None:
            raise UnknownTool(f"没有这个工具：{name}")
        return await run(arguments)

    def _handlers(self) -> dict[str, ToolHandler]:
        """返回工具名称到处理方法的映射表。"""
        return {
            LIST_BASES: self._list_bases,
            SEARCH: self._search,
            READ_CHUNK: self._read_chunk,
        }

    async def _list_bases(self, arguments: dict[str, Any]) -> Any:
        """列出当前会话范围内的知识库及文档预览。

        Args: arguments。
        """
        del arguments
        async with self.sessions() as session:
            rows, total = await library_service.brief_bases(
                session, limit=MAX_BASES, only_ids=self.scope.ids()
            )
            return {
                "bases": [
                    {
                        "id": str(one.id),
                        "name": one.name,
                        "description": one.description,
                        "strategy": one.strategy,
                        "is_indexed": one.is_indexed,
                        "document_count": one.document_count,
                        "documents_preview": list(one.documents_preview),
                    }
                    for one in rows
                ],
                "total": total,
                "note": (
                    f"{_scope_note(self.scope)}库 id 只能从这里来。"
                    "可结合 document_count 与 documents_preview "
                    "判断库内资料范围；`is_indexed` 为假的库还没建过"
                    "向量索引，只能靠关键词命中。"
                ),
            }

    async def _search(self, arguments: dict[str, Any]) -> Any:
        """在会话范围内执行知识库检索并生成带角标的召回结果。

        Args: arguments。
        """
        base_id = _uuid(arguments, "base_id")
        self.scope.require(base_id)
        body = SearchIn(
            query=_text(arguments, "query"),
            limit=_limit(arguments.get("limit")),
        )
        async with self.sessions() as session:
            try:
                single = self.scope.ids() == (base_id,)
                if single and await library_service.is_empty(session, base_id):
                    return {
                        "hits": [],
                        "note": EMPTY_LIBRARY,
                        "empty_library": True,
                    }
                made = await search_service.search(
                    session, self.strategies, base_id, body
                )
                base = await library_service.read_base(session, base_id)
            except (KnowledgeBaseNotFound, RetrievalUnavailable) as error:
                raise UnknownTool(str(error)) from error
        per_hit = budget.snippet_chars(
            self.result_chars, body.limit, MAX_SNIPPET_CHARS
        )
        return {
            "hits": [
                _hit_of(one, base.name, self.ledger, per_hit)
                for one in made.hits
            ],
            "strategy": made.strategy,
            "note": search_note(made.note, bool(made.hits), made.is_complete),
        }

    async def _read_chunk(self, arguments: dict[str, Any]) -> Any:
        """读取指定知识块及其前后相邻块内容并记录引用角标。

        Args: arguments。
        """
        chunk_id = _uuid(arguments, "chunk_id")
        async with self.sessions() as session:
            found = await chunk_service.read_around(session, chunk_id)
            if found is None:
                raise UnknownTool("没有这一块；请重新用 kb.search 查找")
            self.scope.require(found.base_id)
            base = await library_service.read_base(session, found.base_id)
        location = found.citation_location()
        excerpt = budget.snippet_chars(self.result_chars, 1, MAX_SNIPPET_CHARS)
        marker = self.ledger.issue(
            Cited(
                marker="",
                chunk_id=chunk_id,
                document_id=found.document_id,
                document_title=found.document_title,
                base_name=base.name,
                heading_path=found.heading_path,
                where=location.label,
                page=location.page,
                page_end=location.page_end,
                text=found.text[:excerpt],
            )
        )
        return {
            "mark": marker,
            "chunk_id": str(chunk_id),
            "document_title": found.document_title,
            "heading_path": found.heading_path,
            "locator": found.locator,
            "before": list(found.before),
            "text": found.text,
            "after": list(found.after),
            "note": (
                "勿对同一 chunk_id 重复调 kb.read_chunk；"
                "若需查其他月份或章节，请改用新关键词调 kb.search。"
                f"引用本片段请在句末贴 {marker}。"
            ),
        }


def search_note(note: str, has_hits: bool, is_complete: bool) -> str:
    """在检索未命中时补充换词或跨源查询提示。

    Args: note, has_hits, is_complete。
    """
    if has_hits:
        return note
    hint = (
        "未命中片段；当前仅走关键词，请拆分为2–3个核心短词或换同义词重试，"
        "若库内无此类手册且涉及设备限值或运行读数，再查采集点位。"
        if not is_complete
        else "未命中片段；可换核心短词、设备型号或同义词再查一次。"
    )
    return f"{note}；{hint}" if note else hint


def _scope_note(scope: BaseScope) -> str:
    """生成描述当前会话知识库范围的提示文本。

    Args: scope。
    """
    if scope.bases is None:
        return "这次对话没有限定知识库，上面就是这套部署里全部的库。"
    gone = sum(1 for one in scope.bases if one.is_missing)
    tail = f"；另有 {gone} 个已经不存在、查不了。" if gone else "。"
    return (
        f"这次对话的范围被用户限定在 {len(scope.bases)} 个库，"
        f"上面列的就是范围内还在的那几个{tail}"
    )


def _hit_of(
    hit: HitOut, base_name: str, ledger: Ledger, snippet_chars: int
) -> dict[str, Any]:
    """将单条召回结果转换为工具输出结构并分配引用角标。

    Args: hit, base_name, ledger, snippet_chars（单条片段最大字符数）。
    """
    text = hit.text[:snippet_chars]
    return {
        "mark": ledger.mark(hit, base_name, text),
        "chunk_id": str(hit.chunk_id),
        "base_name": base_name,
        "document_title": hit.document_title,
        "locator": hit.locator.label,
        "heading_path": hit.heading_path,
        "text": text,
        "score": hit.score,
        "why": hit.why,
    }


def _text(arguments: dict[str, Any], name: str) -> str:
    """提取并校验工具入参中的非空字符串字段。

    Args: arguments, name。
    """
    given = arguments.get(name)
    if not isinstance(given, str) or not given.strip():
        raise UnknownTool(f"少了参数 {name}")
    return given.strip()


def _uuid(arguments: dict[str, Any], name: str) -> uuid.UUID:
    """提取并解析工具入参中的 UUID 字段。

    Args: arguments, name。
    """
    try:
        return uuid.UUID(_text(arguments, name))
    except ValueError as error:
        raise UnknownTool(f"{name} 不是一个合法的 id") from error


def _limit(given: object) -> int:
    """规整检索返回条数参数并限制在允许范围内。

    Args: given。
    """
    if not isinstance(given, int) or given < 1:
        return DEFAULT_LIMIT
    return min(given, MAX_LIMIT)
