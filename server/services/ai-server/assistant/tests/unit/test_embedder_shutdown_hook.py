"""助手长期记忆嵌入适配器的关停钩子单测（BUG-013）。"""

from dataclasses import replace

from ai_assistant.app import _hooks
from ai_assistant.container import build_container
from ai_assistant.settings import Settings
from llmcore import DynamicEmbeddingAdapter


async def test_assistant_shutdown_hooks_close_dynamic_embedder(
    settings: Settings,
) -> None:
    """验证动态嵌入适配器停机钩子绑定与关闭顺序。

    Args: settings。
    """
    container = build_container(settings)
    hooks = {one.name: one for one in _hooks(container)}
    assert "embedder" in hooks
    assert isinstance(container.embedder, DynamicEmbeddingAdapter)
    assert hooks["embedder"].shutdown == container.embedder.aclose
    assert (
        hooks["embedder"].shutdown_order
        < hooks["cache"].shutdown_order
        < hooks["database"].shutdown_order
    )
    await hooks["embedder"].shutdown()

    without_embedder = replace(container, embedder=None)
    absent_hooks = {one.name: one for one in _hooks(without_embedder)}
    assert absent_hooks["embedder"].shutdown is None
