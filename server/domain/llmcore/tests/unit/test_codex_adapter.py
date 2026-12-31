"""验证订阅适配器的用途选模、能力声明与令牌获取契约。"""

from dataclasses import dataclass, replace

import pytest

from llmcore.codex.adapter import (
    OPTION_DEFAULT_EFFORT,
    CodexOAuthAdapter,
    effort_of,
)
from llmcore.errors import ModelRejected
from llmcore.ports import ModelChoice

EFFORTS = ("low", "medium", "high", "xhigh")  # 测试推理档位


@dataclass(frozen=True)
class _Token:
    """提供测试用的令牌数据结构。"""

    access_token: str = "at-1"
    account_id: str | None = "acc-1"


class _Source:
    """记录调用并模拟连接状态的测试令牌来源。"""

    def __init__(self, *, is_connected: bool = True) -> None:
        """初始化令牌来源的连接状态。

        Args: is_connected。
        """
        self.asked: list[str] = []
        self._is_connected = is_connected

    async def usable(self, provider: str) -> _Token:
        """返回指定提供方的令牌或模拟未登录失败。

        Args: provider。
        """
        self.asked.append(provider)
        if not self._is_connected:
            raise RuntimeError("还没登录")
        return _Token()


def _adapter(
    source: _Source, *, models: tuple[str, ...] = ("gpt-5-codex",)
) -> CodexOAuthAdapter:
    """构造测试用的订阅账号适配器。

    Args: source, models。
    """
    return CodexOAuthAdapter(
        id="p1",
        label="订阅账号",
        models=models,
        default_effort="medium",
        timeout_s=3.0,
        tokens=source,
        originator="tests",
        efforts=EFFORTS,
    )


def test_without_kind_configuration_only_text_is_supported() -> None:
    """验证未配置按用途模型映射时仅支持文本类用途。"""
    made = _adapter(_Source())
    assert made.supports("chat")
    assert made.supports("summary")
    assert not made.supports("vision")


def test_a_lane_with_no_registered_model_eats_nothing() -> None:
    """验证未注册任何模型时不支持对话与摘要用途。"""
    made = _adapter(_Source(), models=())
    assert not made.supports("chat")
    assert not made.supports("summary")


def test_the_profile_reports_no_vision_and_the_configured_efforts() -> None:
    """验证适配器能力画像准确反映视觉支持、档位与模型列表。"""
    made = _adapter(_Source()).profile()
    assert made.has_vision is False
    assert made.efforts == EFFORTS
    assert made.models == ("gpt-5-codex",)


async def test_building_asks_for_this_lane_s_token_first() -> None:
    """验证构建模型前会向对应提供方申请令牌。"""
    source = _Source()
    await _adapter(source).build(ModelChoice())
    assert source.asked == ["p1"]


async def test_vision_uses_the_configured_model() -> None:
    """验证视觉用途会选用映射配置中的视觉模型。"""
    made = replace(
        _adapter(_Source(), models=("text", "vision")),
        models_by_kind={"chat": "text", "vision": "vision"},
    )
    assert made.supports("vision")
    assert made.profile().has_vision
    built = await made.build(ModelChoice(kind="vision"))
    assert built.model_name == "vision"


async def test_an_unregistered_kind_model_is_rejected_before_tokens() -> None:
    """验证用途指向未注册模型时在申请令牌前拒绝构建。"""
    source = _Source()
    made = replace(_adapter(source), models_by_kind={"vision": "missing"})
    assert not made.supports("vision")
    with pytest.raises(ModelRejected):
        await made.build(ModelChoice(kind="vision"))
    assert source.asked == []


# fmt: off
async def test_a_lane_that_was_never_logged_in_fails_before_the_endpoint(
) -> None:
    # fmt: on
    """验证未登录通道在请求端点前即抛出失败。"""
    with pytest.raises(RuntimeError):
        await _adapter(_Source(is_connected=False)).build(ModelChoice())


def test_the_effort_option_is_read_defensively() -> None:
    """验证推理档位选项仅接受合法字符串取值。"""
    assert effort_of({OPTION_DEFAULT_EFFORT: "high"}, EFFORTS) == "high"
    assert effort_of(None, EFFORTS) is None
    assert effort_of({}, EFFORTS) is None
    assert effort_of({OPTION_DEFAULT_EFFORT: 3}, EFFORTS) is None
    assert effort_of({OPTION_DEFAULT_EFFORT: "turbo"}, EFFORTS) is None


async def test_effort_none_maps_to_lowest_codex_effort() -> None:
    """验证空档位请求映射为最低支持推理档位。"""
    built = await _adapter(_Source()).build(
        ModelChoice(kind="summary", effort="none")
    )
    reasoning = getattr(built, "reasoning", None)
    assert reasoning == {"effort": "low", "summary": "auto"}


async def test_unknown_effort_falls_back_to_valid_default_effort() -> None:
    """验证未知档位或无效默认档位回退到有效取值。"""
    built = await _adapter(_Source()).build(ModelChoice(effort="turbo"))
    assert getattr(built, "reasoning", None) == {
        "effort": "medium",
        "summary": "auto",
    }

    bad_default = replace(_adapter(_Source()), default_effort="none")
    built_default = await bad_default.build(ModelChoice())
    assert getattr(built_default, "reasoning", None) == {
        "effort": "low",
        "summary": "auto",
    }
