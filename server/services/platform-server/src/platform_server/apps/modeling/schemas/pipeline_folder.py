"""工作流文件夹和移动操作的 HTTP 形状。"""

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
    """修改文件夹名称。"""

    name: FolderName


class PipelineFolderCreateIn(PipelineFolderRenameIn):
    """在根目录或现有文件夹下新建。"""

    parent_id: uuid.UUID | None = None


class PipelineFolderOut(OutputModel):
    """文件夹与它直接包含的可编辑工作流数量。"""

    id: uuid.UUID
    name: str
    parent_id: uuid.UUID | None
    workflow_count: int
    created_at: Utc
    updated_at: Utc


class PipelineMoveIn(InputModel):
    """一次移动全部指定工作流，目标为空表示移出文件夹。"""

    pipeline_ids: list[uuid.UUID] = Field(min_length=1, max_length=200)
    folder_id: uuid.UUID | None


class PipelineMoveOut(OutputModel):
    """实际变更了文件夹的工作流数量。"""

    moved_count: int
