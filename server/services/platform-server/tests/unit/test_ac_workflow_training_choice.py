"""空调配置创建时保留选择的训练工作流。"""

import uuid

from platform_server.apps.hvac.schemas.ac_model import AcModelCreateIn


def test_create_keeps_workflow_training_source() -> None:
    pipeline_id = uuid.uuid4()
    request = AcModelCreateIn.model_validate(
        {
            "name": "房间回归",
            "room_id": uuid.uuid4(),
            "serving_sets": [["K01"]],
            "training_pipeline_id": pipeline_id,
        }
    )
    assert request.model_dump()["training_pipeline_id"] == pipeline_id
