"""建模持久命令的操作选择和查询回执。"""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, JsonValue

from lib.web.response import FieldErrorOut

CommandOperation = Literal[
    "import_pipeline",
    "create_instance",
    "configure_instance",
    "train_instance",
    "run_pipeline",
    "publish_version",
    "deploy_instance",
    "create_deployment",
    "update_deployment",
    "archive_instance",
    "restore_instance",
    "archive_version",
    "restore_version",
    "switch_deployment",
    "rollback_deployment",
    "update_version",
    "retire_version",
    "delete_deployment",
    "cancel_run",
    "deploy_run",
    "delete_run",
    "delete_pipeline",
    "create_workflow_from_template",
    "create_model_folder",
    "rename_model_folder",
    "create_pipeline_folder",
    "rename_pipeline_folder",
    "delete_pipeline_folder",
    "move_pipelines",
]
CommandState = Literal["pending", "unknown", "succeeded", "failed"]


class CommandFailureOut(BaseModel):
    """表示建模命令执行失败时的错误信息与字段明细。"""

    code: int
    message: str
    details: list[FieldErrorOut]


class CommandResourceOut(BaseModel):
    """表示建模命令关联的资源标识。"""

    id: uuid.UUID


class ModelingCommandOut(BaseModel):
    """表示建模持久命令的状态与执行回执。"""

    id: uuid.UUID
    operation: CommandOperation
    resource_id: uuid.UUID | None
    state: CommandState
    http_status: int | None
    result: dict[str, JsonValue] | None
    error: CommandFailureOut | None
    created_at: datetime
    completed_at: datetime | None
    trace_id: str
    is_verification_required: bool
