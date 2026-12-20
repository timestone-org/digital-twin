"""定义工作流文件夹管理与批量移动的请求和响应契约。"""

import uuid
from typing import Annotated

from pydantic import Field, StringConstraints

from platform_server.apps.modeling.schemas.common import (
    InputModel,
    OutputModel,
    Utc,
)

type FolderName = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=96,
        pattern=r"^[^\x00-\x1f\x7f]+$",
    ),
]


class PipelineFolderRenameIn(InputModel):
    """重命名工作流文件夹的请求契约。"""

    name: FolderName


class PipelineFolderCreateIn(PipelineFolderRenameIn):
    """创建工作流文件夹的请求契约。"""

    parent_id: uuid.UUID | None = None


class PipelineFolderOut(OutputModel):
    """工作流文件夹信息及直属工作流计数契约。"""

    id: uuid.UUID
    name: str
    parent_id: uuid.UUID | None
    workflow_count: int
    created_at: Utc
    updated_at: Utc


class PipelineMoveIn(InputModel):
    """批量移动工作流至目标文件夹或根目录的请求契约。"""

    pipeline_ids: list[uuid.UUID] = Field(min_length=1, max_length=200)
    folder_id: uuid.UUID | None


class PipelineMoveOut(OutputModel):
    """批量移动工作流的结果计数契约。"""

    moved_count: int
