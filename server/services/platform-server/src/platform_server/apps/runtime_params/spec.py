"""参数目录描述符、允许取值与生效时间。"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from platform_server.settings import Settings

# 参数取值类型字面量集合
ParamKind = Literal["int", "float", "switch"]
INT_KIND: ParamKind = "int"  # 整数参数类型标识
FLOAT_KIND: ParamKind = "float"  # 浮点参数类型标识
SWITCH_KIND: ParamKind = "switch"  # 开关参数类型标识

Number = int | float
# 参数值联合类型，布尔值排在整数之前以保留精确类型
ParamValue = bool | int | float

# 参数变更后的生效档位字面量集合
ParamTier = Literal["instant", "reconnect", "restart"]
TIER_INSTANT: ParamTier = "instant"  # 即时生效档位
TIER_RECONNECT: ParamTier = "reconnect"  # 重连后生效档位
TIER_RESTART: ParamTier = "restart"  # 重启后生效档位

# 需二次确认的参数变更危险方向，None 表示无需确认
ParamDanger = Literal["off", "on", "decrease"]
DANGER_OFF: ParamDanger = "off"  # 由开改关需二次确认
DANGER_ON: ParamDanger = "on"  # 由关改开需二次确认
DANGER_DECREASE: ParamDanger = "decrease"  # 数值调小需二次确认


@dataclass(frozen=True)
class ParamSpec:
    """可配置运行参数的目录规格，定义键名、类型、范围、生效档位与读取方式。"""

    section: str
    key: str
    kind: ParamKind
    unit: str
    step: Number
    minimum: Number
    maximum: Number
    label: str
    hint: str
    read: Callable[[Settings], ParamValue]
    tier: ParamTier = TIER_INSTANT
    danger: ParamDanger | None = None
    # 跨服务环境变量全名，未指定时按默认规则推导
    env_override: str | None = None
