"""管理查询、归档恢复与受修订保护的部署切换契约。"""

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Self

from pydantic import ConfigDict, Field, model_validator

from lib.web import MAX_PAGE, PageParams
from platform_server.apps.modeling.protocols import ModelTask, RunStatus
from platform_server.apps.modeling.schemas.common import (
    InputModel,
    OutputModel,
    SearchText,
    Utc,
)
from platform_server.apps.modeling.schemas.deployment import ModelDeploymentCode


class ManagementListQuery(InputModel):
    """表示支持页码或游标模式的通用列表查询参数。"""

    pagination: Literal["page", "cursor"] = "page"
    page: int = Field(default=1, ge=1, le=MAX_PAGE)
    size: int = Field(default=20, ge=1, le=200)
    after: str | None = Field(default=None, max_length=4096)
    limit: int = Field(default=100, ge=1, le=200)
    q: SearchText = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def validate_pagination(self) -> Self:
        """校验分页模式与游标参数的组合是否合法。"""
        if self.pagination == "page" and self.after is not None:
            raise ValueError("after 仅用于 pagination=cursor")
        return self


class InstanceListQuery(ManagementListQuery):
    """表示流水线实例列表查询参数。"""

    code: str | None = Field(default=None, max_length=64)
    template_id: uuid.UUID | None = None
    latest_run_status: RunStatus | None = None
    has_runs: bool | None = None
    archived: Literal["active", "archived", "all"] = "active"


class HistoryListQuery(ManagementListQuery):
    """表示历史记录列表的筛选与时间范围查询参数。"""

    instance_id: uuid.UUID | None = None
    pipeline_id: uuid.UUID | None = None
    created_since: datetime | None = Field(
        default=None, alias="created_at__gte"
    )
    created_until: datetime | None = Field(default=None, alias="created_at__lt")

    @model_validator(mode="after")
    def validate_history(self) -> Self:
        """校验实例标识一致性与带时区的时间区间。"""
        if (
            self.instance_id
            and self.pipeline_id
            and self.instance_id != self.pipeline_id
        ):
            raise ValueError("instance_id 与 pipeline_id 不一致")
        for value in (self.created_since, self.created_until):
            if value is not None and value.utcoffset() is None:
                raise ValueError("时间必须带时区")
        if (
            self.created_since
            and self.created_until
            and self.created_since >= self.created_until
        ):
            raise ValueError("起止时间区间无效")
        return self


class RunListQuery(HistoryListQuery):
    """表示运行记录列表查询参数。"""

    status: RunStatus | None = None


class VersionListQuery(HistoryListQuery):
    """表示模型版本列表查询参数。"""

    task: ModelTask | None = None
    is_servable: bool | None = None
    archived: Literal["active", "archived", "all"] = "active"
    folder_id: uuid.UUID | None = None
    is_unfiled: bool = False

    @model_validator(mode="after")
    def validate_folder(self) -> Self:
        """校验仅未归类与指定文件夹筛选条件互斥。"""
        if self.is_unfiled and self.folder_id is not None:
            raise ValueError("仅未归类与指定文件夹不能同时选择")
        return self


class ArchiveIn(InputModel):
    """表示归档或恢复操作的修订校验参数。"""

    expected_revision: int | None = Field(default=None, ge=1)


class DeploymentSwitchIn(InputModel):
    """表示受修订保护的部署版本切换请求。"""

    expected_revision: int = Field(ge=1)
    model_version_id: uuid.UUID
    is_signature_change_confirmed: bool = False


class DeploymentRollbackIn(InputModel):
    """表示受修订保护的部署版本回滚请求。"""

    expected_revision: int = Field(ge=1)
    switch_id: uuid.UUID
    is_signature_change_confirmed: bool = False


class DeploymentSwitchOut(OutputModel):
    """表示部署版本切换或回滚的审计记录。"""

    id: uuid.UUID
    deployment_id: uuid.UUID | None
    deployment_code: str
    from_model_version_id: uuid.UUID
    to_model_version_id: uuid.UUID
    revision: int
    rollback_of_id: uuid.UUID | None
    is_signature_change_confirmed: bool
    created_by_name: str
    created_at: Utc


@dataclass(frozen=True)
class ManagementCursor:
    """表示管理列表游标分页的位置锚点。"""

    created_at: datetime
    identity: uuid.UUID


class CursorListQuery(ManagementListQuery):
    """表示仅支持游标分页的列表查询参数。"""

    pagination: Literal["page", "cursor"] = "cursor"

    @model_validator(mode="after")
    def require_cursor(self) -> Self:
        """校验查询请求必须使用游标分页模式。"""
        if self.pagination != "cursor":
            raise ValueError("此集合只支持游标分页")
        return self


class OptionalPageListQuery(InputModel):
    """表示可选分页的列表查询参数。"""

    page: int | None = Field(default=None, ge=1, le=MAX_PAGE)
    size: int | None = Field(default=None, ge=1, le=200)
    q: SearchText = Field(default=None, max_length=128)

    @property
    def page_params(self) -> PageParams | None:
        """将可选分页字段转换为分页参数，未指定时返回空值。"""
        if self.page is None and self.size is None:
            return None
        return PageParams(page=self.page or 1, size=self.size or 20)


class BindingListQuery(OptionalPageListQuery):
    """表示公式绑定列表的检索与可选分页查询参数。"""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)


class DeploymentListQuery(OptionalPageListQuery):
    """表示对外服务部署列表的筛选与可选分页查询参数。"""

    code: ModelDeploymentCode | None = None
    model_version_id: uuid.UUID | None = None
    instance_id: uuid.UUID | None = None
    is_enabled: bool | None = None
