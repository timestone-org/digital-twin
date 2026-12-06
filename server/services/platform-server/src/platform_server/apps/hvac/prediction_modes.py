"""房间预测配置的用途，历史配置同时支持开机与关机。"""

from typing import Literal

from platform_server.apps.hvac.errors import ModelConfigInvalid

type PredictionMode = Literal["startup", "shutdown", "both"]


def effective_mode(mode: PredictionMode | None) -> PredictionMode:
    """返回配置的实际用途。Args: mode。"""
    return "both" if mode is None else mode


def includes_startup(mode: PredictionMode | None) -> bool:
    """是否启用开机达标预测。Args: mode。"""
    return effective_mode(mode) != "shutdown"


def includes_shutdown(mode: PredictionMode | None) -> bool:
    """是否启用关机预测。Args: mode。"""
    return effective_mode(mode) != "startup"


def require_startup(mode: PredictionMode | None) -> None:
    """要求模型启用开机预测。Args: mode。"""
    if not includes_startup(mode):
        raise ModelConfigInvalid("此模型未启用开机预测")


def require_shutdown(mode: PredictionMode | None) -> None:
    """要求模型启用关机预测。Args: mode。"""
    if not includes_shutdown(mode):
        raise ModelConfigInvalid("此模型未启用关机预测")
