"""模型调用前的上下文投影压缩与容量上报。"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.tools import BaseTool
from openai import OpenAIError

from ai_assistant.apps.chat.errors import ChatContextTooLarge
from ai_assistant.apps.chat.services.context_budget import (
    bounded_fold,
    required_messages,
    rows_of,
    split_messages,
    text_tokens,
    tokens_of,
)
from ai_assistant.apps.chat.services.context_tags import (
    STATE_SLOT,
    model_messages,
)
from llmcore.deltas import DeltaChannel, DeltaSink
from llmcore.errors import ModelRejected, detail_of
from llmcore.memory import Summarizer, Summary, summarize
from llmcore.output.payloads import ContextPayload
from llmcore.ports import ModelChoice
from llmcore.skills import SkillManifest
from llmcore.skills.context import restored_from_messages
from llmcore.turn.ports import Responder

DELTA_USAGE_STEP_TOKENS = 128  # 流式输出容量上报步长


@dataclass
class ContextModel:
    """管理回合内的上下文容量控制、摘要压缩与用量上报。"""

    model: Responder
    summarizer: Summarizer
    max_tokens: int
    report: Callable[[ContextPayload], None]
    pinned_text: str | None = None
    summary: Summary | None = None
    compression_count: int = 0
    dropped_ids: set[str] = field(default_factory=set[str])
    ratio: float = 1.0
    skills: tuple[SkillManifest, ...] = ()

    @property
    def budget(self) -> int:
        """计算预留输出空间后的输入容量高水位。"""
        return int((self.max_tokens - min(4096, self.max_tokens // 4)) * 0.85)

    def remaining_tool_chars(
        self, messages: Sequence[BaseMessage], schemas: Sequence[dict[str, Any]]
    ) -> int:
        """计算当前工具结果可用的剩余容量。

        Args: messages, schemas。
        """
        limit = int(self.budget / self.ratio)
        projected = self._project(messages)
        restored = restored_from_messages(
            messages,
            projected,
            self.skills,
            max(0, limit - tokens_of(projected, schemas)),
        )
        return max(0, limit - tokens_of([*projected, *restored], schemas))

    async def respond(
        self,
        *,
        choice: ModelChoice,
        messages: list[BaseMessage],
        tools: Sequence[dict[str, Any] | BaseTool],
        on_delta: DeltaSink | None = None,
    ) -> AIMessage:
        """在容量预算内调用模型并返回本步响应。

        Args: choice, messages, tools, on_delta。
        """
        projected = self._project(messages)
        projected = await self._prepare(projected, tools, should_force=False)
        projected = self._fit(messages, projected, tools)
        self._emit(tokens_of(projected, tools), "ready")
        progress = _Progress(
            on_delta,
            lambda generated: self._emit(
                tokens_of(projected, tools) + generated, "ready"
            ),
        )
        try:
            reply = await self.model.respond(
                choice=choice,
                messages=model_messages(projected),
                tools=tools,
                on_delta=progress.emit if on_delta is not None else None,
            )
        except ModelRejected as error:
            if progress.has_output or not _overflow(error):
                raise
            smaller = await self._prepare(projected, tools, should_force=True)
            if tokens_of(smaller, tools) >= tokens_of(projected, tools):
                raise
            projected = self._fit(messages, smaller, tools)
            reply = await self.model.respond(
                choice=choice,
                messages=model_messages(projected),
                tools=tools,
                on_delta=progress.emit if on_delta is not None else None,
            )
        self._answered(reply, tokens_of(projected, tools))
        return reply

    def _fit(
        self,
        original: Sequence[BaseMessage],
        projected: list[BaseMessage],
        tools: Sequence[dict[str, Any] | BaseTool],
    ) -> list[BaseMessage]:
        """裁切并校验最终发送给模型的消息列表。

        Args: original, projected, tools。
        """
        hard = int(
            (self.max_tokens - min(4096, self.max_tokens // 4)) / self.ratio
        )
        remaining = hard - tokens_of([], tools)
        before = projected
        if tokens_of(projected) > remaining:
            _, projected = split_messages(
                projected, remaining, self.pinned_text
            )
        if tokens_of(projected, tools) > hard:
            projected = required_messages(projected, self.pinned_text)
        restored = restored_from_messages(
            original,
            projected,
            self.skills,
            max(0, hard - tokens_of(projected, tools)),
        )
        if restored:
            start = (
                len(projected) - 1
                if projected and projected[-1].additional_kwargs.get(STATE_SLOT)
                else len(projected)
            )
            projected = [*projected[:start], *restored, *projected[start:]]
        if tokens_of(projected, tools) > hard:
            self._emit(tokens_of(projected, tools), "ready")
            raise ChatContextTooLarge(
                f"必要输入约 {tokens_of(projected, tools)} token，"
                f"本轮输入预算 {hard} token；请缩小本次任务。"
            )
        kept_ids = {id(one) for one in projected}
        self.dropped_ids.update(
            _key(one) for one in before if id(one) not in kept_ids
        )
        return projected

    def _project(self, messages: Sequence[BaseMessage]) -> list[BaseMessage]:
        """按当前摘要与已剔除记录投影消息列表。

        Args: messages。
        """
        kept = [
            message
            for message in messages
            if _key(message) not in self.dropped_ids
        ]
        if self.summary is None:
            return kept
        return _with_summary(kept, self.summary)

    async def _prepare(
        self,
        messages: list[BaseMessage],
        tools: Sequence[dict[str, Any] | BaseTool],
        *,
        should_force: bool,
    ) -> list[BaseMessage]:
        """在超出容量预算或强制触发时压缩历史消息。

        Args: messages, tools, should_force。
        """
        used = tokens_of(messages, tools)
        if not should_force and used * self.ratio <= self.budget:
            return messages
        self._emit(used, "compressing")
        target = min(int(self.budget / self.ratio), int(used * 0.6))
        dropped, kept = split_messages(
            messages,
            max(0, target - tokens_of([], tools) - 800),
            self.pinned_text,
        )
        if not dropped:
            self._emit(used, "ready")
            return messages
        rows = rows_of(dropped, self.summary.through_seq if self.summary else 0)
        fold_rows, previous = bounded_fold(rows, self.summary, self.max_tokens)
        folded = await self.summarizer.fold(
            fold_rows, rows[-1].seq + 1, previous
        )
        if folded is None:
            self._emit(used, "ready")
            return messages
        projected = _with_summary(kept, folded)
        if tokens_of(projected, tools) >= used:
            self._emit(used, "ready")
            return messages
        self.summary = folded
        self.dropped_ids.update(_key(message) for message in dropped)
        self.compression_count += 1
        self._emit(tokens_of(projected, tools), "compressed")
        return projected

    def _answered(self, reply: AIMessage, estimated: int) -> None:
        """上报完整响应的 token 用量并校准估算比例。

        Args: reply, estimated。
        """
        usage = reply.usage_metadata
        if usage is None:
            self._emit(estimated + tokens_of([reply]), "ready")
            return
        actual = usage["input_tokens"]
        if estimated:
            self.ratio = max(self.ratio, actual / estimated)
        self._emit(actual + usage["output_tokens"], "ready", is_estimated=False)

    def _emit(
        self,
        used: int,
        state: Literal["ready", "compressing", "compressed"],
        *,
        is_estimated: bool = True,
    ) -> None:
        """上报当前上下文容量与压缩状态。

        Args: used, state, is_estimated。
        """
        used = round(used * self.ratio) if is_estimated else used
        self.report(
            ContextPayload(
                used_tokens=used,
                max_tokens=self.max_tokens,
                percent=min(100, round(used / self.max_tokens * 100, 1)),
                is_estimated=is_estimated,
                state=state,
                compression_count=self.compression_count,
            )
        )


@dataclass
class _Progress:
    """跟踪流式输出进度并定期上报增量用量。"""

    sink: DeltaSink | None
    report: Callable[[int], None]
    has_output: bool = False
    generated: int = 0
    reported: int = 0

    def emit(self, channel: DeltaChannel, text: str) -> None:
        """转发流式增量并在达到步长时上报用量。

        Args: channel, text。
        """
        self.has_output = self.has_output or bool(text)
        self.generated += text_tokens(text)
        if self.generated - self.reported >= DELTA_USAGE_STEP_TOKENS:
            self.report(self.generated)
            self.reported = self.generated
        if self.sink is not None:
            self.sink(channel, text)


def _with_summary(
    messages: list[BaseMessage], summary: Summary
) -> list[BaseMessage]:
    """用最新摘要替换消息列表中的既有摘要。

    Args: messages, summary。
    """
    kept = [
        message
        for message in messages
        if not summarize.is_summary_message(message)
    ]
    at = 1 if kept and kept[0].type == "system" else 0
    return [*kept[:at], *summarize.messages_of(summary), *kept[at:]]


def _key(message: BaseMessage) -> str:
    """获取消息的去重标识键。

    Args: message。
    """
    return message.id or str(id(message))


def _overflow(error: ModelRejected) -> bool:
    """判断模型拒绝异常是否属于上下文容量超限。

    Args: error。
    """
    cause = error.__cause__
    if not isinstance(cause, OpenAIError):
        return False
    details = detail_of(cause)
    codes = {"context_length_exceeded", "exceed_context_size_error"}
    return details.get("type") in codes or details.get("code") in codes
