"""长期记忆工具：保存与检索当前用户的长期记忆条目。"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from ai_assistant.apps.chat.services.memory.ports import (
    Knowledge,
    LongTermStore,
)
from lib.auth.edge_headers import HEADER_USER_ID
from llmcore.tools.ports import UnknownTool
from llmcore.tools.shapes import (
    ToolSpec,
    integer_schema,
    object_schema,
    string_schema,
)

ToolHandler = Callable[[dict[str, Any]], Awaitable[Any]]  # 工具异步处理函数类型

MAX_TITLE_CHARS = 200  # 标题最大字符数
MAX_BODY_CHARS = 2000  # 正文最大字符数
DEFAULT_LIMIT = 5  # 默认检索条数
MAX_LIMIT = 20  # 单次检索条数上限

MEMORY_SPECS: tuple[ToolSpec, ...] = (  # 长期记忆工具规格
    ToolSpec(
        name="memory.remember",
        description=(
            "把用户交代的一条**长期口径**记下来，以后每次对话都查得到。"
            "用户说「记住…」「以后都按…来」「这个项目里 X 指的是 Y」时用它。"
            "⚠ 只记**跨会话仍然成立**的东西：本项目的命名口径、用户的偏好、"
            "现场的约定。这一轮的中间结论不要记——它下一句话就可能变，"
            "而记岔了的口径会被以后每一轮当成事实。"
            "⚠ 记之前先 `memory.search` 查一次：同一件事记两遍，"
            "以后召回出来的是两条互相打架的口径。"
            "⚠ 本部署没接嵌入档时**仍然记得住**，但暂时检索不到——"
            "回执会如实说，那时要转告用户。"
        ),
        parameters=object_schema(
            {
                "title": string_schema(
                    "一句话标题，以后按它认出这条；如「1 号机组的别名」"
                ),
                "body": string_schema("正文：把口径说清楚，越具体越好"),
            },
            ["title", "body"],
        ),
        runs_on="server",
    ),
    ToolSpec(
        name="memory.search",
        description=(
            "查本人记过的长期口径。**动手之前先查一次**——用户上次交代过的"
            "命名、单位、约定都在这里，凭空再问一遍会显得没记性。"
            "⚠ 查不到不等于没有：本部署没接嵌入档时这里恒为空，回执会说清。"
        ),
        parameters=object_schema(
            {
                "query": string_schema("要查什么，用人话描述"),
                "limit": integer_schema(
                    f"最多回几条，缺省 {DEFAULT_LIMIT}，上限 {MAX_LIMIT}"
                ),
            },
            ["query"],
        ),
        runs_on="server",
    ),
)


@dataclass(frozen=True)
class MemoryTools:
    """长期记忆工具提供方。"""

    store: LongTermStore | None = None
    headers: dict[str, str] = field(default_factory=dict[str, str])

    name = "memory"  # 注册表中的来源名

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回长期记忆工具规格。"""
        return MEMORY_SPECS

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """按工具名执行长期记忆工具。Args: name, arguments。"""
        run = self._handlers().get(name)
        if run is None:
            raise UnknownTool(f"没有这个工具：{name}")
        return await run(arguments)

    def _handlers(self) -> dict[str, ToolHandler]:
        """返回工具名到处理函数的映射。"""
        return {
            "memory.remember": self._remember,
            "memory.search": self._search,
        }

    async def _remember(self, arguments: dict[str, Any]) -> Any:
        """保存当前用户的长期记忆条目。Args: arguments。"""
        store = self._store()
        owner = self._owner()
        title = _text(arguments, "title")[:MAX_TITLE_CHARS]
        body = _text(arguments, "body")[:MAX_BODY_CHARS]
        found = await store.remember(
            Knowledge(scope="user", owner_id=owner, title=title, body=body)
        )
        ranked = found.is_searchable
        return {
            "ok": True,
            "id": found.id,
            "is_searchable": ranked,
            "note": (
                "已保存，可在当前模型的记忆检索中使用。"
                if ranked
                else "文本已保存，但当前模型的向量尚未就绪，暂时检索不到；"
                "嵌入恢复后会在检索时补算。"
            ),
        }

    async def _search(self, arguments: dict[str, Any]) -> Any:
        """检索当前用户的长期记忆。Args: arguments。"""
        store = self._store()
        owner = self._owner()
        query = _text(arguments, "query")
        limit = _limit(arguments.get("limit"))
        report = await store.search_report(query, "user", owner, limit)
        return {
            "hits": [
                {
                    "id": one.id,
                    "title": one.title,
                    "body": one.body,
                    "score": round(one.score, 4),
                }
                for one in report.hits
            ],
            "is_complete": report.is_complete,
            "note": report.note
            or (
                "仅检索本人最近2000条中与当前模型一致的向量；"
                "每次最多补算20条，按语义相似度排序，分数不是正确概率。"
                if store.can_rank
                else "⚠ 本部署没接嵌入档，长期记忆检索用不了——"
                "这里恒为空，不代表用户没记过东西。"
            ),
        }

    def _store(self) -> LongTermStore:
        """返回已配置的长期记忆存储。"""
        if self.store is None:
            raise UnknownTool(
                "长期记忆还没接上仓储：`build_registry` 没拿到 `sessions`"
            )
        return self.store

    def _owner(self) -> str:
        """从身份头提取当前归属用户标识。"""
        wanted = HEADER_USER_ID.lower()
        for name, value in self.headers.items():
            if name.lower() == wanted and value.strip():
                return value.strip()
        raise UnknownTool("这一次请求没有身份头，记不了也查不了")


def _text(arguments: dict[str, Any], name: str) -> str:
    """读取并校验非空字符串参数。Args: arguments, name。"""
    given = arguments.get(name)
    if not isinstance(given, str) or not given.strip():
        raise UnknownTool(f"少了参数 {name}")
    return given.strip()


def _limit(given: object) -> int:
    """规范化检索条数上限。Args: given。"""
    if not isinstance(given, int) or given < 1:
        return DEFAULT_LIMIT
    return min(given, MAX_LIMIT)
