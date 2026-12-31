"""平台来源部分更新的请求模型。"""

from typing import Annotated, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from knowledge_server.apps.knowledge.models.source import NAME_MAX_LENGTH


class _SourcePatch(BaseModel):
    """来源部分更新模型的公共校验基类。"""

    model_config = ConfigDict(
        extra="forbid", strict=True, json_schema_extra={"minProperties": 1}
    )

    @field_validator("*", mode="before")
    @classmethod
    def _non_null(cls, value: object) -> object:
        """拒绝空值字段提交。Args: value。"""
        if value is None:
            raise ValueError("请提交有效的字段值")
        return value

    @model_validator(mode="after")
    def _non_empty(self) -> Self:
        """校验至少包含一个待更新字段。"""
        if not self.model_fields_set:
            raise ValueError("请至少提交一个要修改的字段")
        return self


type _OptionalText = str | SkipJsonSchema[None]


class PlatformSourcePatch(_SourcePatch):
    """平台来源配置的部分更新模型。"""

    path: _OptionalText = Field(default_factory=lambda: None)
    id_field: _OptionalText = Field(default_factory=lambda: None)
    title_field: _OptionalText = Field(default_factory=lambda: None)
    page_param: _OptionalText = Field(default_factory=lambda: None)
    size_param: _OptionalText = Field(default_factory=lambda: None)


class SourceMetadataIn(_SourcePatch):
    """平台来源名称与配置的部分更新模型。"""

    name: (
        Annotated[
            str,
            StringConstraints(
                strip_whitespace=True, min_length=1, max_length=NAME_MAX_LENGTH
            ),
        ]
        | SkipJsonSchema[None]
    ) = Field(default_factory=lambda: None)
    config: PlatformSourcePatch | SkipJsonSchema[None] = Field(
        default_factory=lambda: None
    )
