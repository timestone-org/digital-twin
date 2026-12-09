"""历史评估序列化及工作流训练派发的失败回执。"""

import uuid
from dataclasses import asdict

from platform_server.apps.hvac.crud import ac_model_crud
from platform_server.apps.hvac.modeling.evaluation import ModelMetrics
from platform_server.apps.hvac.models import AcTrainingSchedule
from platform_server.apps.hvac.services.sessions import Sessions


def metrics_to_json(metrics: ModelMetrics) -> dict[str, object]:
    """评估 → JSONB 形状；PATCH 改服务组合后就地重汇总也走它。

    Args: metrics。
    """
    return {
        "overall": asdict(metrics.overall),
        "by_set": {
            key: asdict(block) if block is not None else None
            for key, block in metrics.by_set.items()
        },
    }


async def mark_failed(
    database: Sessions,
    model_id: uuid.UUID,
    *,
    dispatch_id: uuid.UUID | None,
    reason: str,
) -> None:
    """仅更新仍属于本次运行的配置与计划；保留先前启用的版本。"""
    async with database.session() as session:
        model = await ac_model_crud.lock(session, model_id)
        if model is None or model.training_dispatch_id != dispatch_id:
            return
        rule = await session.get(AcTrainingSchedule, model_id)
        scheduled = rule is not None and rule.last_dispatch_id == dispatch_id
        if rule is not None and scheduled:
            rule.last_status = "failed"
            rule.last_reason = reason
        model.status = (
            "ready" if scheduled and model.trained_at is not None else "failed"
        )
        model.error = None if model.status == "ready" else reason
