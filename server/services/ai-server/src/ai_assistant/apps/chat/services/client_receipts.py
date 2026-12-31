"""按既有调用标识结算客户端工具回执，不触发模型或工具执行。"""

import hashlib
import json
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any, cast

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant.apps.chat.crud import session_crud
from ai_assistant.apps.chat.models import ChatMessage, ChatStep
from ai_assistant.apps.chat.services.client_result import ClientToolResult
from ai_assistant.apps.chat.services.perception import vision
from lib.errors import ValidationFailed


class StoredCall(BaseModel):
    """旧版批次工具调用记录的结构定义。"""

    model_config = ConfigDict(extra="forbid")
    call_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    arguments: dict[str, Any]


async def record_with_messages(
    session: AsyncSession,
    chat_session_id: uuid.UUID,
    results: Sequence[ClientToolResult],
    *,
    is_locked: bool = False,
) -> tuple[list[str], list[ChatMessage]]:
    """校验并记录客户端工具回执，同时返回更新后的会话消息列表。

    Args: session, chat_session_id, results, is_locked。
    """
    if not is_locked:
        await session_crud.lock_session(session, chat_session_id)
    messages = await session_crud.messages_of(session, chat_session_id)
    grouped = await session_crud.steps_of(session, [row.id for row in messages])
    steps = [step for values in grouped.values() for step in values]
    added = expand_legacy(steps)
    matched = match_results([*steps, *added], results)
    session.add_all(added)
    settle(matched)
    seq = max((row.seq for row in messages), default=0)
    appended: list[ChatMessage] = []
    for step, result in matched:
        seq += 1
        row = ChatMessage(
            session_id=chat_session_id,
            seq=seq,
            role="tool",
            content_json={
                "tool_call_id": result.call_id,
                "text": str((step.output_json or {})["body"]),
            },
        )
        session.add(row)
        appended.append(row)
    await session.flush()
    return [result.call_id for result in results], [*messages, *appended]


async def record(
    session: AsyncSession,
    chat_session_id: uuid.UUID,
    results: Sequence[ClientToolResult],
    *,
    is_locked: bool = False,
) -> list[str]:
    """校验并记录客户端工具回执；同值重复提交保持幂等。

    Args: session, chat_session_id, results, is_locked。
    """
    accepted, _ = await record_with_messages(
        session, chat_session_id, results, is_locked=is_locked
    )
    return accepted


def expand_legacy(steps: Sequence[ChatStep]) -> list[ChatStep]:
    """将旧版批次步骤展开为逐调用步骤。

    Args: steps。
    """
    orders: dict[uuid.UUID, int] = {}
    for step in steps:
        orders[step.message_id] = max(orders.get(step.message_id, 0), step.seq)
    added: list[ChatStep] = []
    for step in steps:
        if step.kind != "client_tool" or step.state != "awaiting_client":
            continue
        calls = (step.input_json or {}).get("calls")
        if not isinstance(calls, list) or not calls:
            continue
        parsed = TypeAdapter(list[StoredCall]).validate_python(calls)
        first = parsed[0]
        step.name = first.name
        step.input_json = {
            "call_id": first.call_id,
            "arguments": first.arguments,
        }
        for call in parsed[1:]:
            orders[step.message_id] += 1
            added.append(
                ChatStep(
                    message_id=step.message_id,
                    seq=orders[step.message_id],
                    kind="client_tool",
                    name=call.name,
                    state="awaiting_client",
                    input_json={
                        "call_id": call.call_id,
                        "arguments": call.arguments,
                    },
                )
            )
    return added


def match_results(
    steps: Sequence[ChatStep], results: Sequence[ClientToolResult]
) -> list[tuple[ChatStep, ClientToolResult]]:
    """校验回执并返回待结算的步骤与回执配对。

    Args: steps, results。
    """
    targets: dict[str, ChatStep] = {}
    for step in steps:
        call_id = (step.input_json or {}).get("call_id")
        if step.kind == "client_tool" and isinstance(call_id, str):
            if call_id in targets:
                raise ValidationFailed("客户端调用 id 不唯一，无法匹配回执")
            targets[call_id] = step
    seen: set[str] = set()
    matched: list[tuple[ChatStep, ClientToolResult]] = []
    for result in results:
        if result.call_id in seen or result.call_id not in targets:
            raise ValidationFailed("工具回执 id 重复或没有对应的客户端调用")
        seen.add(result.call_id)
        step = targets[result.call_id]
        if step.state == "awaiting_client":
            if step.name.startswith("mcp."):
                raise ValidationFailed("MCP 写操作必须通过服务端逐次确认")
            matched.append((step, result))
        else:
            stored = (step.output_json or {}).get("receipt_sha256")
            if not isinstance(stored, str):
                raise ValidationFailed(
                    "该调用已有旧版回执，无法验证完整结果是否相同；"
                    "请查看历史，不要重新执行操作"
                )
            if stored != _fingerprint(result):
                raise ValidationFailed("该调用已有不同回执，不能覆盖实际结果")
    return matched


def settle(matched: Sequence[tuple[ChatStep, ClientToolResult]]) -> None:
    """按客户端回执更新步骤状态与输出。

    Args: matched。
    """
    for step, result in matched:
        step.state = _state(step.name, result)
        step.output_json = _output(result)
        step.error = result.error
        step.ended_at = datetime.now(UTC)


def _output(result: ClientToolResult) -> dict[str, str]:
    """构造步骤输出摘要与回执指纹。

    Args: result。
    """
    return {
        "body": (
            vision.PLACEHOLDER
            if vision.is_image(result.output)
            else result.as_text()
        ),
        "receipt_sha256": _fingerprint(result),
    }


def _fingerprint(result: ClientToolResult) -> str:
    """计算回执内容的摘要指纹。

    Args: result。
    """
    body = json.dumps(
        {"output": result.output, "error": result.error},
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def _state(name: str, result: ClientToolResult) -> str:
    """根据回执内容判定步骤终态。

    Args: name, result。
    """
    if result.error is not None:
        return "failed"
    output: object = result.output
    if (
        name == "user.ask"
        and isinstance(output, dict)
        and cast("dict[str, object]", output).get("is_cancelled") is True
    ):
        return "aborted"
    return "succeeded"
