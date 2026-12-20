"""提供三维模型压缩档位目录与规格查询能力。"""

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType

ORIGINAL = "original"  # 原始模型档位名称
MODEL_VARIANTS = (ORIGINAL, "high", "medium", "low")  # 全部模型档位（高至低）
DERIVED_VARIANTS = ("high", "medium", "low")  # 平台派生压缩档位


@dataclass(frozen=True)
class VariantSpec:
    """单个压缩档位的规格定义。"""

    variant: str
    label: str
    simplify_ratio: float  # 几何面数保留比例
    hint: str  # 档位说明文案


_HIGH = VariantSpec(  # 高画质档位规格
    variant="high",
    label="高画质",
    simplify_ratio=1.0,
    hint="不减面，只做无损几何压缩。画质与原件无差别",
)

_MEDIUM = VariantSpec(  # 中等画质档位规格
    variant="medium",
    label="中等",
    simplify_ratio=0.5,
    hint="面数减半。值班大屏、远景够用",
)

_LOW = VariantSpec(  # 轻量画质档位规格
    variant="low",
    label="轻量",
    simplify_ratio=0.25,
    hint="面数减到四分之一。缩略预览、低配机器、弱网",
)

_SPECS: Mapping[str, VariantSpec] = MappingProxyType(  # 派生档位规格映射
    {spec.variant: spec for spec in (_HIGH, _MEDIUM, _LOW)}
)


def spec_of(variant: str) -> VariantSpec | None:
    """获取指定派生档位的规格，原始或未知档位返回空。

    Args: variant。
    """
    return _SPECS.get(variant)


def derived() -> tuple[str, ...]:
    """返回全部派生压缩档位名称。"""
    return DERIVED_VARIANTS


def is_known(variant: str) -> bool:
    """判断指定档位名称是否在目录中。

    Args: variant。
    """
    return variant in MODEL_VARIANTS
