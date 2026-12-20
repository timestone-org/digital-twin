"""提供窗口外历史消息的摘要折叠、复用判断、序列化与消息构造能力。"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, cast

from langchain_core.messages import (
    BaseMessage,
    HumanMessage,
    SystemMessage,
)

from lib.logging import get_logger
from llmcore import (
    ModelChoice,
    ModelDisabled,
    ModelRejected,
    ModelUnavailable,
)
from llmcore.deltas import text_of
from llmcore.memory.ports import HistoryRow, Summary
from llmcore.turn.ports import Responder

_logger = get_logger("chat.summarize")

# 摘要起始标签
_OPEN = '<早前对话摘要 说明="系统折叠的更早那一截，不是用户说的话">'
_CLOSE = "</早前对话摘要>"  # 摘要消息结束标签
_SUMMARY_MARKER = "llmcore_summary"  # 摘要消息元数据标记

MAX_FOLD_CHARS = 24_000  # 折叠输入字符上限
MAX_SUMMARY_CHARS = 2_000  # 折叠输出字符上限

# 摘要折叠系统提示词
_FOLD_PROMPT = """把下面这段更早的对话折成一段摘要，供后续对话接着用。

- 只留**结论与既定口径**：查到的点位与它们的编码、定下的命名与单位、用户
  明确要过或否过的做法、已经改完的那些。
- 过程一律删掉：调了哪个工具、试了几次、中间报了什么错。
- 用户说的与助手推断的分开写。把助手的猜测写成用户的要求，是这段摘要唯一
  真正有害的错法。
- 已有摘要在最前面时，把新的这一截**并进去**，不要另起一段复述它。
- 中文，不超过 800 字，不要标题，不要开场白。"""


@dataclass(frozen=True)
class NullSummarizer:
    """表示不执行摘要折叠的空实现。"""

    async def fold(
        self,
        dropped: Sequence[HistoryRow],  # noqa: ARG002  # 协议要求保留签名
        through_seq: int,  # noqa: ARG002  # 协议要求保留签名
        previous: Summary | None,  # noqa: ARG002  # 协议要求保留签名
    ) -> Summary | None:
        """始终返回 None 表示未生成摘要。

        Args: dropped, through_seq, previous。
        """
        return None


@dataclass(frozen=True)
class ModelSummarizer:
    """基于摘要模型执行历史消息折叠的实现。"""

    model: Responder
    # 摘要调用所属配置档
    profile: str

    @property
    def choice(self) -> ModelChoice:
        """返回用于摘要折叠的模型选择。"""
        return ModelChoice(kind="summary", profile=self.profile)

    async def fold(
        self,
        dropped: Sequence[HistoryRow],
        through_seq: int,
        previous: Summary | None,
    ) -> Summary | None:
        """将脱落历史消息折叠为摘要；无有效内容或调用失败时返回 None。

        Args: dropped, through_seq, previous。
        """
        body = _fold_input(dropped, previous)
        if not body:
            return None
        try:
            answer = await self.model.respond(
                choice=self.choice,
                messages=[
                    SystemMessage(content=_FOLD_PROMPT),
                    HumanMessage(content=body),
                ],
                tools=(),
            )
        except (ModelDisabled, ModelUnavailable, ModelRejected) as error:
            _logger.warning(
                "summary_fold_failed",
                "摘要折叠失败，本轮不更新摘要",
                through_seq=through_seq,
                reason=type(error).__name__,
            )
            return None
        text = text_of(answer)[:MAX_SUMMARY_CHARS].strip()
        if not text:
            return None
        return Summary(
            through_seq=through_seq, text=text, model=stamp_of(self.choice)
        )


def stamp_of(choice: ModelChoice) -> str:
    """生成模型选择对应的摘要来源标识。

    Args: choice。
    """
    return f"{choice.profile}:{choice.kind}"


def reuse(
    stored: Summary | None, through_seq: int, stamp: str
) -> Summary | None:
    """判断已有摘要在指定边界与来源标识下是否可继续复用。

    Args: stored, through_seq, stamp。
    """
    if stored is None:
        return None
    if stored.through_seq != through_seq or stored.model != stamp:
        return None
    return stored


def messages_of(summary: Summary | None) -> list[BaseMessage]:
    """将摘要封装为历史消息列表；无摘要时返回空列表。

    Args: summary。
    """
    if summary is None:
        return []
    return [
        HumanMessage(
            content=f"{_OPEN}\n\n{summary.text}\n\n{_CLOSE}",
            response_metadata={_SUMMARY_MARKER: True},
        )
    ]


def is_summary_message(message: BaseMessage) -> bool:
    """判断消息是否为本模块生成的摘要消息。Args: message。"""
    return (
        isinstance(message, HumanMessage)
        and message.response_metadata.get(_SUMMARY_MARKER) is True
    )


def as_json(summary: Summary) -> dict[str, Any]:
    """将摘要对象转为可持久化的字典。

    Args: summary。
    """
    return {
        "through_seq": summary.through_seq,
        "text": summary.text,
        "model": summary.model,
    }


def stored_of(body: object) -> Summary | None:
    """从持久化数据还原摘要对象；格式无效时返回 None。

    Args: body。
    """
    if not isinstance(body, dict):
        return None
    given = cast("dict[str, object]", body)
    through = given.get("through_seq")
    text = given.get("text")
    if not isinstance(through, int) or not isinstance(text, str) or not text:
        return None
    return Summary(
        through_seq=through, text=text, model=str(given.get("model") or "")
    )


def _fold_input(dropped: Sequence[HistoryRow], previous: Summary | None) -> str:
    """构造供摘要折叠使用的文本输入。

    Args: dropped, previous。
    """
    edge = previous.through_seq if previous is not None else 0
    fresh = [row for row in dropped if row.seq >= edge]
    lines = [_line_of(row) for row in fresh]
    body = "\n".join(one for one in lines if one)
    head = ""
    if previous is not None:
        head = f"【已有摘要】\n{previous.text}\n\n【新的这一截】\n"
    if not (head + body).strip():
        return ""
    room = MAX_FOLD_CHARS - len(head)
    if room <= 0:
        return head[:MAX_FOLD_CHARS]
    return head + body[-room:]


def _line_of(row: HistoryRow) -> str:
    """将单条非工具历史消息格式化为单行文本。

    Args: row。
    """
    if row.role == "tool":
        return ""
    text = str(row.content_json.get("text") or "").strip()
    if not text:
        return ""
    who = "用户" if row.role == "user" else "助手"
    return f"{who}：{text}"
