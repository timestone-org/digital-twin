"""运行摘要预算耗尽时的模型与评估摘要保留测试。"""

import pytest

from platform_server.apps.modeling.services import preview, run_executor

MODEL = {  # 模型摘要样例
    "kind": preview.KIND_MODEL,
    "algo": "linear_regression",
    "task": "regression",
    "hyper_params": {},
    "feature_keys": ["温度"],
    "target_key": "能耗",
    "serving_channel": "params",
    "fitted": {"intercept": 1.0},
}
METRICS = {  # 评估摘要样例
    "kind": preview.KIND_METRICS,
    "task": "regression",
    "metrics": {"r2": 0.9},
}


@pytest.mark.parametrize(
    ("port", "summary"), [("model", MODEL), ("metrics", METRICS)]
)
def test_model_and_metrics_survive_an_exhausted_run_budget(
    monkeypatch: pytest.MonkeyPatch, port: str, summary: dict[str, object]
) -> None:
    """验证预算耗尽后仍保留模型与评估摘要。

    Args: monkeypatch, port, summary。
    """
    monkeypatch.setattr(preview, "RUN_PREVIEW_MAX_BYTES", 10)
    kept, _ = run_executor._Budget().take(
        {port: preview.prepare_preview(summary)}
    )
    assert kept[port] == summary
