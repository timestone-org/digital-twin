"""服务端工具提供方：提供服务端工具规格并按名称分派执行。"""

import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, cast

from ai_assistant.apps.chat.services.tools.catalog.formulas import (
    catalog_of as formula_catalog_of,
)
from ai_assistant.apps.chat.services.tools.catalog.modules import (
    catalog_of,
    detail_of,
)
from ai_assistant.apps.chat.services.tools.guides import describe_tool
from ai_assistant.apps.chat.services.tools.pagination import ToolPage
from ai_assistant.apps.chat.services.tools.points.resolve import (
    resolve_points,
    split_node_key,
)
from ai_assistant.apps.chat.services.tools.providers.client import ClientTools
from ai_assistant.apps.chat.services.tools.providers.knowledge import (
    KNOWLEDGE_SPECS,
)
from ai_assistant.apps.chat.services.tools.providers.memory import MEMORY_SPECS
from ai_assistant.apps.chat.services.tools.providers.server_specs import (
    SERVER_SPECS,
)
from ai_assistant.apps.chat.services.tools.skill_access import (
    load_skill,
    resource_answer,
)
from ai_assistant.apps.chat.skills import SkillCatalog, default_catalog
from ai_assistant.upstream import PlatformClient
from llmcore.tools.ports import UnknownTool
from llmcore.tools.shapes import ToolSpec

MAX_POINT_QUERY_CHARS = 300  # 点位查询关键词字符上限
_MODULE_TYPE = re.compile(r"[a-z][a-z0-9-]{0,63}")  # 模块类型名合法模式
ToolHandler = Callable[[dict[str, Any]], Awaitable[Any]]  # 工具异步处理函数类型


class UnknownServerTool(UnknownTool):
    """请求了不存在的服务端工具。"""


