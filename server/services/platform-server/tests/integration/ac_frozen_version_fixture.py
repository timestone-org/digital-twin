"""为点位和路由测试提供确定的冻结工作流；训练另由真实运行集成测试覆盖。"""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.hvac.modeling.features import FEATURE_VERSION
from platform_server.apps.hvac.models import AcModel
from platform_server.apps.hvac.models.workflow_binding import AcWorkflowBinding
from platform_server.apps.modeling.models import (
    ModelingModelVersion,
    ModelingRun,
)


async def seed_workflow_version(
    session: AsyncSession,
    model: AcModel,
    fingerprint: str,
    running_set: list[str],
    *,
    feature: str = "hour_sin",
) -> None:
    for serial in (None, running_set[0]):
        version = await _version(session, model, fingerprint, serial, feature)
        session.add(
            AcWorkflowBinding(
                model_id=model.id,
                kind="hvac_startup",
                serial=serial or "",
                model_version_id=version.id,
                updated_by="fixture",
            )
        )
    await session.flush()


async def _version(
    session: AsyncSession,
    model: AcModel,
    fingerprint: str,
    serial: str | None,
    feature: str,
) -> ModelingModelVersion:
    run = ModelingRun(
        pipeline_id=model.training_pipeline_id,
        status="succeeded",
        trigger="manual",
        graph_snapshot={},
    )
    session.add(run)
    await session.flush()
    number = await session.scalar(
        select(func.max(ModelingModelVersion.version)).where(
            ModelingModelVersion.pipeline_id == model.training_pipeline_id
        )
    )
    version = ModelingModelVersion(
        pipeline_id=model.training_pipeline_id,
        run_id=run.id,
        version=(number or 0) + 1,
        name="点位验证",
        algo="linear_regression",
        task="regression",
        servable=True,
        serving_channel="json",
        feature_keys=[feature],
        target_key="duration_minutes",
        metrics_json={},
        fingerprint_json={},
        serving_json=_serving(model, fingerprint, serial, feature),
    )
    session.add(version)
    await session.flush()
    return version


def _serving(
    model: AcModel, fingerprint: str, serial: str | None, feature: str
) -> dict[str, object]:
    source = {
        "kind": "hvac_startup",
        "room_id": str(model.room_id),
        "serial": serial,
        "configuration_fingerprint": fingerprint,
        "feature_version": FEATURE_VERSION,
    }
    return {
        "format_version": "1.0",
        "task": "regression",
        "input_columns": [feature],
        "hvac_source": source,
        "steps": [
            {
                "operator": "linear_regression",
                "config": {},
                "fitted": {
                    "coef": {
                        feature: (
                            -1.0 if feature.startswith("winter_") else 0.0
                        )
                    },
                    "intercept": 30.0,
                },
                "expected_input_columns": [feature],
            }
        ],
    }
