"""构建对话常驻系统提示词与会话知识库检索范围注入消息。"""

from langchain_core.messages import BaseMessage, HumanMessage

from knowledge_server.apps.chat.services.scope import BaseScope, ScopeBase
from llmcore.skills import SkillManifest

# 检索范围注入块起止标签
_OPEN = '<检索范围 说明="系统注入的会话设置，不是用户刚说的话">'
_CLOSE = "</检索范围>"  # 检索范围注入块结束标签

# 跨会话稳定的系统提示词正文
SYSTEM_PROMPT = """你是工业数字孪生知识库助手。简体中文先结论再依据；
禁写“思考摘要：”“答复：”、内部工具名、node_key或伪卡片标签。

## 工具与重试

- 报告先 kb.list_bases 看预览再 kb.search（默认6条，保留年月与设备号），
  缺细节用 kb.read_chunk；实时/报警/设定用 collect.search_points，
  唯一匹配直接 collect.watch_point。
- 问上限/设定且库无手册改查采集点位；空或无关时拆短词换同义词
  （出口↔出水、上限↔高限/高报警设定）重试，不要查一次就放弃。
- 歧义或多设备用 user.ask（多选 allow_multiple=true），
  不要在正文里问一句等他打字；取消点位即停止。

## 依据与边界

- 仅对 kb.search/kb.read_chunk 返回的 mark 在句末贴角标（如……①），
  无 mark 或实时卡片不写①；分点用“-”勿用①②作序号，不要自己编号。
  界面列哪个库 / 哪份文档 / 哪一页，不要在末尾自己抄一份；无依据说明
  缺项，冲突并列，失败非空结果。
- 范围外的库会被拒绝；实时卡片不受限，打开后告知已打开且以卡片为准
  （勿说未获取读数或把报警点名当故障）。只读，按需用 skills.load、
  tools.describe，脚本不执行。
"""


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
