"""验证反思检验器协议、失败步骤判定与工作面撤销模型兜底契约。"""

import pytest

from ai_assistant.apps.chat.services.reflection import (
    VERIFIERS,
    ToolFailureVerifier,
    check_step,
    must_propose_only,
    undo_model_of,
)
from llmcore.turn.types import TurnStep


def _step(state: str, error: str | None = None) -> TurnStep:
    """构造用于检验器测试的步骤记录。

    Args: state, error。
    """
    return TurnStep(
        kind="server_tool",
        name="dashboard.validate",
        state=state,  # pyright: ignore[reportArgumentType]  # 理由：用例要造非法档位
        title="校验",
        error=error,
    )


def test_a_failed_step_is_reported_with_its_own_reason() -> None:
    """验证失败步骤会被工具失败检验器选中。"""
    got = ToolFailureVerifier()
    assert got.applies(_step("failed", "点位不存在"))


@pytest.mark.asyncio
async def test_the_reason_survives_into_the_finding() -> None:
    """验证检验结论保留步骤携带的原始失败原因。"""
    found = await ToolFailureVerifier().check(_step("failed", "点位不存在"))
    assert found.verdict == "failed"
    assert found.message == "点位不存在"


@pytest.mark.asyncio
async def test_a_failure_with_no_reason_says_exactly_that() -> None:
    """验证失败步骤未携带原因时如实说明缺少原因。"""
    found = await ToolFailureVerifier().check(_step("failed", None))
    assert "没有带回失败原因" in found.message


def test_waiting_for_the_browser_is_not_a_failure() -> None:
    """验证等待客户端执行的步骤不会被判为失败。"""
    assert not ToolFailureVerifier().applies(_step("awaiting_client"))


def test_a_succeeded_step_says_nothing() -> None:
    """验证成功步骤不会被工具失败检验器选中。"""
    assert not ToolFailureVerifier().applies(_step("succeeded"))


@pytest.mark.asyncio
async def test_the_registry_only_asks_the_ones_that_apply() -> None:
    """验证检验注册表仅对适用步骤产出检验结论。"""
    assert await check_step(_step("succeeded")) == ()
    assert len(await check_step(_step("failed", "炸了"))) == 1


def test_every_registered_verifier_satisfies_the_protocol() -> None:
    """验证所有已注册检验器满足名称与适用判定协议。"""
    for one in VERIFIERS:
        assert isinstance(one.name, str)
        assert one.name
        assert callable(one.applies)


def test_the_two_undo_models_are_told_apart() -> None:
    """验证已知工作面按是否支持草稿撤销正确区分撤销模型。"""
    assert undo_model_of("dashboard-editor") == "draft"
    assert undo_model_of("dataset-table") == "commit"
    assert undo_model_of("report-editor") == "draft"


def test_an_unknown_surface_falls_back_to_the_strict_side() -> None:
    """验证未知工作面默认回退至仅提议的严格撤销模型。"""
    assert undo_model_of("no-such-surface") == "commit"
    assert must_propose_only("no-such-surface")
