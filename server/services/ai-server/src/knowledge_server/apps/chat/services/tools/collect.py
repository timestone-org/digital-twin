"""定义采集点位搜索与实时卡片打开的客户端工具规格。"""

from llmcore.tools.shapes import ToolSpec, object_schema, string_schema

SEARCH_POINTS = "collect.search_points"  # 搜索实时采集点位工具名
WATCH_POINT = "collect.watch_point"  # 打开实时点位卡片工具名
POINT_QUERY_MAX_CHARS = 80  # 点位搜索查询词最大字符数

COLLECT_SPECS = (  # 采集相关客户端工具规格列表
    ToolSpec(
        name=SEARCH_POINTS,
        description=(
            "跨来源查实时点位、报警与上下限设定值，支持多短词；"
            "空或无关时换短词重试，歧义请用户选择。"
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
            "为一个已确认的真实 node_key 打开只读实时卡片；多选逐个"
            "调用，回执不代表已收到现场值。"
        ),
        parameters=object_schema(
            {"node_key": string_schema("搜索结果中的点位身份，原样传入")},
            ["node_key"],
        ),
        runs_on="client",
    ),
)
