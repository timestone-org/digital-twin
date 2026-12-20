"""验证 OpenAI 兼容对话适配器的端点解析、参数透传与能力描述契约。"""

from dataclasses import replace

import pytest
from pydantic import SecretStr

from llmcore.endpoints import ChatEndpoint
from llmcore.openai_compat import OpenAiCompatAdapter
from llmcore.ports import ModelChoice, ModelKind
from llmcore.reasoning import ReasoningChatOpenAI


def _endpoint(model: str) -> ChatEndpoint:
    """构造测试用对话端点配置。

    Args: model。
    """
    return ChatEndpoint(
        base_url="http://endpoint/v1",
        api_key=SecretStr("key"),
        model=model,
        timeout_s=30.0,
        extra_body={"enable_thinking": True},
    )


def _adapter(kinds: dict[str, str]) -> OpenAiCompatAdapter:
    """按模型类别映射构造测试用适配器。

    Args: kinds。
    """

    def resolve(kind: ModelKind) -> ChatEndpoint | None:
        """按模型类别返回对应端点配置。

        Args: kind。
        """
        name = kinds.get(kind)
        return None if name is None else _endpoint(name)

    return OpenAiCompatAdapter(
        resolve=resolve, label="按量计费端点", models=("chat-model",)
    )


def test_a_kind_without_an_endpoint_is_not_supported() -> None:
    """验证未配置端点的模型类别报告为不支持。"""
    adapter = _adapter({"chat": "chat-model"})
    assert adapter.supports("chat") is True
    assert adapter.supports("vision") is False


async def test_each_kind_builds_from_its_own_endpoint() -> None:
    """验证不同模型类别各自使用对应的端点构建客户端。"""
    adapter = _adapter({"chat": "chat-model", "vision": "vision-model"})
    chat = await adapter.build(ModelChoice(kind="chat"))
    vision = await adapter.build(ModelChoice(kind="vision"))
    assert isinstance(chat, ReasoningChatOpenAI)
    assert chat.model_name == "chat-model"
    assert vision.model_name == "vision-model"


async def test_the_dialect_body_is_passed_through() -> None:
    """验证端点的扩展请求体参数会被原样透传。"""
    built = await _adapter({"chat": "chat-model"}).build(ModelChoice())
    assert built.extra_body == {"enable_thinking": True}


@pytest.mark.parametrize("effort", ["none", "low"])
async def test_per_call_effort_reaches_the_endpoint_without_changing_defaults(
    effort: str,
) -> None:
    """验证单次推理强度覆盖生效且不影响默认请求参数。

    Args: effort。
    """
    adapter = _adapter({"summary": "chat-model", "chat": "chat-model"})
    summary = await adapter.build(ModelChoice(kind="summary", effort=effort))
    chat = await adapter.build(ModelChoice())
    assert summary.extra_body == {
        "enable_thinking": effort != "none",
        "reasoning_effort": effort,
    }
    assert chat.extra_body == {"enable_thinking": True}


async def test_thinking_override_preserves_other_template_options() -> None:
    """验证覆盖思考开关时保留模板扩展参数中的其他字段。"""
    endpoint = ChatEndpoint(
        base_url="http://endpoint/v1",
        api_key=SecretStr("key"),
        model="chat-model",
        timeout_s=30,
        extra_body={
            "chat_template_kwargs": {"enable_thinking": True, "keep": "value"}
        },
    )
    adapter = OpenAiCompatAdapter(
        resolve=lambda _kind: endpoint, label="端点", models=("chat-model",)
    )
    summary = await adapter.build(ModelChoice(kind="summary", effort="none"))
    chat = await adapter.build(ModelChoice())
    assert summary.extra_body == {
        "chat_template_kwargs": {"enable_thinking": False, "keep": "value"},
        "reasoning_effort": "none",
    }
    assert chat.extra_body == {
        "chat_template_kwargs": {"enable_thinking": True, "keep": "value"}
    }


@pytest.mark.parametrize(
    "body",
    [None, {}, {"chat_template_kwargs": {}}, {"chat_template_kwargs": "raw"}],
)
async def test_unconfigured_dialects_only_receive_standard_effort(
    body: dict[str, object] | None,
) -> None:
    """验证未配置思考开关的端点仅追加标准推理强度字段。

    Args: body。
    """
    endpoint = replace(_endpoint("chat-model"), extra_body=body)
    adapter = OpenAiCompatAdapter(
        resolve=lambda _kind: endpoint, label="端点", models=("chat-model",)
    )
    built = await adapter.build(ModelChoice(effort="none"))
    assert built.extra_body == {**(body or {}), "reasoning_effort": "none"}


async def test_this_layer_never_retries() -> None:
    """验证构建的客户端禁用内置重试。"""
    built = await _adapter({"chat": "chat-model"}).build(ModelChoice())
    assert built.max_retries == 0


async def test_stream_usage_is_asked_for_explicitly() -> None:
    """验证构建的客户端显式开启流式用量统计。"""
    built = await _adapter({"chat": "chat-model"}).build(ModelChoice())
    assert built.stream_usage is True


def test_the_profile_reports_vision_by_probing_the_resolver() -> None:
    """验证能力画像根据当前解析结果如实报告视觉支持与模型名。"""
    with_vision = _adapter({"chat": "c", "vision": "v"}).profile()
    without = _adapter({"chat": "c"}).profile()
    assert with_vision.has_vision is True
    assert without.has_vision is False
    assert without.models == ("c",)
    assert without.is_ready is True
    assert without.efforts == ()


def test_the_profile_lists_the_given_models_when_nothing_resolves() -> None:
    """验证无法解析任何端点时能力画像退回展示配置模型列表并标记未就绪。"""
    bare = _adapter({}).profile()
    assert bare.is_ready is False
    assert bare.models == ("chat-model",)


async def test_building_an_unsupported_kind_is_a_programming_error() -> None:
    """验证构建未支持的模型类别时抛出异常。"""
    with pytest.raises(ValueError, match="解得出的端点"):
        await _adapter({"chat": "c"}).build(ModelChoice(kind="vision"))
