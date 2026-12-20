"""验证 MCP 写操作确认票据的绑定校验、有效期检查与参数合法性契约。"""

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest

from ai_assistant.apps.chat.services.client_receipts import StoredCall
from ai_assistant.apps.chat.services.mcp_write_grants import (
    PendingWrite,
    binding,
    canonical,
    check_ticket,
    digest,
    target_of,
)
from ai_assistant.apps.chat.services.tools.mcp_policy import McpWritePolicy
from ai_assistant.upstream.mcp import McpToolInfo
from lib.errors import Conflict, ValidationFailed

NOW = datetime(2035, 1, 1, tzinfo=UTC)  # 固定测试基准时间
TOKEN = "synthetic-confirmation-ticket-at-least-32"  # 测试用确认票据
TARGET = "20000000-0000-0000-0000-000000000001"  # 测试目标资源标识
POLICY = McpWritePolicy(  # 测试写工具授权策略
    frozenset({"dashboard:view", "dashboard:edit"}), "target", "保存看板"
)
# 测试用 MCP 工具描述
TOOL = McpToolInfo("audit", "save", "external text", {"type": "object"})


@pytest.fixture
def pending() -> PendingWrite:
    """构造测试用待确认写操作记录。"""
    return PendingWrite(
        uuid.UUID("10000000-0000-0000-0000-000000000001"),
        uuid.UUID("10000000-0000-0000-0000-000000000002"),
        uuid.UUID("10000000-0000-0000-0000-000000000003"),
        StoredCall(
            call_id="write", name="mcp.audit.save", arguments={"target": TARGET}
        ),
    )


@pytest.mark.parametrize("field", ["session_id", "owner_id", "step_id"])
def test_ticket_cannot_move_to_another_identity(
    pending: PendingWrite, field: str
) -> None:
    """验证会话、归属者或步骤标识变化会导致票据绑定失效。

    Args: pending, field。
    """
    changed = replace(
        pending, **{field: uuid.UUID("30000000-0000-0000-0000-000000000001")}
    )
    assert binding(pending, POLICY, TOOL) != binding(changed, POLICY, TOOL)


@pytest.mark.parametrize(
    "patch",
    [
        {"name": "mcp.audit.delete"},
        {"call_id": "other"},
        {"arguments": {"target": TARGET, "label": "changed"}},
    ],
)
def test_changed_call_requires_new_consent(
    pending: PendingWrite, patch: dict[str, object]
) -> None:
    """验证调用名称、标识或参数变化会导致票据绑定失效。

    Args: pending, patch。
    """
    updated = replace(pending, call=pending.call.model_copy(update=patch))
    assert binding(pending, POLICY, TOOL) != binding(updated, POLICY, TOOL)


@pytest.mark.parametrize(
    "tool",
    [
        replace(
            TOOL, input_schema={"type": "object", "additionalProperties": False}
        ),
        replace(TOOL, has_read_only_hint=True),
    ],
)
def test_changed_catalog_requires_new_consent(
    pending: PendingWrite, tool: McpToolInfo
) -> None:
    """验证工具元数据或模式变化会导致票据绑定失效。

    Args: pending, tool。
    """
    assert binding(pending, POLICY, TOOL) != binding(pending, POLICY, tool)


def test_changed_policy_requires_new_consent(pending: PendingWrite) -> None:
    """验证授权策略变化会导致票据绑定失效。

    Args: pending。
    """
    policy = replace(POLICY, impact="删除看板")
    assert binding(pending, POLICY, TOOL) != binding(pending, policy, TOOL)


@pytest.mark.parametrize("state", ["claimed", "consumed", "missing"])
def test_consumed_ticket_never_validates_again(state: str) -> None:
    """验证非已签发状态的确认票据无法再次通过校验。

    Args: state。
    """
    grant = {
        "sha256": digest(TOKEN),
        "binding": "bound",
        "state": state,
        "expires_at": (NOW + timedelta(seconds=120)).isoformat(),
    }
    with pytest.raises(Conflict):
        check_ticket(grant, TOKEN, "bound", NOW)


@pytest.mark.parametrize(
    "expiry", ["malformed", "2035-01-01T00:00:00+00:00", "2036-01-01T00:00:00"]
)
def test_expiry_is_strict_and_requires_timezone(expiry: str) -> None:
    """验证过期时间须格式合法、带时区且晚于当前时间。

    Args: expiry。
    """
    grant = {
        "sha256": digest(TOKEN),
        "binding": "bound",
        "state": "issued",
        "expires_at": expiry,
    }
    with pytest.raises(Conflict):
        check_ticket(grant, TOKEN, "bound", NOW)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), object()])
def test_non_json_arguments_are_rejected(value: object) -> None:
    """验证无法规范化为合法 JSON 的参数会被拒绝。

    Args: value。
    """
    with pytest.raises(ValidationFailed):
        canonical(value)


@pytest.mark.parametrize("target", [None, 42, {"id": TARGET}, "not-a-uuid"])
def test_write_requires_verifiable_top_level_uuid(
    pending: PendingWrite, target: object
) -> None:
    """验证写操作顶层目标参数必须为合法 UUID 字符串。

    Args: pending, target。
    """
    changed = replace(
        pending,
        call=pending.call.model_copy(update={"arguments": {"target": target}}),
    )
    with pytest.raises(ValidationFailed):
        target_of(changed, POLICY)


def test_ticket_expired_missing_or_wrong_binding_rejects() -> None:
    """验证缺失记录、正常通过与绑定不匹配的票据校验行为。"""
    with pytest.raises(Conflict):
        check_ticket({}, TOKEN, "bound", NOW)
    grant = {
        "sha256": digest(TOKEN),
        "binding": "bound",
        "state": "issued",
        "expires_at": (NOW + timedelta(seconds=120)).isoformat(),
    }
    check_ticket(grant, TOKEN, "bound", NOW)
    with pytest.raises(Conflict):
        check_ticket(grant, TOKEN, "changed", NOW)
