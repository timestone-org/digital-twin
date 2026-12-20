"""按工作面、权限码与页面能力筛选本轮可见的工具与技能。"""

from collections.abc import Sequence

from ai_assistant.apps.chat.services.intent.client_contract import for_page
from ai_assistant.apps.chat.services.intent.gates import gates_for
from ai_assistant.apps.chat.services.intent.registry import narrow_all
from ai_assistant.apps.chat.services.tools.guides import with_guides
from ai_assistant.apps.chat.services.tools.mcp_policy import (
    CONFIRMATION_CAPABILITY,
)
from ai_assistant.apps.chat.services.tools.specs import TOOL_SPECS
from ai_assistant.apps.chat.skills import SkillManifest, skills_for
from llmcore.intent.ports import Allowed, TurnContext
from llmcore.tools.selection import specs_named
from llmcore.tools.shapes import ToolSpec

CORE_SERVER_TOOLS = (  # 通用核心服务端工具名
    "skills.load",
    "skills.read_resource",
    "tools.describe",
    "plan.write",
)
BUILTIN_CLIENT_TOOLS = ("user.ask",)  # 内建客户端工具名
REPORTED_ONLY_CLIENT_TOOLS = frozenset(  # 仅在页面上报后开放的客户端工具
    {
        "dashboard.list_nodes",
        "report.read_content",
        "report.replace_text",
        "twin.list_folders",
        "twin.list_entities",
        "twin.read_entity",
        "twin2d.read_config",
        "twin2d.patch_config",
        "twin2d.diagnose",
    }
)

CROSS_MODULE_MEMORY_TOOLS: tuple[str, ...] = (  # 跨工作面长期记忆工具名
    "memory.remember",
    "memory.search",
)

CROSS_MODULE_READ_TOOLS: tuple[str, ...] = (  # 跨工作面只读工具名
    "points.list_sources",
    "points.search",
    "points.detail",
    "points.resolve",
    "dashboards.list",
    "datasets.list_tables",
    "datasets.read_columns",
    "assets.search",
    "knowledge.list_bases",
    "knowledge.search",
    "knowledge.read_chunk",
)


def allowed_for(
    context: TurnContext, skills: tuple[SkillManifest, ...] | None = None
) -> Allowed:
    """计算本轮允许使用的工具名与技能名集合。

    Args: context, skills。
    """
    on_surface = skills_for(context.surface_kind) if skills is None else skills
    on_surface = tuple(
        skill
        for skill in on_surface
        if context.codes is None or set(skill.required_codes) <= context.codes
    )
    gated = narrow_all(
        context,
        Allowed(
            tools=frozenset(spec.name for spec in TOOL_SPECS),
            skills=frozenset(skill.name for skill in on_surface),
        ),
        gates_for(on_surface),
    )
    kept = tuple(one for one in on_surface if one.name in gated.skills)
    server_allowed = {
        *CORE_SERVER_TOOLS,
        *CROSS_MODULE_MEMORY_TOOLS,
        *CROSS_MODULE_READ_TOOLS,
        *(name for skill in kept for name in skill.server_tools),
    }
    declared_client = {name for skill in kept for name in skill.client_tools}
    client_allowed = declared_client - REPORTED_ONLY_CLIENT_TOOLS
    if context.client_tools is not None:
        client_allowed = set(context.client_tools) & {
            *declared_client,
            *BUILTIN_CLIENT_TOOLS,
        }
    named = {
        spec.name
        for spec in TOOL_SPECS
        if spec.name
        in (server_allowed if spec.runs_on == "server" else client_allowed)
    }
    return Allowed(tools=frozenset(named) & gated.tools, skills=gated.skills)


def specs_for(
    surface_kind: str,
    client_tools: Sequence[str] | None,
    codes: frozenset[str] | None = None,
    extra: Sequence[ToolSpec] = (),
    skills: tuple[SkillManifest, ...] | None = None,
) -> tuple[ToolSpec, ...]:
    """返回本轮可下发给模型的工具规格列表。

    Args: surface_kind, client_tools, codes, extra, skills。
    """
    allowed = allowed_for(
        TurnContext(
            surface_kind=surface_kind,
            client_tools=None if client_tools is None else tuple(client_tools),
            codes=codes,
        ),
        skills,
    )
    confirmation_enabled = (
        client_tools is not None and CONFIRMATION_CAPABILITY in client_tools
    )
    supported = tuple(
        spec
        for spec in extra
        if spec.runs_on == "server" or confirmation_enabled
    )
    return (
        tuple(
            with_guides(for_page(spec, client_tools))
            for spec in specs_named(TOOL_SPECS, allowed.tools)
        )
        + supported
    )
