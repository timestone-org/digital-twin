"""客户端工具那一路：反问与采集卡片，只交规格，不执行。

⚠ `user.ask` 的参数形状与助手那边**逐字相同**：浏览器里实现它的是同一份代码
（`web/app/src/features/ai/builtinTools.ts`），形状漂开前端就渲染不出选项。
由契约测试钉住。

⚠ `run` 恒抛而不是静默成功。静默成功会让模型以为问过了、接着往下走，最后按
它自己猜的那个选项答了，而用户根本没见到问题。
"""

from typing import Any

from knowledge_server.apps.chat.services.tools.collect import COLLECT_SPECS
from llmcore.tools.ports import RunsElsewhere
from llmcore.tools.shapes import ToolSpec, object_schema, string_schema

ASK_TOOL = "user.ask"

ASK_SPEC = ToolSpec(
    name=ASK_TOOL,
    description=(
        "消除歧义时给用户选择，必须单独成批。返回选择或取消；采集选择取消时停止，不猜测点位。"
    ),
    parameters=object_schema(
        {
            "question": string_schema("一句话问题，一次只问一件事"),
            "options": {
                "type": "array",
                "description": "备选项，2–6 个，最可能的排第一个",
                "items": {
                    "type": "object",
                    "properties": {
                        "value": string_schema("这一项的取值，回执按它认"),
                        "label": string_schema("按钮上的字，一行以内"),
                        "hint": string_schema("补一句这一项意味着什么，可省"),
                    },
                    "required": ["value", "label"],
                    "additionalProperties": False,
                },
            },
            "allow_multiple": {
                "type": "boolean",
                "description": "允许多选，缺省 false",
            },
            "allow_free_text": {
                "type": "boolean",
                "description": (
                    "除选项外再给一个输入框，缺省 false；给了也仍然要给选项"
                ),
            },
        },
        ["question", "options"],
    ),
    runs_on="client",
    is_exclusive=True,
)


class ClientTools:
    """下发到浏览器执行的那一批：反问与只读采集工具。"""

    name = "client"

    def specs(self) -> tuple[ToolSpec, ...]:
        """这一路提供哪些工具。"""
        return (ASK_SPEC, *COLLECT_SPECS)

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """恒抛：这一批在浏览器里跑，服务端没有它们的实现。

        Args: name, arguments（收下只为对上 `ToolProvider` 的形状）。
        """
        raise RunsElsewhere(
            f"{name} 在浏览器里执行，服务端没有它的实现；"
            f"它本该随回合交给前端（收到 {len(arguments)} 个入参）"
        )
