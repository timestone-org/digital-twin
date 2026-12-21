"""定义流程图与结构化数据图表展示的客户端工具规格。"""

from llmcore.tools.shapes import ToolSpec, object_schema, string_schema

RENDER_DIAGRAM = "diagram.render"  # 渲染交互式 Mermaid 流程图工具名
RENDER_CHART = "chart.render"  # 渲染结构化数据图表卡片工具名

VISUAL_SPECS: tuple[ToolSpec, ...] = (  # 可视化客户端工具规格集合
    ToolSpec(
        name=RENDER_DIAGRAM,
        description=(
            "渲染交互式 Mermaid v11 卡片：流程图用 flowchart TD"
            "（基于规程绘图时节点须忠实写入原文关键检查项、"
            '具体数值阈值如 B{"温度 28~65℃?"} '
            "与异常处置措施，不编造原文外步骤），"
            "时序图用 sequenceDiagram，状态机用 stateDiagram-v2；"
            "报错按提示修正重调；卡片自动展示，正文禁贴 ```mermaid 或图链，"
            "须简要概括核心流程，且凡涉及 kb.search 规程内容必须贴回"
            "对应 ①② 角标（未查库则禁写 ①②）。"
        ),
        parameters=object_schema(
            {
                "title": {
                    **string_schema(
                        "图表标题，简短明确，如：冷机喘振应急处置流程"
                    ),
                    "minLength": 1,
                    "maxLength": 120,
                },
                "code": {
                    **string_schema(
                        "完整 Mermaid v11 代码（不含 ```mermaid 围栏）；"
                        "节点含 () : # >= 等字符时必须用英文双引号包住，"
                        "classDef 必须写在图表类型声明之后。"
                    ),
                    "minLength": 5,
                    "maxLength": 12_000,
                },
            },
            ["title", "code"],
        ),
        runs_on="client",
    ),
    ToolSpec(
        name=RENDER_CHART,
        description=(
            "渲染结构化数据图表卡片（line/bar/line_bar/pie）；values 严格取自"
            "真实工具或文档数据，缺失传 null，无数据时不调用；卡片自动展示，"
            "正文禁写 ![]() 链接，须简要总结关键数字，且凡数据出自 "
            "kb.search 文档必须贴回对应 ①② 角标"
            "（仅查点位未查库时禁写 ①②）。"
        ),
        parameters=object_schema(
            {
                "title": {
                    **string_schema("图表标题，如：1#与2#冷机近7日功率对比"),
                    "minLength": 1,
                    "maxLength": 120,
                },
                "chart_type": {
                    "type": "string",
                    "enum": ["line", "bar", "line_bar", "pie"],
                    "description": "图表类型",
                },
                "categories": {
                    "type": "array",
                    "description": (
                        "横轴时间/类目标签数组（与每条 series.values 等长）"
                    ),
                    "items": {"type": "string"},
                    "minItems": 1,
                    "maxItems": 200,
                },
                "series": {
                    "type": "array",
                    "description": "1-8 条数据系列",
                    "minItems": 1,
                    "maxItems": 8,
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": string_schema("系列名称"),
                            "type": {
                                "type": "string",
                                "enum": ["line", "bar"],
                                "description": (
                                    "可选单系列图元类型"
                                    "（line_bar 时区分折线与柱状）"
                                ),
                            },
                            "unit": string_schema("可选单位，如 kW、kWh、℃"),
                            "y_axis_index": {
                                "type": "integer",
                                "enum": [0, 1],
                                "description": (
                                    "0=左纵轴，1=右纵轴（双Y轴用）"
                                ),
                            },
                            "values": {
                                "type": "array",
                                "description": "数值数组；缺失点传 null",
                                "items": {
                                    "anyOf": [
                                        {"type": "number"},
                                        {"type": "null"},
                                    ]
                                },
                                "minItems": 1,
                                "maxItems": 200,
                            },
                        },
                        "required": ["name", "values"],
                        "additionalProperties": False,
                    },
                },
                "y_axes": {
                    "type": "array",
                    "description": (
                        "可选 1-2 个纵轴名称与单位（索引 0 左轴，1 右轴）"
                    ),
                    "minItems": 1,
                    "maxItems": 2,
                    "items": {
                        "type": "object",
                        "properties": {
                            "name": string_schema("纵轴标题"),
                            "unit": string_schema("纵轴单位"),
                        },
                        "required": ["name"],
                        "additionalProperties": False,
                    },
                },
            },
            ["title", "chart_type", "categories", "series"],
        ),
        runs_on="client",
    ),
)
