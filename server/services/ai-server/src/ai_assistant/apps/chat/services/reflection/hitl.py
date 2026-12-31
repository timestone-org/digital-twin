"""提供各工作面的撤销模型及人工确认策略判定能力。"""

from typing import Literal

UndoModel = Literal["draft", "commit"]  # 工作面改动模型

SURFACE_UNDO: dict[str, UndoModel] = {  # 工作面到撤销模型的映射
    "dashboard-editor": "draft",
    "twin-editor": "draft",
    "twin2d-editor": "draft",
    "dataset-table": "commit",
    "report-editor": "draft",
    "collect-source": "commit",
    "dashboard-view": "commit",
}


def undo_model_of(surface_kind: str) -> UndoModel:
    """返回指定工作面所属的撤销模型。

    Args: surface_kind。
    """
    return SURFACE_UNDO.get(surface_kind, "commit")


def must_propose_only(surface_kind: str) -> bool:
    """判断指定工作面是否要求仅提议而不直接提交改动。

    Args: surface_kind。
    """
    return undo_model_of(surface_kind) == "commit"
