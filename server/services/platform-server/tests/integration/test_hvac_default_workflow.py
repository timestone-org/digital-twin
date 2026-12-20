"""旧内置图不能启动新训练。"""

import uuid

import pytest
from conftest import AppContext

from integration.ac_model_helpers import PREFIX, seed_room
from integration.modeling_helpers import create_pipeline
from integration.test_hvac_duration_templates import _configured_graph

pytestmark = pytest.mark.requires_postgres


async def test_legacy_graph_must_be_replaced_before_training(
    app_context: AppContext,
) -> None:
    """验证旧内置工作流图在训练前必须被替换并拒绝启动。Args: app_context。"""
    room = await seed_room(app_context.session)
    graph = _configured_graph("hvac_startup_default", room.room_id)
    pipeline = await create_pipeline(
        app_context.client, "retired-" + uuid.uuid4().hex[:8], graph
    )
    response = await app_context.client.post(
        f"{PREFIX}/modeling-pipelines/{pipeline['id']}:run",
        json={"is_keeping_frames": True},
    )
    assert response.status_code == 400, response.text
    assert "hvac_startup_model" in response.text
