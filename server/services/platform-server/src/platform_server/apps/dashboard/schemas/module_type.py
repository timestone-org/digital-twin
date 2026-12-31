"""定义模块清单与类型说明的对外响应模型。"""

from typing import Any, Literal

from pydantic import Field

from platform_server.apps.dashboard.schemas.common import OutputModel

ConfigFieldType = Literal[
    "array",
    "boolean",
    "color",
    "dashboard-ref",
    "enum",
    "font",
    "image",
    "json",
    "number",
    "object",
    "range",
    "report-template",
    "string",
    "style",
    "textarea",
]
ConfigFieldSpan = Literal["full", "half"]
BindingDataType = Literal["boolean", "enum", "number", "string"]
ChromeKeyType = Literal["boolean", "color", "enum", "number", "number3"]
ModuleChrome = Literal["bare", "card"]
ModuleRegion = Literal["footer", "header"]


class ModuleDefaultSizeOut(OutputModel):
    """定义模块拖入画布时的默认尺寸。"""

    width: int
    height: int
    min_width: int | None = None
    min_height: int | None = None


class ConfigOptionOut(OutputModel):
    """定义枚举配置项的单个可选值。"""

    value: Any = None
    label: str


class ConfigFieldConditionOut(OutputModel):
    """定义配置字段的显示条件。"""

    key: str
    in_values: list[Any] = Field(
        validation_alias="in", serialization_alias="in"
    )
    scope: Literal["root"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class ConfigFieldOut(OutputModel):
    """定义模块的单个配置字段描述。"""

    key: str
    label: str
    type: ConfigFieldType
    default: Any = None
    options: list[ConfigOptionOut] | None = None
    placeholder: str | None = None
    group: str | None = None
    help: str | None = None
    span: ConfigFieldSpan | None = None
    when: ConfigFieldConditionOut | None = None
    min: float | None = None
    max: float | None = None
    step: float | None = None
    item_schema: list["ConfigFieldOut"] | None = None
    item_label_key: str | None = None
    min_items: int | None = None
    max_items: int | None = None
    fields: list["ConfigFieldOut"] | None = None


class BindingSpecOut(OutputModel):
    """定义模块声明的数据绑定入口规格。"""

    key: str
    label: str
    data_type: BindingDataType
    is_required: bool = False
    enum_map: dict[str, str] | None = None
    is_array: bool = False
    is_entity_pinned: bool = False
    array_fields: list["BindingSpecOut"] | None = None
    is_time_series: bool = False


class ConfigPresetOut(OutputModel):
    """定义模块级外观预设配置。"""

    id: str
    label: str
    hint: str | None = None
    config: dict[str, Any] = Field(default_factory=dict[str, Any])


class ModuleSubEditorOut(OutputModel):
    """定义配置键对应的独立子编辑器信息。"""

    config_key: str
    route_name: str
    label: str
    hint: str | None = None


class CatalogTypeDocOut(OutputModel):
    """定义配置或绑定数据类型的说明条目。"""

    type: str
    doc: str


class ChromeKeyOut(OutputModel):
    """定义卡片外壳通用样式键描述。"""

    key: str
    type: ChromeKeyType
    values: list[str] | None = None


class ModuleTypeOut(OutputModel):
    """定义单个模块类型的完整清单描述。"""

    type: str
    display_name: str
    category: str
    description: str | None = None
    icon: str | None = None
    keywords: list[str] = Field(default_factory=list[str])
    default_size: ModuleDefaultSizeOut
    config_schema: list[ConfigFieldOut] = Field(
        default_factory=list[ConfigFieldOut]
    )
    bindings: list[BindingSpecOut] = Field(default_factory=list[BindingSpecOut])
    chrome: ModuleChrome = "card"
    is_container: bool = False
    region: ModuleRegion | None = None
    version: int = 1
    config_presets: list[ConfigPresetOut] = Field(
        default_factory=list[ConfigPresetOut]
    )
    default_config: dict[str, Any] = Field(default_factory=dict[str, Any])
    sub_editor: ModuleSubEditorOut | None = None
    content_keys: list[str] | None = None


class ModuleCatalogOut(OutputModel):
    """定义完整模块清单及配套类型说明。"""

    catalog_version: int
    field_types: list[CatalogTypeDocOut] = Field(
        default_factory=list[CatalogTypeDocOut]
    )
    binding_data_types: list[CatalogTypeDocOut] = Field(
        default_factory=list[CatalogTypeDocOut]
    )
    chrome_keys: list[ChromeKeyOut] = Field(default_factory=list[ChromeKeyOut])
    modules: list[ModuleTypeOut]


class ModuleTypeDetailOut(ModuleTypeOut):
    """定义单个模块类型详情及配套类型说明。"""

    field_types: list[CatalogTypeDocOut] = Field(
        default_factory=list[CatalogTypeDocOut]
    )
    binding_data_types: list[CatalogTypeDocOut] = Field(
        default_factory=list[CatalogTypeDocOut]
    )
    chrome_keys: list[ChromeKeyOut] = Field(default_factory=list[ChromeKeyOut])
