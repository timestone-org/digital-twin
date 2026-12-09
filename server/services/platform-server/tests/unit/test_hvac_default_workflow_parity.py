"""空调只有通用、可编辑的工作流训练算子可用。"""

from platform_server.apps.modeling.operators import registry


def test_legacy_startup_operator_is_retired() -> None:
    assert not registry.has("hvac_startup_model")
    assert registry.has("regression_model")
    assert registry.has("hvac_startup_source")
    assert registry.has("hvac_shutdown_source")
