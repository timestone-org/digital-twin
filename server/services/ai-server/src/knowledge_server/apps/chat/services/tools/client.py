"""定义由客户端浏览器执行的交互与采集工具规格。"""

from typing import Any

from knowledge_server.apps.chat.services.tools.collect import COLLECT_SPECS
from knowledge_server.apps.chat.services.tools.visual import VISUAL_SPECS
from llmcore.tools.ports import RunsElsewhere
from llmcore.tools.shapes import ToolSpec, object_schema, string_schema

# 向用户反问选择的工具名
ASK_TOOL = "user.ask"

ASK_SPEC = ToolSpec(  # 反问工具规格定义
    name=ASK_TOOL,
    description=(
        "多台/同名歧义必调本工具勾选（禁正文反问），须单独成批；"
        "选项value填node_key；取消即停，不猜测。"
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
    """提供下发至浏览器执行的客户端工具规格集合。"""

    name = "client"  # 客户端工具提供方标识

    def specs(self) -> tuple[ToolSpec, ...]:
        """返回本工具提供方声明的全部客户端工具规格。"""
        return (ASK_SPEC, *COLLECT_SPECS, *VISUAL_SPECS)

    async def run(self, name: str, arguments: dict[str, Any]) -> Any:
        """拒绝在服务端执行客户端工具并抛出提示异常。

        Args: name, arguments。
        """
        raise RunsElsewhere(
            f"{name} 在浏览器里执行，服务端没有它的实现；"
            f"它本该随回合交给前端（收到 {len(arguments)} 个入参）"
        )
