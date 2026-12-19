"""来源配置在写入 JSONB 之前的形状与路径校验。"""

import posixpath
import re
from collections.abc import Mapping
from typing import Any
from urllib.parse import unquote

import httpx
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
)

from lib.errors import ValidationFailed

_RECORDS_PATH = re.compile(r"/api/v1/platform/dataset-tables/[^/]+/records/?")


class PlatformSourceConfig(BaseModel):
    """平台来源只接受路径和字符串分页、显示字段配置。"""

    model_config = ConfigDict(extra="forbid", strict=True)

    path: str = Field(min_length=1, json_schema_extra={"pattern": "^/(?!/)"})
    id_field: str = "row_id"
    title_field: str = ""
    page_param: str = "page"
    size_param: str = "size"

    @field_validator("path")
    @classmethod
    def validate_path(cls, given: str) -> str:
        """拒绝完整 URL 与非路径。Args: given。"""
        if not given.startswith("/") or given.startswith("//"):
            raise ValueError("来源只接受平台路径")
        return given


class UploadSourceConfig(BaseModel):
    """上传来源没有用户可配置字段。"""

    model_config = ConfigDict(extra="forbid", strict=True)


class PlatformSourcePreviewSample(BaseModel):
    """试读样例的行标识、显示标题与标题回退状态。"""

    id: str
    title: str
    is_title_fallback: bool


class PlatformSourcePreview(BaseModel):
    """试读的空结果与首行样例。"""

    sample: PlatformSourcePreviewSample | None


def check_platform_source_path(path: str) -> None:
    """拒绝内部路径、路径穿越与已知游标分页接口。Args: path。"""
    if not path.startswith("/") or path.startswith("//"):
        raise ValidationFailed("这一路来源的路径没配，或者不是一条平台路径")
    try:
        parsed = httpx.URL(path)
    except httpx.InvalidURL as error:
        raise ValidationFailed("请输入有效的业务平台接口路径") from error
    decoded = unquote(parsed.path)
    if (
        "\\" in parsed.path
        or "\\" in decoded
        or {".", ".."}.intersection(parsed.path.split("/"))
        or {".", ".."}.intersection(decoded.split("/"))
    ):
        raise ValidationFailed(
            "平台来源只支持规范的业务接口路径，不允许路径穿越"
        )
    normalized = posixpath.normpath(decoded)
    if normalized == "/internal" or normalized.startswith("/internal/"):
        raise ValidationFailed("平台来源不支持访问内部接口，请填写业务接口路径")
    if _RECORDS_PATH.fullmatch(normalized):
        raise ValidationFailed("平台来源暂不支持游标分页，请选择页码分页接口")


def validate_source_config(kind: str, config: Mapping[str, Any]) -> None:
    """拒绝没有接入的来源或无效配置，不让数据库 CHECK 代为报错。

    Args: kind, config。
    """
    models = {"platform": PlatformSourceConfig, "upload": UploadSourceConfig}
    model = models.get(kind)
    if model is None:
        raise ValidationFailed("这套部署没有接入这一路知识来源")
    try:
        validated = model.model_validate(dict(config))
    except ValidationError as error:
        raise ValidationFailed(
            "知识来源配置无效，请检查平台路径与字段配置"
        ) from error
    if isinstance(validated, PlatformSourceConfig):
        check_platform_source_path(validated.path)
