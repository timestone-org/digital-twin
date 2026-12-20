"""提供大屏模块清单、外观键词汇表与绑定槽键解析能力。"""

import re
from dataclasses import dataclass
from pathlib import Path

from pydantic import ValidationError

from platform_server.apps.dashboard.errors import ModuleCatalogUnreadable
from platform_server.apps.dashboard.schemas.module_type import (
    BindingSpecOut,
    CatalogTypeDocOut,
    ChromeKeyOut,
    ModuleCatalogOut,
    ModuleTypeOut,
)

# 模块清单文件路径
CATALOG_FILE = Path(__file__).resolve().parent.parent / "module_types.json"
ARRAY_KEY_SEPARATOR = "]."  # 数组绑定槽键分隔符
_SLOT_NAME = re.compile(r"^[a-z][A-Za-z0-9_]*$")  # 合法绑定槽名匹配规则


@dataclass(frozen=True)
class ModuleSlots:
    """一个模块声明的全部绑定槽。"""

    scalar_keys: frozenset[str]
    array_fields: dict[str, frozenset[str]]
    # 按实体固定行的数组槽名称
    entity_pinned: frozenset[str] = frozenset()


@dataclass(frozen=True)
class ModuleCatalog:
    """一份模块清单，进程内只读。"""

    catalog_version: int
    modules: tuple[ModuleTypeOut, ...]
    # 配置字段类型说明列表
    field_types: tuple[CatalogTypeDocOut, ...] = ()
    # 绑定槽数据类型说明列表
    binding_data_types: tuple[CatalogTypeDocOut, ...] = ()
    # 卡片外壳外观键词汇表
    chrome_keys: tuple[ChromeKeyOut, ...] = ()

    def known_types(self) -> frozenset[str]:
        """全部已注册的模块类型。"""
        return frozenset(module.type for module in self.modules)

    def find(self, module_type: str) -> ModuleTypeOut | None:
        """按类型取一个模块清单，没有就给 None。

        Args: module_type。
        """
        return next(
            (item for item in self.modules if item.type == module_type), None
        )

    def chrome_key_names(self) -> frozenset[str]:
        """外壳词汇表里的全部键名。"""
        return frozenset(spec.key for spec in self.chrome_keys)

    def chrome_key(self, key: str) -> ChromeKeyOut | None:
        """按键名取单个外壳外观键定义，不存在返回 None。Args: key。"""
        return next(
            (spec for spec in self.chrome_keys if spec.key == key), None
        )

    def look_keys(self, module_type: str) -> frozenset[str]:
        """获取指定模块的观感配置键集合。

        Args: module_type。
        """
        module = self.find(module_type)
        if module is None:
            return frozenset()
        return frozenset(
            field.key for field in module.config_schema
        ) - frozenset(module.content_keys or ())

    def slots(self, module_type: str) -> ModuleSlots:
        """一个模块的绑定槽。未注册的类型给空槽集。

        Args: module_type。
        """
        module = self.find(module_type)
        if module is None:
            return ModuleSlots(scalar_keys=frozenset(), array_fields={})
        return ModuleSlots(
            scalar_keys=frozenset(
                spec.key for spec in module.bindings if not spec.is_array
            ),
            array_fields={
                spec.key: _array_field_keys(spec)
                for spec in module.bindings
                if spec.is_array
            },
            entity_pinned=frozenset(
                spec.key
                for spec in module.bindings
                if spec.is_array and spec.is_entity_pinned
            ),
        )


def _array_field_keys(spec: BindingSpecOut) -> frozenset[str]:
    """提取数组绑定槽声明的全部子字段键。

    Args: spec。
    """
    return frozenset(field.key for field in spec.array_fields or ())


@dataclass(frozen=True)
class ParsedFieldKey:
    """拆开的绑定槽键。`array_index` 为空表示这是一个标量槽。"""

    slot: str
    array_index: int | None
    sub_key: str | None


def parse_field_key(field_key: str) -> ParsedFieldKey | None:
    """将字段键解析为槽名、数组序号与子槽名，不合法时返回空值。

    Args: field_key。
    """
    head, separator, sub_key = field_key.partition(ARRAY_KEY_SEPARATOR)
    if not separator:
        if not _SLOT_NAME.match(field_key):
            return None
        return ParsedFieldKey(slot=field_key, array_index=None, sub_key=None)
    slot, bracket, index = head.partition("[")
    if not bracket or not index.isdigit():
        return None
    if not _SLOT_NAME.match(slot) or not _SLOT_NAME.match(sub_key):
        return None
    return ParsedFieldKey(slot=slot, array_index=int(index), sub_key=sub_key)


def load_module_catalog() -> ModuleCatalog:
    """从提交进仓的清单文件装出目录。装不出即部署产物有问题。"""
    try:
        raw = CATALOG_FILE.read_text(encoding="utf-8")
        parsed = ModuleCatalogOut.model_validate_json(raw)
    except (OSError, ValidationError) as error:
        raise ModuleCatalogUnreadable("模块清单不可用") from error
    return ModuleCatalog(
        catalog_version=parsed.catalog_version,
        modules=tuple(parsed.modules),
        field_types=tuple(parsed.field_types),
        binding_data_types=tuple(parsed.binding_data_types),
        chrome_keys=tuple(parsed.chrome_keys),
    )
