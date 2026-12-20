"""提供客户端工具规格声明，浏览器执行工具不在服务端直接运行。"""

from typing import Any

from ai_assistant.apps.chat.services.tools.providers.client_specs import (
    core,
    interaction,
    look,
    report,
    twin,
    twin2d,
)
from llmcore.tools.ports import RunsElsewhere
from llmcore.tools.shapes import ToolSpec


class ClientTools:
    """向浏览器下发执行的客户端工具提供者。"""

    name = "client"

    def specs(self) -> tuple[ToolSpec, ...]:
        """按固定契约顺序汇总全部客户端工具规格。"""
        return (
            core.CLIENT_SPECS
            + report.REPORT_SPECS
            + twin.TWIN_SPECS
            + interaction.INTERACTION_SPECS
            + look.LOOK_SPECS
            + twin2d.TWIN2D_SPECS
        )

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """拒绝在服务端执行客户端工具。Args: name, arguments。"""
        raise RunsElsewhere(
            f"{name} 在浏览器里执行，服务端没有它的实现；"
            f"它本该随回合交给前端（收到 {len(arguments)} 个入参）"
        )
