"""验证工作面撤销模型分类与未知工作面兜底契约。"""

from ai_assistant.apps.chat.services.reflection import (
    must_propose_only,
    undo_model_of,
)


def test_the_two_undo_models_are_told_apart() -> None:
    """验证已知工作面按是否支持草稿撤销正确区分撤销模型。"""
    assert undo_model_of("dashboard-editor") == "draft"
    assert undo_model_of("dataset-table") == "commit"
    assert undo_model_of("report-editor") == "draft"


def test_an_unknown_surface_falls_back_to_the_strict_side() -> None:
    """验证未知工作面默认回退至仅提议的严格撤销模型。"""
    assert undo_model_of("no-such-surface") == "commit"
    assert must_propose_only("no-such-surface")
