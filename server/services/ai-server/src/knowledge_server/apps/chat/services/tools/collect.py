"""定义采集点位搜索、实时卡片打开与历史分桶查询的客户端工具规格。"""

from llmcore.tools.shapes import ToolSpec, object_schema, string_schema

SEARCH_POINTS = "collect.search_points"  # 搜索实时与历史采集点位工具名
WATCH_POINT = "collect.watch_point"  # 打开实时点位卡片工具名
QUERY_HISTORY = "collect.query_history"  # 查询历史分桶聚合数据工具名
POINT_QUERY_MAX_CHARS = 80  # 点位搜索查询词最大字符数
HISTORY_MAX_POINTS = 10  # 单次历史查询允许的最大点位数

COLLECT_SPECS = (  # 采集相关客户端工具规格列表
    ToolSpec(
        name=SEARCH_POINTS,
        description=(
            "仅查现场仪表点位与node_key(统计/手册/报警方案查库)；"
            "空/无关拆词；多台user.ask，禁正文反问。"
        ),
        parameters=object_schema(
            {
                "query": {
                    **string_schema(
                        "已知点位编码时只传原始编码；否则传2–6个关键词，通常不超过40字，"
                        "例如：动力换热 2#阀门 开度。"
                        "数据源UUID单独放source_id；query仅含编码或设备与测量量。"
                    ),
                    "minLength": 1,
                    "maxLength": POINT_QUERY_MAX_CHARS,
                },
                "source_id": {
                    "description": (
                        "可选的数据源过滤。未知或未指定数据源时必须传null或省略；"
                        "不能猜测UUID，不能用全零UUID代替全部数据源。"
                        "非空值取用户明确提供的数据源UUID或真实搜索结果的source_id。"
                    ),
                    "anyOf": [
                        {"type": "string", "format": "uuid"},
                        {"type": "null"},
                    ],
                },
            },
            ["query"],
        ),
        runs_on="client",
    ),
    ToolSpec(
        name=WATCH_POINT,
        description=(
            "为真实node_key开只读实时卡片(先search_points)；"
            "多选逐个调用，回执非现场值。"
        ),
        parameters=object_schema(
            {"node_key": string_schema("搜索结果中的点位身份，原样传入")},
            ["node_key"],
        ),
        runs_on="client",
    ),
    ToolSpec(
        name=QUERY_HISTORY,
        description=(
            "仅查询1–10个具体现场仪表点位（真实 node_key）的近期历史分桶趋势；"
            "严禁用于查询日报/周报/月报/年报中的综合能耗、单耗、产量、同比环比"
            "等统计数据（统计类一律改调 kb.list_bases 与 kb.search 查报告）；"
            "必须先通过 collect.search_points 获取真实 node_key，禁止占位符；"
            "即使数据源 is_enabled=false（停采/归档），历史库仍可能有记录，"
            "必须实际调用本工具查询而勿推定无数据；"
            "指定起止时间时 range_start 与 range_end 须成对提供"
            "且省略 last_window；"
            "若返回空或失败，属统计问题请立即改查知识库报告，否则如实告知无数据，"
            "严禁编造数值；若用户同时要求统计分析与画折线/柱状图，"
            "取回数据后须依次调 analysis.compute 与 chart.render，缺一不可；"
            "正文禁提 node_key；仅查点位未查知识库时正文严禁写 ①② 角标。"
        ),
        parameters=object_schema(
            {
                "node_keys": {
                    "type": "array",
                    "description": "搜索结果返回的真实 node_key 列表（1–10个）",
                    "items": {"type": "string", "minLength": 1},
                    "minItems": 1,
                    "maxItems": HISTORY_MAX_POINTS,
                },
                "last_window": {
                    **string_schema(
                        "相对时间窗，如 1h、6h、24h、7d、30d 或 today；"
                        "未指定起止时间时使用，默认 24h。"
                    ),
                },
                "range_start": {
                    **string_schema(
                        "可选起始时间 ISO8601/RFC3339（与 range_end 成对使用）"
                    ),
                },
                "range_end": {
                    **string_schema(
                        "可选结束时间 ISO8601/RFC3339（与 range_start 成对）"
                    ),
                },
                "interval": {
                    "type": "string",
                    "enum": ["5m", "15m", "1h", "6h", "1d"],
                    "description": "可选分桶粒度；省略时按时间窗自动匹配",
                },
                "aggregate": {
                    "type": "string",
                    "enum": ["avg", "min", "max", "sum", "count"],
                    "description": "聚合口径，缺省 avg",
                },
            },
            ["node_keys"],
        ),
        runs_on="client",
    ),
)
