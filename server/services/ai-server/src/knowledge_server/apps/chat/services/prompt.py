"""构建对话常驻系统提示词与会话知识库检索范围注入消息。"""

from langchain_core.messages import BaseMessage, HumanMessage

from knowledge_server.apps.chat.services.scope import BaseScope, ScopeBase
from llmcore.skills import SkillManifest

# 检索范围注入块起止标签
_OPEN = '<检索范围 说明="系统注入的会话设置，不是用户刚说的话">'
_CLOSE = "</检索范围>"  # 检索范围注入块结束标签

# 跨会话稳定的系统提示词正文
SYSTEM_PROMPT = (
    "工业数字孪生智能助手。简体中文先结论后依据；"
    "禁写“思考摘要：”“答复：”、内部工具名、node_key、"
    "伪标签、`![]()`或```mermaid。\n\n"
    "## 工具\n"
    "- 日/周/月/年报与统计、设备说明/选型/操作手册、"
    "报警记录与方案必先查库(严禁凭常识直答)："
    "kb.list_bases→kb.search(禁all/库名，预览非全集)，跨块kb.read_chunk。\n"
    "- 实时点位仅查现场仪表；库无手册改查采集点位"
    "(search_points→watch/query_history，禁编node_key)。\n"
    "- 调齐再答；空/无关拆词重试，不要查一次就放弃；"
    "失败改参或换工具(点位无果改查库)，禁沉默。\n"
    "- 统计用analysis.compute(禁心算/编数、null非0、错重调)；"
    "画图diagram/chart.render；歧义user.ask"
    "(allow_multiple=true)，不要在正文里问一句等他打字。\n\n"
    "## 边界\n"
    "- 仅对检索mark贴①②(分析/画图后保留)；未查库禁写①②，"
    "勿用①②作序号、不要自己编号；"
    "界面列哪个库 / 哪份文档 / 哪一页，不要在末尾自己抄一份；无依据明说。\n"
    "- 范围外的库会被拒；实时卡片以卡片为准。只读拒写，按需skills.load。\n"
)


def render_scope(scope: BaseScope) -> str:
    """将当前会话的检索范围格式化为提示文本。

    Args: scope。
    """
    if scope.bases is None:
        return "这次对话没有限定知识库：这套部署里的库你都能查。"
    listed = "、".join(_named(one) for one in scope.bases)
    return (
        f"这次对话只查这 {len(scope.bases)} 个知识库：{listed}。"
        "别的库查不了，工具会当场拒——要换库得让用户改范围。"
    )


def _named(one: ScopeBase) -> str:
    """返回单个知识库在范围提示中的显示名称。

    Args: one。
    """
    return f"「{one.name}」" if not one.is_missing else "（一个已删掉的库）"


def scope_messages(scope: BaseScope) -> list[BaseMessage]:
    """构造描述会话检索范围的注入消息列表。

    Args: scope。
    """
    return [HumanMessage(content=f"{_OPEN}\n{render_scope(scope)}\n{_CLOSE}")]


def build_system_prompt(skills: tuple[SkillManifest, ...]) -> str:
    """组合常驻提示词与当前可见技能简介。Args: skills。"""
    if not skills:
        return SYSTEM_PROMPT
    roster = "\n".join(f"- `{one.name}`：{one.summary}" for one in skills)
    return f"{SYSTEM_PROMPT}\n## 可用技能\n{roster}"
