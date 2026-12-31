"""提供知识库对话工具的结果字段说明与恢复提示。"""

from dataclasses import replace

from llmcore.tools.execution import describe_tool as describe_contract
from llmcore.tools.shapes import ToolSpec

RESULTS = (  # 各工具返回字段与说明映射
    (
        "kb.list_bases",
        "bases、total、note。",
    ),
    (
        "kb.search",
        "hits(mark/chunk_id/片段)、strategy、note。",
    ),
    (
        "kb.read_chunk",
        "title、locator、before、text、after。",
    ),
    (
        "collect.search_points",
        "items、sources、note；多台user.ask。",
    ),
    (
        "collect.watch_point",
        "卡片回执；值与质量以卡片为准。",
    ),
    (
        "collect.query_history",
        "series（含点位名称、单位、时间桶与统计摘要）、interval、aggregate；空序列不编造。",
    ),
    (
        "analysis.compute",
        "确定性计算结果；若报 invalid_arguments 须修正参数重调；"
        "用户要求画图时算完须再调 chart.render。",
    ),
    (
        "diagram.render",
        "流程图卡片已由界面展示；正文禁贴 ```mermaid 源码或图链，"
        "简要解读并对 kb.search 依据贴回 ①② 角标（未查库禁写 ①②）。",
    ),
    (
        "chart.render",
        "数据图表卡片已由界面展示；正文禁写 ![](...) 链接，"
        "简要总结并对 kb.search 依据贴回 ①② 角标（未查库禁写 ①②）。",
    ),
    ("user.ask", "picked、free_text、is_cancelled；取消即停。"),
    (
        "skills.load",
        "name、instructions、resources。",
    ),
    (
        "skills.read_resource",
        "content、has_more、next_line。",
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
            "invalid_arguments 按提示修正参数重调（缺 base_id 先调 "
            "kb.list_bases，缺 node_key 先调 collect.search_points）；"
            "out_of_scope 请用户改范围；点位查询无果或失败且涉及报告统计、"
            "手册或报警解决方案时改调 kb.list_bases 与 kb.search；"
            "依赖失败按提示处理，不解释为空结果。"
        ),
    }


def with_guides(spec: ToolSpec) -> ToolSpec:
    """为工具规格补充结果输出说明。

    Args: spec。
    """
    return replace(
        spec, description=f"{spec.description}\n输出：{output_of(spec.name)}"
    )
