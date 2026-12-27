"""验证完整回合中按需拉取技能与交接客户端工具的端到端流程契约。"""

from typing import Any

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
)

from ai_assistant.apps.chat.services.memory.prompt import build_system_prompt
from ai_assistant.apps.chat.services.tools.execution import ToolExecutor
from ai_assistant.apps.chat.services.tools.providers.server import ServerTools
from ai_assistant.apps.chat.services.tools.specs import specs_named
from ai_assistant.apps.chat.skills import default_catalog, find_skill
from ai_assistant.llm import GuardedModel
from ai_assistant.llm.ports import ModelChoice
from lib.resilience import CircuitBreaker
from llmcore.testing import ScriptedChat, run_turn, tool_call
from llmcore.turn.loop import TurnDeps

SURFACE = "dashboard-editor"  # 测试用工作面标识
# 回合可用工具名
TOOLS = ("skills.load", "points.search", "dashboard.write_binding")


def _asks(tool: str, call_id: str, /, **arguments: Any) -> AIMessage:
    """构造包含单次工具调用的模型消息。

    Args: tool, call_id, arguments。
    """
    return AIMessage(
        content="", tool_calls=[tool_call(tool, call_id, **arguments)]
    )


def _deps(model: BaseChatModel) -> TurnDeps:
    """构造包含默认工具集与指定模型的测试回合依赖。

    Args: model。
    """

    async def source(_choice: ModelChoice) -> BaseChatModel:
        """返回预设的测试模型实例。

        Args: _choice。
        """
        return model

    specs = specs_named(TOOLS)
    return TurnDeps(
        model=GuardedModel(source=source, breaker=CircuitBreaker(name="model")),
        specs=specs,
        run_tool=ToolExecutor(specs, default_catalog().skills, ServerTools()),
    )


def _opening() -> list[BaseMessage]:
    """构造回合起始的系统提示与用户提问消息。"""
    return [
        SystemMessage(content=build_system_prompt(SURFACE)),
        HumanMessage(content="把 1 号机组的出口温度绑到那个数值卡上"),
    ]


async def test_the_model_pulls_the_skill_before_it_acts() -> None:
    """验证模型先加载技能正文再交出客户端写操作待办。"""
    model = ScriptedChat(
        script=[
            AIMessage(
                content="",
                tool_calls=[
                    tool_call("skills.load", "s1", name="dashboard-binding"),
                    tool_call(
                        "dashboard.write_binding",
                        "too-early",
                        node_id="n1",
                        field_key="itemValues[0].value",
                        node_key="src:K1_TMT_HOT_T_PI",
                    ),
                ],
            ),
            _asks(
                "dashboard.write_binding",
                "w1",
                node_id="n1",
                field_key="itemValues[0].value",
                node_key="src:K1_TMT_HOT_T_PI",
            ),
        ]
    )
    outcome = await run_turn(_deps(model), _opening())

    second_round = model.seen[1]
    body = "\n".join(str(message.content) for message in second_round)
    assert "## 工作顺序" in body

    assert outcome.is_waiting is True
    assert outcome.pending[0].name == "dashboard.write_binding"
    assert outcome.pending[0].call_id == "w1"


async def test_the_pulled_body_is_the_one_on_disk() -> None:
    """验证加载到的技能正文与磁盘上的内容一致。"""
    model = ScriptedChat(
        script=[
            _asks("skills.load", "s1", name="dashboard-binding"),
            AIMessage(content="看完了"),
        ]
    )
    await run_turn(_deps(model), _opening())

    skill = find_skill("dashboard-binding")
    assert skill is not None
    body = "\n".join(str(m.content) for m in model.seen[1])
    assert "不许瞎绑" in skill.instructions()
    assert "不许瞎绑" in body


async def test_the_steps_read_as_a_story_the_user_can_follow() -> None:
    """验证多轮工具调用的步骤记录保持完整的执行序列。"""
    model = ScriptedChat(
        script=[
            _asks("skills.load", "s1", name="dashboard-binding"),
            _asks("points.search", "p1", keyword="出口温度"),
            AIMessage(content="没找到，换个词试试"),
        ]
    )
    outcome = await run_turn(_deps(model), _opening())

    assert [(step.kind, step.name) for step in outcome.steps] == [
        ("model", "model"),
        ("server_tool", "skills.load"),
        ("model", "model"),
        ("server_tool", "points.search"),
        ("model", "model"),
    ]


async def test_an_unknown_tool_does_not_end_the_turn() -> None:
    """验证未实现工具触发失败后回合仍可继续完成。"""
    model = ScriptedChat(
        script=[
            _asks("points.search", "p1", keyword="温度"),
            AIMessage(content="那个工具没有，我换一个说法"),
        ]
    )
    outcome = await run_turn(_deps(model), _opening())

    failed = [step for step in outcome.steps if step.state == "failed"]
    assert len(failed) == 1
    assert outcome.reply == "那个工具没有，我换一个说法"
