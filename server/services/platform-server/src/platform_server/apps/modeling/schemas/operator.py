"""算子目录及其端口描述的对外出参契约。"""

from typing import Any

from pydantic import Field

from platform_server.apps.modeling.canvas_protocol import omit_canvas_field
from platform_server.apps.modeling.protocols import ObservationKind
from platform_server.apps.modeling.schemas.common import OutputModel


class PortOut(OutputModel):
    """算子输入或输出端口的对外描述。"""

    name: str
    contract: str
    label: str
    is_required: bool
    description: str


class OperatorOut(OutputModel):
    """算子的完整对外能力与配置描述。"""

    code: str
    name: str
    description: str
    category: str
    spec_version: str
    icon: str
    inputs: list[PortOut]
    outputs: list[PortOut]
    config_schema: dict[str, Any] = Field(default_factory=dict[str, Any])
    fit_required: bool
    serving_enabled: bool
    serving_window_required: bool
    serving_channel: str


class CanvasOperatorOut(OperatorOut):
    """包含画布观察能力的算子对外描述。"""

    observation_kinds: dict[str, list[ObservationKind]] = Field(
        exclude_if=omit_canvas_field,
        default_factory=dict[str, list[ObservationKind]],
    )
