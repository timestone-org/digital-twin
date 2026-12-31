"""提供 MCP 写操作确认票据的快照、绑定校验与目标解析能力。"""

import hashlib
import hmac
import json
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from ai_assistant.apps.chat.models import ChatStep
from ai_assistant.apps.chat.services.client_receipts import StoredCall
from ai_assistant.apps.chat.services.tools.mcp_policy import McpWritePolicy
from ai_assistant.upstream.mcp import McpToolInfo
from lib.errors import Conflict, ValidationFailed


@dataclass(frozen=True)
class PendingWrite:
    """待确认 MCP 写操作的调用快照。"""

    session_id: uuid.UUID
    owner_id: uuid.UUID
    step_id: uuid.UUID
    call: StoredCall


def snapshot(
    step: ChatStep, session_id: uuid.UUID, owner_id: uuid.UUID
) -> PendingWrite:
    """从已保存的步骤构建待确认写操作快照。

    Args: step, session_id, owner_id。
    """
    source = step.input_json or {}
    call = StoredCall.model_validate(
        {
            "call_id": source.get("call_id"),
            "name": step.name,
            "arguments": source.get("arguments"),
        }
    )
    canonical(call.arguments)
    return PendingWrite(session_id, owner_id, step.id, call)


def canonical(value: object) -> str:
    """将值序列化为规范 JSON 字符串。

    Args: value。
    """
    try:
        return json.dumps(
            value,
            sort_keys=True,
            ensure_ascii=False,
            separators=(",", ":"),
            allow_nan=False,
        )
    except (TypeError, ValueError) as error:
        raise ValidationFailed("调用参数不是有效 JSON") from error


def binding(
    pending: PendingWrite, policy: McpWritePolicy, tool: McpToolInfo
) -> str:
    """计算写操作与当前政策及工具信息的绑定摘要。

    Args: pending, policy, tool。
    """
    body = {
        "owner": str(pending.owner_id),
        "session": str(pending.session_id),
        "step": str(pending.step_id),
        "call": pending.call.model_dump(),
        "policy": {
            "codes": sorted(policy.required_codes),
            "target": policy.target_parameter,
            "impact": policy.impact,
            "resource_kind": policy.resource_kind,
        },
        "tool": {
            "server": tool.server,
            "name": tool.tool,
            "schema": tool.input_schema,
            "read_only": tool.is_read_only,
        },
    }
    return hashlib.sha256(canonical(body).encode()).hexdigest()


def digest(ticket: str) -> str:
    """计算确认票据的摘要值。

    Args: ticket。
    """
    return hashlib.sha256(ticket.encode()).hexdigest()


def check_ticket(
    grant: dict[str, Any], ticket: str, expected: str, now: datetime
) -> None:
    """校验确认票据的有效性、时效与绑定一致性。

    Args: grant, ticket, expected, now。
    """
    stored, bound, expiry = (
        grant.get(key) for key in ("sha256", "binding", "expires_at")
    )
    if not isinstance(stored, str) or not isinstance(expiry, str):
        raise Conflict("确认票据不存在或已失效")
    try:
        expires = datetime.fromisoformat(expiry)
        valid_time = expires.tzinfo is not None and now < expires
    except ValueError:
        valid_time = False
    if (
        grant.get("state") != "issued"
        or not valid_time
        or bound != expected
        or not hmac.compare_digest(stored, digest(ticket))
    ):
        raise Conflict("确认票据已失效，请重新查看操作")


def target_of(pending: PendingWrite, policy: McpWritePolicy) -> uuid.UUID:
    """提取并校验写操作策略指定的目标资源标识。

    Args: pending, policy。
    """
    target = pending.call.arguments.get(policy.target_parameter)
    if not isinstance(target, str):
        raise ValidationFailed("写操作缺少可验证的目标资源")
    try:
        return uuid.UUID(target)
    except ValueError as error:
        raise ValidationFailed("写操作目标必须是资源 UUID") from error
