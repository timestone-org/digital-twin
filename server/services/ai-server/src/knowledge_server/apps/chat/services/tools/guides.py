"""提供知识库对话工具的结果字段说明与恢复提示。"""

from dataclasses import replace

from llmcore.tools.execution import describe_tool as describe_contract
from llmcore.tools.shapes import ToolSpec

RESULTS = (  # 各工具返回字段与说明映射
    (
        "kb.list_bases",
        "bases（含文档预览）、total、note。",
    ),
    (
        "kb.search",
        "hits（含 mark、chunk_id、库/文档/定位/片段）、strategy、note。",
    ),
    (
        "kb.read_chunk",
        "document_title、locator、heading_path、before、text、after。",
    ),
    (
        "collect.search_points",
        "items、sources、note；保留完整 node_key。",
    ),
    (
        "collect.watch_point",
        "只读卡片回执；数值与质量以卡片为准。",
    ),
    (
        "collect.query_history",
        "series（含点位名称、单位、时间桶序列与统计摘要）、interval、aggregate。",
    ),
    (
        "analysis.compute",
        "确定性统计、加权比值、同环比、对比重叠、相关性、异常检测或单位换算结果。",
    ),
    (
        "diagram.render",
        "Mermaid 流程图卡片回执；若报语法错请按提示修正后重调。",
    ),
    (
        "chart.render",
        "结构化数据图表卡片回执；数据严格取自真实工具或文档。",
    ),
    ("user.ask", "picked、free_text、is_cancelled；取消采集即停止。"),
    (
        "skills.load",
        "name、instructions、resources。",
    ),
    (
        "skills.read_resource",
        "content、行号、has_more、next_line。",
    ),
    (
        "tools.describe",
        "input_schema、output、runs_on、failure。",
    ),
)


def output_of(name: str) -> str:
    """获取指定工具的结果输出说明文本。

    Args: name。
    """
    return next(
        (text for key, text in RESULTS if key == name), "以实际工具回执为准"
    )


def describe_tool(specs: tuple[ToolSpec, ...], name: str) -> dict[str, object]:
    """生成包含输出、副作用与失败处理说明的工具描述。

    Args: specs, name。
    """
    return {
        **describe_contract(specs, name),
        "output": output_of(name),
        "effect": "只读查询或当前会话中的展示，不修改知识库和设备",
        "failure": (
            "invalid_arguments 修正参数；out_of_scope 请用户改范围；依"
            "赖失败按提示处理，不解释为空结果。"
        ),
    }


def with_guides(spec: ToolSpec) -> ToolSpec:
    """为工具规格补充结果输出说明。

    Args: spec。
    """
    return replace(
        spec, description=f"{spec.description}\n输出：{output_of(spec.name)}"
    )
