"""工作流候选版本的兼容筛选、冻结指标与批量读取。"""

import uuid

import pytest
from conftest import AppContext
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession

from integration.ac_model_helpers import (
    PREFIX,
    SignHeaders,
)
from integration.hvac_workflow_helpers import calibrated_room
from integration.modeling_helpers import (
    data_of,
)
from platform_server.apps.hvac.catalog import AC_MANAGE, AC_VIEW
from platform_server.apps.modeling.catalog import (
    MODELING_PUBLISH,
    MODELING_VIEW,
)
from platform_server.apps.modeling.models import (
    ModelingModelVersion,
    ModelingRun,
)

pytestmark = pytest.mark.requires_postgres


async def _add_stale_versions(session: AsyncSession, pooled: str) -> None:
    """构造比兼容版本更新的 201 个旧特征版本。Args: session, pooled。"""
    base = await session.get(ModelingModelVersion, uuid.UUID(pooled))
    assert base is not None
    stale_source = {**base.serving_json["hvac_source"], "feature_version": -1}
    runs = [
        ModelingRun(
            pipeline_id=base.pipeline_id,
            status="succeeded",
            trigger="manual",
            graph_snapshot={},
        )
        for _ in range(201)
    ]
    session.add_all(runs)
    await session.flush()
    session.add_all(
        [
            ModelingModelVersion(
                pipeline_id=base.pipeline_id,
                run_id=run.id,
                version=index,
                name=base.name,
                algo=base.algo,
                task=base.task,
                servable=True,
                serving_channel=base.serving_channel,
                serving_json={**base.serving_json, "hvac_source": stale_source},
                feature_keys=base.feature_keys,
                target_key=base.target_key,
                metrics_json={},
                fingerprint_json={},
            )
            for index, run in enumerate(runs, start=base.version + 1)
        ]
    )
    await session.flush()


async def test_candidates_retain_older_versions_without_individual_lookups(
    app_context: AppContext, sign: SignHeaders
) -> None:
    """验证候选接口保留旧兼容版本并单次批量查询返回冻结指标。

    Args: app_context, sign。
    """
    author = sign(
        [AC_MANAGE, AC_VIEW, MODELING_PUBLISH, MODELING_VIEW, "modeling:run"]
    )
    _, model_id, single, pooled = await calibrated_room(app_context, author)
    session = app_context.session
    await _add_stale_versions(session, pooled)
    statements: list[str] = []

    def record(
        _conn: object, _cursor: object, statement: str, *_rest: object
    ) -> None:
        """记录针对模型版本表的查询语句。

        Args: _conn, _cursor, statement, _rest。
        """
        if "FROM platform.modeling_model_versions" in statement:
            statements.append(statement)

    engine = (await session.connection()).sync_connection
    event.listen(engine, "before_cursor_execute", record)
    try:
        response = await app_context.client.get(
            f"{PREFIX}/ac-models/{model_id}/workflow-candidates", headers=author
        )
        assert response.status_code == 200
        assert {item["model_version_id"] for item in data_of(response)} == {
            single,
            pooled,
        }
        assert len(statements) == 1
        selected = next(
            item
            for item in data_of(response)
            if item["model_version_id"] == single
        )
        source = await session.get(ModelingModelVersion, uuid.UUID(single))
        assert source is not None
        assert selected["pipeline_id"] == str(source.pipeline_id)
        assert selected["evaluation_mae"] == source.metrics_json["mae"] == 0
        assert selected["evaluation_rmse"] == source.metrics_json["rmse"] == 0
    finally:
        event.remove(engine, "before_cursor_execute", record)
