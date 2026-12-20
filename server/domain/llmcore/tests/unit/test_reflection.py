"""验证步骤执行后的失败校验与反思结论生成契约。"""

from llmcore.reflection import VERIFIERS, ToolFailureVerifier, check_step
from llmcore.turn.types import StepState, TurnStep


def _step(state: StepState, error: str | None = None) -> TurnStep:
    """构造测试用回合步骤对象。

    Args: state, error。
    """
    return TurnStep(
        kind="server_tool",
        name="kb.search",
        state=state,
        title="查一下",
        error=error,
    )


def test_a_failed_step_is_reported_with_its_own_reason() -> None:
    """验证失败校验器会命中处于失败状态的步骤。"""
    got = ToolFailureVerifier().applies(_step("failed", "上游 503"))

    assert got is True


async def test_the_reason_is_handed_over_verbatim() -> None:
    """验证失败校验结论原样透传步骤的错误原因。"""
    found = await ToolFailureVerifier().check(_step("failed", "上游 503"))

    assert found.verdict == "failed"
    assert found.message == "上游 503"


async def test_a_failure_with_no_reason_still_says_something() -> None:
    """验证缺少错误原因的失败步骤仍返回非空说明。"""
    found = await ToolFailureVerifier().check(_step("failed"))

    assert found.message != ""


def test_waiting_on_the_browser_is_not_a_failure() -> None:
    """验证等待客户端或已成功的步骤不会被判为失败。"""
    assert ToolFailureVerifier().applies(_step("awaiting_client")) is False
    assert ToolFailureVerifier().applies(_step("succeeded")) is False


def test_the_verifier_is_named_so_findings_can_be_traced_back() -> None:
    """验证失败校验器具有约定的名称标识。"""
    assert ToolFailureVerifier().name == "tool-failure"


async def test_a_clean_step_produces_no_findings() -> None:
    """验证成功步骤不产生反思告警结论。"""
    assert await check_step(_step("succeeded"), VERIFIERS) == ()


async def test_a_failed_step_produces_exactly_one_finding() -> None:
    """验证失败步骤仅产生一条失败结论。"""
    got = await check_step(_step("failed", "炸了"), VERIFIERS)

    assert [one.verdict for one in got] == ["failed"]
