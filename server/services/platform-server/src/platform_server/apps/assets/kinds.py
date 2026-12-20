"""定义素材类型白名单、内容类型约束与大小上限。"""

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType

ASSET_KINDS = ("model", "image", "icon")  # 支持的素材类型标识

KIB = 1024  # 1 KiB 字节数
MIB = 1024 * KIB  # 1 MiB 字节数
GIB = 1024 * MIB  # 1 GiB 字节数


@dataclass(frozen=True)
class KindSpec:
    """单类素材的类型与大小约束定义。"""

    kind: str
    content_types: tuple[str, ...]  # 允许的内容类型
    max_bytes: int
    label: str

    def accepts(self, content_type: str) -> bool:
        """判断内容类型是否受该素材类型允许。

        Args: content_type。
        """
        return content_type in self.content_types


_MODEL = KindSpec(  # 三维模型素材约束
    kind="model",
    content_types=(
        "model/gltf-binary",
        "model/gltf+json",
        "application/octet-stream",
    ),
    max_bytes=2 * GIB,
    label="三维模型",
)

_IMAGE = KindSpec(  # 图片素材约束
    kind="image",
    content_types=(
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/svg+xml",
    ),
    max_bytes=16 * MIB,
    label="图片",
)

_ICON = KindSpec(  # 图标素材约束
    kind="icon",
    content_types=("image/svg+xml", "image/png"),
    max_bytes=512 * KIB,
    label="图标",
)

_SPECS: Mapping[str, KindSpec] = MappingProxyType(  # 类型标识到约束映射
    {spec.kind: spec for spec in (_MODEL, _IMAGE, _ICON)}
)

MIN_UPLOAD_BYTES = 1  # 最小允许上传字节数


def spec_of(kind: str) -> KindSpec | None:
    """按类型标识获取约束定义，未登记时返回 None。

    Args: kind。
    """
    return _SPECS.get(kind)


def kinds() -> tuple[str, ...]:
    """返回全部已登记的素材类型标识。"""
    return ASSET_KINDS
