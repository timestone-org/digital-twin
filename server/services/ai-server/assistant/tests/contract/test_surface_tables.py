"""验证工作面提示词标签与撤销模型覆盖相同的工作面集合。"""

from ai_assistant.apps.chat.services.memory.prompt import SURFACE_LABELS
from ai_assistant.apps.chat.services.reflection.hitl import SURFACE_UNDO


def test_the_prompt_labels_and_undo_models_cover_the_same_surfaces() -> None:
    """验证提示词工作面标签表与撤销模型表键集合一致。"""
    assert set(SURFACE_LABELS) == set(SURFACE_UNDO)