@dataclass(frozen=True)
class ServerTools:
    """服务端工具提供方。"""

    platform: PlatformClient | None = None
    headers: dict[str, str] = field(default_factory=dict[str, str])
    skills: SkillCatalog | None = None  # 部署技能目录

    name = "server"  # 注册表中的来源名

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回服务端工具规格。"""
        return SERVER_SPECS

    async def __call__(self, name: str, arguments: dict[str, Any]) -> Any:
        """按名称调用服务端工具。Args: name, arguments。"""
        return await self.run(name, arguments)

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """按工具名执行服务端工具。Args: name, arguments。"""
        run = self._handlers().get(name)
        if run is None:
            raise UnknownServerTool(f"没有这个工具：{name}")
        return await run(arguments)

    def _handlers(self) -> dict[str, ToolHandler]:
        """返回工具名到处理函数的映射。"""
        return {
            "skills.load": self._skill_answer,
            "skills.read_resource": self._resource_answer,
            "tools.describe": _tool_answer,
            "modules.catalog": self._modules,
            "points.list_sources": self._list_sources,
            "points.search": self._search_points,
            "points.detail": self._point_detail,
            "points.resolve": self._resolve_points,
            "dashboards.list": self._list_dashboards,
            "dashboard.validate": self._validate,
            "formula.catalog": self._formula_catalog,
            "formula.validate": self._check_formula,
            "formula.preview": self._try_formula,
            "datasets.list_tables": self._list_tables,
            "datasets.read_columns": self._read_saved_columns,
            "assets.search": self._search_assets,
        }

    async def _skill_answer(self, arguments: dict[str, Any]) -> Any:
        """加载指定技能的完整指令。Args: arguments。"""
        name = str(arguments.get("name") or "")
        skill = self._catalog().find(name)
        if skill is None:
            return {"ok": False, "reason": f"没有名为 {name} 的技能"}
        return load_skill(skill)

    async def _resource_answer(
        self, arguments: dict[str, Any]
    ) -> dict[str, object]:
        """读取指定技能的资源内容。Args: arguments。"""
        return await resource_answer(self._catalog().skills, arguments)

    def _catalog(self) -> SkillCatalog:
        """返回当前生效的技能目录。"""
        return self.skills or default_catalog()

    def _upstream(self) -> PlatformClient:
        """返回已配置的业务平台客户端。"""
        if self.platform is None:
            raise UnknownServerTool("本部署没有接上业务面，取不到点位")
        return self.platform

    async def _modules(self, arguments: dict[str, Any]) -> Any:
        """查询模块清单或单个模块详情。Args: arguments。"""
        wanted = _text_or_none(arguments.get("module_type"))
        client = self._upstream()
        if wanted is not None:
            if _MODULE_TYPE.fullmatch(wanted) is None:
                raise UnknownServerTool(
                    f"参数 module_type 不是合法的模块类型：{wanted}"
                )
            body = await client.read_module_type(self.headers, wanted)
            return detail_of(body, _text_or_none(arguments.get("preset")))
        body = await client.list_module_types(self.headers)
        return catalog_of(
            body, _text_or_none(arguments.get("keyword")), arguments
        )

    async def _list_sources(self, arguments: dict[str, Any]) -> Any:
        """分页列出采集数据源。Args: arguments。"""
        page = ToolPage.parse(arguments)
        query: dict[str, object] = {"page": page.page, "size": page.limit}
        keyword = _text_or_none(arguments.get("keyword"))
        if keyword:
            query["q"] = keyword
        body = await self._upstream().page_sources(self.headers, query)
        rows, total = _page_of(body)
        return {
            "sources": [_source_of(row) for row in rows[: page.limit]],
            **page.describe(total),
        }

    async def _search_points(self, arguments: dict[str, Any]) -> Any:
        """按关键词匹配采集点位候选。Args: arguments。"""
        keyword = _text_or_none(arguments.get("keyword"))
        if keyword is None:
            return {"points": [], "note": "请提供设备、位置与测量量"}
        if len(keyword) > MAX_POINT_QUERY_CHARS:
            raise ValueError("点位描述最多300字，请保留设备、位置与测量量")
        given = arguments.get("limit")
        limit = min(given, 12) if type(given) is int and given > 0 else 6
        result = await self._upstream().match_points(
            self.headers,
            keyword=keyword,
            source_id=_text_or_none(arguments.get("source_id")),
            limit=limit,
        )
        return {
            "points": [point.model_dump() for point in result.items],
            "mode": result.mode,
            "pending_count": result.pending_count,
            "note": result.note,
        }

    async def _formula_catalog(self, arguments: dict[str, Any]) -> Any:
        """查询台账公式函数目录。Args: arguments。"""
        body = await self._upstream().formula_functions(
            self.headers, _required_id(arguments, "table_id")
        )
        return formula_catalog_of(
            body, _text_or_none(arguments.get("keyword")), arguments
        )

    async def _check_formula(self, arguments: dict[str, Any]) -> Any:
        """校验公式语法、依赖与循环引用。Args: arguments。"""
        return await self._upstream().check_formula(
            self.headers,
            _required_id(arguments, "table_id"),
            _formula_body(arguments),
        )

    async def _try_formula(self, arguments: dict[str, Any]) -> Any:
        """使用样例值试算公式结果。Args: arguments。"""
        body = _formula_body(arguments)
        given = arguments.get("values")
        body["values"] = given if isinstance(given, dict) else {}
        return await self._upstream().try_formula(
            self.headers, _required_id(arguments, "table_id"), body
        )

    async def _validate(self, arguments: dict[str, Any]) -> Any:
        """校验大屏配置并返回问题列表。Args: arguments。"""
        return await self._upstream().validate_dashboard(
            self.headers, _required_id(arguments, "dashboard_id")
        )

    async def _list_dashboards(self, arguments: dict[str, Any]) -> Any:
        """分页列出当前用户可见的大屏。Args: arguments。"""
        page = ToolPage.parse(arguments)
        body = await self._upstream().list_dashboards(
            self.headers,
            keyword=_text_or_none(arguments.get("keyword")),
            project_id=_text_or_none(arguments.get("project_id")),
            window=(page.page, page.limit),
        )
        rows, total = _page_of(body)
        shown = rows[: page.limit]
        return {
            "dashboards": [_dashboard_of(row) for row in shown],
            **page.describe(total),
            "note": _list_note(
                len(shown), page.offset + len(shown) < total, total
            ),
        }

    async def _list_tables(self, arguments: dict[str, Any]) -> Any:
        """分页列出数据台账表。Args: arguments。"""
        page = ToolPage.parse(arguments)
        body = await self._upstream().list_dataset_tables(
            self.headers,
            keyword=_text_or_none(arguments.get("keyword")),
            window=(page.page, page.limit),
        )
        rows, total = _page_of(body)
        shown = rows[: page.limit]
        return {
            "tables": [_table_of(row) for row in shown],
            **page.describe(total),
            "note": _list_note(
                len(shown), page.offset + len(shown) < total, total
            ),
        }

    async def _read_saved_columns(self, arguments: dict[str, Any]) -> Any:
        """分页读取台账已保存的列定义。Args: arguments。"""
        rows = await self._upstream().list_dataset_columns(
            self.headers, _required_id(arguments, "table_id")
        )
        page = ToolPage.parse(arguments)
        columns = [_column_of(row) for row in rows]
        keyword = _text_or_none(arguments.get("keyword"))
        if keyword:
            columns = [
                row
                for row in columns
                if keyword.casefold()
                in f"{row.get('key')} {row.get('name')}".casefold()
            ]
        return {"columns": page.select(columns), **page.describe(len(columns))}

    async def _search_assets(self, arguments: dict[str, Any]) -> Any:
        """分页搜索素材库条目。Args: arguments。"""
        page = ToolPage.parse(arguments)
        limit = page.limit
        rows = await self._upstream().list_assets(
            self.headers,
            keyword=_text_or_none(arguments.get("keyword")),
            kind=_text_or_none(arguments.get("kind")),
            limit=limit + 1,
            offset=page.offset,
        )
        shown = rows[:limit]
        return {
            "assets": [_asset_of(row) for row in shown],
            **page.metadata(has_more=len(rows) > limit),
            "note": _list_note(len(shown), len(rows) > limit),
        }

    async def _resolve_points(self, arguments: dict[str, Any]) -> Any:
        """批量解析点位标识为可读信息。Args: arguments。"""
        return await resolve_points(
            self._upstream(), self.headers, arguments.get("node_keys")
        )

    async def _point_detail(self, arguments: dict[str, Any]) -> Any:
        """读取单个点位的完整配置。Args: arguments。"""
        source_id, code = _split_node_key(_required(arguments, "node_key"))
        row = await self._upstream().find_point(
            self.headers, source_id=source_id, code=code
        )
        if row is None:
            return {
                "point": None,
                "note": "没有这个点位；node_key 多半记岔了，"
                "用 points.search 重找，不要猜一个",
            }
        return {"point": _point_of(row)}


def _formula_body(arguments: dict[str, Any]) -> dict[str, Any]:
    """构建公式校验与试算请求体。Args: arguments。"""
    body: dict[str, Any] = {"formula": _required(arguments, "formula")}
    column_key = _text_or_none(arguments.get("column_key"))
    if column_key is not None:
        body["column_key"] = column_key
    return body


def _required(arguments: dict[str, Any], name: str) -> str:
    """读取并校验非空字符串参数。Args: arguments, name。"""
    given = _text_or_none(arguments.get(name))
    if given is None:
        raise UnknownServerTool(f"少了参数 {name}")
    return given


def _required_id(arguments: dict[str, Any], name: str) -> str:
    """读取并校验标识参数。Args: arguments, name。"""
    given = _required(arguments, name)
    try:
        return str(uuid.UUID(given))
    except ValueError as error:
        raise UnknownServerTool(f"参数 {name} 不是合法 id：{given}") from error


async def _tool_answer(arguments: dict[str, Any]) -> dict[str, object]:
    """查询指定工具的使用说明。Args: arguments。"""
    specs = (
        SERVER_SPECS + MEMORY_SPECS + KNOWLEDGE_SPECS + ClientTools().specs()
    )
    return describe_tool(specs, str(arguments.get("name") or ""))


def _source_of(row: object) -> dict[str, Any]:
    """整理数据源条目字段。Args: row。"""
    body = _as_body(row)
    return {
        "id": body.get("id"),
        "code": body.get("code"),
        "name": body.get("name"),
        "description": body.get("description"),
    }


def _dashboard_of(row: object) -> dict[str, Any]:
    """整理大屏条目字段。Args: row。"""
    body = _as_body(row)
    return {
        "id": body.get("id"),
        "name": body.get("name"),
        "project_id": body.get("project_id"),
        "updated_at": body.get("updated_at"),
    }


def _table_of(row: object) -> dict[str, Any]:
    """整理台账表条目字段。Args: row。"""
    body = _as_body(row)
    return {
        "id": body.get("id"),
        "code": body.get("code"),
        "name": body.get("name"),
        "collect_mode": body.get("collect_mode"),
        "collect_interval_ms": body.get("collect_interval_ms"),
    }


def _column_of(row: object) -> dict[str, Any]:
    """整理台账列条目字段。Args: row。"""
    body = _as_body(row)
    return {
        "key": body.get("key"),
        "name": body.get("name"),
        "data_type": body.get("data_type"),
        "unit": body.get("unit"),
        "source": body.get("source"),
        "node_key": body.get("node_key"),
        "formula": body.get("formula"),
    }


def _asset_of(row: object) -> dict[str, Any]:
    """整理素材条目字段。Args: row。"""
    body = _as_body(row)
    variants = body.get("variants")
    rows = cast("list[object]", variants) if isinstance(variants, list) else []
    return {
        "id": body.get("id"),
        "ref": body.get("ref"),
        "name": body.get("name"),
        "kind": body.get("kind"),
        "variants": [_variant_of(one) for one in rows],
    }


def _variant_of(row: object) -> dict[str, Any]:
    """整理素材变体状态字段。Args: row。"""
    body = _as_body(row)
    return {"variant": body.get("variant"), "status": body.get("status")}


def _point_of(row: object) -> dict[str, Any]:
    """整理点位详情字段。Args: row。"""
    body = _as_body(row)
    return {
        "node_key": body.get("node_key"),
        "source_id": body.get("source_id"),
        "code": body.get("code"),
        "name": body.get("name"),
        "unit": body.get("unit"),
        "data_type": body.get("data_type"),
        "address": body.get("address"),
        "sampling_interval_ms": body.get("sampling_interval_ms"),
        "deadband": body.get("deadband"),
        "archive_enabled": body.get("archive_enabled"),
        "archive_max_interval_ms": body.get("archive_max_interval_ms"),
        "archive_retention_days": body.get("archive_retention_days"),
    }


def _page_of(body: object) -> tuple[list[object], int]:
    """提取分页响应中的条目与总数。Args: body。"""
    page = _as_body(body)
    items = page.get("items")
    rows = cast("list[object]", items) if isinstance(items, list) else []
    total = page.get("total")
    return rows, total if isinstance(total, int) else len(rows)


def _list_note(shown: int, is_clipped: bool, total: int | None = None) -> str:
    """生成列表分页与截断说明。Args: shown, is_clipped, total。"""
    if is_clipped:
        head = f"共 {total} 条" if total is not None else "还有更多"
        return (
            f"{head}，本页列出前 {shown} 条；"
            "需要更多时保持筛选与limit不变，使用next_page继续查询"
        )
    if shown == 0:
        return "本页为空；第一页为空才表示当前筛选真的没有结果"
    if total is None:
        return f"本页 {shown} 条，已到末页"
    if total != shown:
        return f"共 {total} 条，本页 {shown} 条，已到末页"
    return f"共 {shown} 条，已全部列出"


def _split_node_key(node_key: str) -> tuple[str, str]:
    """拆分并校验点位标识。Args: node_key。"""
    parts = split_node_key(node_key)
    if parts is None:
        raise UnknownServerTool(
            f"node_key 形如 {{数据源id}}:{{点位编码}}，读不懂：{node_key}"
        )
    return parts


def _as_body(row: object) -> dict[str, object]:
    """将行对象规整为键值字典。Args: row。"""
    if not isinstance(row, dict):
        return {}
    return cast("dict[str, object]", row)


def _text_or_none(given: Any) -> str | None:
    """返回去首尾空白的字符串或空值。Args: given。"""
    if isinstance(given, str) and given.strip():
        return given.strip()
    return None
