"""参数目录描述符、允许取值与生效时间。"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from platform_server.settings import Settings

# 取值类型。⚠ 字面量不是数字：数字枚举在两个仓之间对不上号时没有任何提示
ParamKind = Literal["int", "float", "switch"]
INT_KIND: ParamKind = "int"
FLOAT_KIND: ParamKind = "float"
SWITCH_KIND: ParamKind = "switch"

Number = int | float
# ⚠ bool 在前：它是 int 的子类，排在后面会被静默收成 0/1
ParamValue = bool | int | float

# 生效档位。非即时档要在界面上如实说「还没生效」
ParamTier = Literal["instant", "reconnect", "restart"]
TIER_INSTANT: ParamTier = "instant"
TIER_RECONNECT: ParamTier = "reconnect"
TIER_RESTART: ParamTier = "restart"

# 危险方向：危险性挂在**变更方向**上而不是字段上。`off` = 由开改关危险，
# `on` = 由关改开危险，`decrease` = 调小危险；None = 任何方向都不需要二次确认。
# ⚠ 同为开关，危险方向可以相反：采集开关关掉只是不再出新行，而清理开关**打开**
# 就开始真实删数据。照抄另一个开关的取值等于把二次确认弹在安全的那一侧
ParamDanger = Literal["off", "on", "decrease"]
DANGER_OFF: ParamDanger = "off"
DANGER_ON: ParamDanger = "on"
DANGER_DECREASE: ParamDanger = "decrease"


@dataclass(frozen=True)
class ParamSpec:
    """一个可编辑项的登记信息。

    `key` 即配置对象上的字段名，也是对外的键；`read` 是同一个字段的取值口，
    多一个访问器换来的是零 `getattr`，两者对不上由用例钉死。
    采集/归档分组的 `read` 回的是**部署默认值**（消费者在另一个进程），
    对应的环境变量名由 `env_override` 指向 collector 侧。
    """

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
    # 键对应的环境变量全名在**别的服务**上时由它给出（如 COLLECT_*）
    env_override: str | None = None
