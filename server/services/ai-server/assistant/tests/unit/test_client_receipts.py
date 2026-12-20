"""客户端回执必须逐个按调用 id 结算，缺回执不能推断执行。"""

import uuid

import pytest

from ai_assistant.apps.chat.models import ChatStep
from ai_assistant.apps.chat.services import client_receipts
from ai_assistant.apps.chat.services.advance_service import ClientToolResult
from lib.errors import ValidationFailed


def _pending(call_id: str = "a", name: str = "dashboard.save") -> ChatStep:
    """构造待接收回执的客户端工具步骤。

    Args: call_id, name。
    """
    return ChatStep(
        message_id=uuid.uuid4(),
        seq=1,
        kind="client_tool",
        name=name,
        state="awaiting_client",
        input_json={"call_id": call_id, "arguments": {}},
    )


def test_each_actual_receipt_settles_its_exact_call_and_preserves_missing() -> (
    None
):
    """验证回执仅结算对应调用并保留缺失回执的步骤状态。"""
    steps = [_pending("a"), _pending("b")]
    result = ClientToolResult(call_id="b", output={"is_saved": False})
    matched = client_receipts.match_results(steps, [result])
    client_receipts.settle(matched)
    assert steps[0].state == "awaiting_client"
    assert steps[1].state == "succeeded"
    assert steps[1].output_json is not None
    assert steps[1].output_json["body"] == "is_saved: false"
    assert len(steps[1].output_json["receipt_sha256"]) == 64
    assert steps[1].ended_at is not None


def test_unknown_or_duplicate_call_rejects_before_mutation() -> None:
    """验证未知或重复的调用标识在修改状态前被拒绝。"""
    step = _pending()
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="other")]
        )
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a")] * 2
        )
    assert step.state == "awaiting_client"


def test_same_receipt_is_idempotent_but_conflicting_receipt_is_rejected() -> (
    None
):
    """验证相同回执可幂等重复提交而冲突回执会被拒绝。"""
    step = _pending()
    result = ClientToolResult(call_id="a", output="saved")
    client_receipts.settle(client_receipts.match_results([step], [result]))
    assert client_receipts.match_results([step], [result]) == []
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a", error="failed")]
        )


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("x" * 20000 + "A", "x" * 20000 + "B"),
        ("data:image/png;base64,first", "data:image/png;base64,second"),
    ],
    ids=["different-long-tail", "different-image"],
)
def test_same_preview_does_not_hide_conflicting_actual_results(
    first: str, second: str
) -> None:
    """验证预览文本相同但实际结果不同的回执会被识别为冲突。

    Args: first, second。
    """
    step = _pending()
    client_receipts.settle(
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a", output=first)]
        )
    )
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a", output=second)]
        )


def test_json_key_order_does_not_make_the_same_result_conflict() -> None:
    """验证 JSON 键顺序差异不会导致相同回执被判为冲突。"""
    step = _pending()
    client_receipts.settle(
        client_receipts.match_results(
            [step],
            [ClientToolResult(call_id="a", output={"ok": True, "count": 2})],
        )
    )
    assert (
        client_receipts.match_results(
            [step],
            [ClientToolResult(call_id="a", output={"count": 2, "ok": True})],
        )
        == []
    )


@pytest.mark.parametrize(
    "result",
    [
        ClientToolResult(call_id="a", output="data:image/png;base64,one"),
        ClientToolResult(call_id="a", output={"nested": {"b": 2, "a": 1}}),
        ClientToolResult(call_id="a", error="保存失败"),
    ],
    ids=["image", "nested-json", "error"],
)
def test_identical_full_receipt_is_idempotent(result: ClientToolResult) -> None:
    """验证完全一致的回执重复提交具备幂等性。

    Args: result。
    """
    step = _pending()
    client_receipts.settle(client_receipts.match_results([step], [result]))
    assert client_receipts.match_results([step], [result]) == []


@pytest.mark.parametrize("body", ["saved", "[图片]", "truncated preview"])
def test_settled_legacy_rows_without_fingerprint_reject_repeat(
    body: str,
) -> None:
    """验证缺少指纹的已结算历史步骤拒绝重复回执。

    Args: body。
    """
    old, pending = _pending("a"), _pending("b")
    old.state, old.output_json = "succeeded", {"body": body}
    with pytest.raises(ValidationFailed, match="不要重新执行"):
        client_receipts.match_results(
            [old, pending],
            [
                ClientToolResult(call_id="b", output="new"),
                ClientToolResult(call_id="a", output=body),
            ],
        )
    assert pending.state == "awaiting_client"
    assert old.output_json == {"body": body}


def test_fingerprint_distinguishes_output_type_and_error_payload() -> None:
    """验证回执指纹区分输出类型差异与错误载荷差异。"""
    step = _pending()
    client_receipts.settle(
        [(step, ClientToolResult(call_id="a", output={"ok": True}))]
    )
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [step], [ClientToolResult(call_id="a", output='{"ok": true}')]
        )
    failed = _pending("f")
    client_receipts.settle(
        [(failed, ClientToolResult(call_id="f", error="failed", output=1))]
    )
    with pytest.raises(ValidationFailed):
        client_receipts.match_results(
            [failed], [ClientToolResult(call_id="f", error="failed", output=2)]
        )


def test_error_ask_cancel_and_image_are_truthful_without_image_storage() -> (
    None
):
    """验证错误、取消与图片回执状态准确且不落盘图片原文。"""
    steps = [_pending("a"), _pending("b", "user.ask"), _pending("c")]
    results = [
        ClientToolResult(call_id="a", error="保存失败"),
        ClientToolResult(call_id="b", output={"is_cancelled": True}),
        ClientToolResult(call_id="c", output="data:image/png;base64,large"),
    ]
    client_receipts.settle(client_receipts.match_results(steps, results))
    assert [step.state for step in steps] == ["failed", "aborted", "succeeded"]
    assert steps[0].error == "保存失败"
    assert steps[2].output_json is not None
    assert steps[2].output_json["body"] == "[图片]"
    assert len(steps[2].output_json["receipt_sha256"]) == 64


def test_legacy_batch_expands_all_calls_without_losing_arguments() -> None:
    """验证旧版批量调用步骤展开时保留全部调用与参数。"""
    step = _pending()
    step.input_json = {
        "calls": [
            {"call_id": "a", "name": "dashboard.save", "arguments": {}},
            {
                "call_id": "b",
                "name": "dashboard.capture",
                "arguments": {"scale": 2},
            },
        ]
    }
    added = client_receipts.expand_legacy([step])
    assert len(added) == 1
    assert added[0].message_id == step.message_id
    assert added[0].seq == 2
    assert added[0].name == "dashboard.capture"
    assert added[0].input_json == {"call_id": "b", "arguments": {"scale": 2}}
    assert step.input_json == {"call_id": "a", "arguments": {}}


def test_ambiguous_historical_ids_reject_without_settling_either() -> None:
    """验证历史重复调用标识冲突时拒绝结算且保持原状。"""
    old, pending = _pending("salvaged-1"), _pending("salvaged-1")
    old.state = "succeeded"
    old.output_json = {"body": "previous real result"}
    result = ClientToolResult(call_id="salvaged-1", output="new real result")
    with pytest.raises(ValidationFailed, match="不唯一"):
        client_receipts.match_results([old, pending], [result])
    assert old.output_json == {"body": "previous real result"}
    assert old.state == "succeeded"
    assert pending.state == "awaiting_client"
