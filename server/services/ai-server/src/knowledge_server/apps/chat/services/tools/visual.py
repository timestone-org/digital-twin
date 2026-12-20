"""定义流程图与结构化数据图表展示的客户端工具规格。"""

from llmcore.tools.shapes import ToolSpec, object_schema, string_schema

RENDER_DIAGRAM = "diagram.render"  # 渲染交互式 Mermaid 流程图工具名
RENDER_CHART = "chart.render"  # 渲染结构化数据图表卡片工具名

VISUAL_SPECS: tuple[ToolSpec, ...] = (  # 可视化客户端工具规格集合
    ToolSpec(
        name=RENDER_DIAGRAM,
        description=(
            "在对话中渲染一张交互式 Mermaid 流程图、时序图或状态机图卡片；"
            "浏览器会实时校验 Mermaid v11 语法，若报错请按提示修正后重调。"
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
            "在对话中渲染一张结构化数据图表卡片（折线/柱状/折柱组合/饼图）；"
            "values 必须严格取自真实工具或文档数据，缺失点传 null，禁止编造。"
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
