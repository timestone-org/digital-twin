"""定义流水线迁移文档与导入预检的请求和响应契约。"""

import uuid
from typing import Literal

from pydantic import Field, model_validator

from platform_server.apps.modeling.schemas.common import (
    InputModel,
    Label,
    Note,
    OutputModel,
    PipelineCode,
)
from platform_server.apps.modeling.schemas.graph import PipelineGraph

MAX_TRANSFER_BYTES = 2 * 1024 * 1024  # 迁移文档最大字节数


class TransferPipeline(InputModel):
    """可迁移的流水线定义契约。"""

    code: PipelineCode
    name: Label
    description: Note | None = None
    graph: PipelineGraph


class TransferOperator(InputModel):
    """迁移文档引用的算子契约版本。"""

    operator: str = Field(min_length=1, max_length=64)
    spec_version: str = Field(min_length=1, max_length=32)


class PipelineTransferDocument(InputModel):
    """不含运行与部署状态的便携流水线文档契约。"""

    format_version: Literal["1.0"]
    pipeline: TransferPipeline
    operators: list[TransferOperator] = Field(max_length=200)

    @model_validator(mode="after")
    def check_size(self) -> "PipelineTransferDocument":
        """校验迁移文档序列化后的字节体积上限。"""
        if len(self.model_dump_json().encode()) > MAX_TRANSFER_BYTES:
            raise ValueError("流水线 JSON 不能超过 2 MB")
        return self


class PipelineImportIn(InputModel):
    """导入迁移文档为独立流水线的请求契约。"""

    document: PipelineTransferDocument
    code: PipelineCode
    name: Label
    description: Note | None = None
    folder_id: uuid.UUID | None = None


class TransferIssue(OutputModel):
    """导入预检中可定位的问题或待配置提示。"""

    level: Literal["error", "warning"]
    message: str
    node_id: str = ""
    edge_id: str = ""


class PipelineImportInspection(OutputModel):
    """无副作用的流水线导入预检结果契约。"""

    document: PipelineTransferDocument
    can_import: bool
    issues: list[TransferIssue]
    source_table_codes: list[str]
    node_count: int
    edge_count: int
