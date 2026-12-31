"""搜索操作、模块、工具、主题及常用业务说法。"""

from dataclasses import dataclass
from typing import Any

from platform_server.apps.mcp.external_services import EXTERNAL_ALIASES
from platform_server.apps.mcp.topics import TOPIC_SUMMARIES

ALIASES: dict[str, tuple[str, ...]] = {  # 操作业务检索别名
    **EXTERNAL_ALIASES,
    "collection.create_source": (
        "数据采集",
        "数据源",
        "Modbus",
        "OPCUA",
        "S7",
        "西门子",
        "PLC",
        "HTTP",
    ),
    "collection.read_point_embeddings": (
        "语义向量",
        "点位嵌入",
        "智能搜索",
        "语义搜索",
    ),
    "collection.rebuild_point_embeddings": (
        "重建向量",
        "向量重建",
        "点位嵌入",
        "智能搜索",
    ),
    "collection.import_points": ("批量导入点位", "CSV导入", "批量建点"),
    "collection.batch_delete_points": ("批量删点", "清理点位"),
    "collection.discover_certificate": (
        "证书",
        "OPCUA证书",
        "服务端证书",
        "TLS",
    ),
    "collection.get_client_certificate": ("证书", "客户端证书", "公钥"),
    "collection.create_client_certificate": ("证书", "签发证书", "OPCUA加密"),
    "collection.replace_client_certificate": ("证书", "更换证书", "轮换证书"),
    "collection.list_matches": ("搜点", "找点位", "语义搜点", "语义搜索"),
    "ledger.create_table": ("建台账", "新建台账", "数据台账"),
    "ledger.list_formulas": ("公式库", "公共公式", "公式管理"),
    "ledger.create_formula": ("公式库", "新建公式", "自定义公式"),
    "ledger.put_overrides": ("人工修正", "修改台账值", "覆盖值"),
    "ledger.delete_overrides": ("人工修正", "撤销修正"),
    "ledger.clear_overrides": ("人工修正", "批量撤销修正"),
    "ledger.start_backfill": ("历史回填", "回填", "补数"),
    "ledger.read_backfill": ("回填进度", "回填状态"),
    "ledger.cancel_backfill": ("取消回填",),
    "ledger.start_recompute": ("公式重算", "重算", "重新计算"),
    "ledger.read_recompute": ("重算进度", "重算状态"),
    "ledger.read_batch_latest": (
        "批量台账最新值",
        "多台账最新值",
        "台账最新值",
        "批量最新值",
        "batch-latest",
    ),
    "equipment.put_ac_data_binding": ("空调绑定", "EMS视图", "空调数据源"),
    "equipment.put_metric_limits": ("达标范围", "上下限", "温湿度范围"),
    "equipment.put_compliance_policy": ("季节达标", "夏冬达标"),
    "equipment.list_startup_episodes": ("开机事件", "开机记录", "达标时长"),
    "equipment.rebuild_startup_batches": ("重算开机事件", "抽取开机"),
    "equipment.get_startup_prediction_summary": (
        "开机预测对比",
        "历史对比",
        "历史预测误差",
    ),
    "equipment.backfill_startup_predictions": (
        "补全开机预测",
        "预测回填",
        "历史预测补全",
    ),
    "equipment.list_shutdown_episodes": (
        "关机事件",
        "空调关机",
        "关机记录",
        "停机失标",
    ),
    "equipment.rebuild_shutdown_batches": (
        "重算关机事件",
        "空调关机",
        "抽取关机",
    ),
    "equipment.get_shutdown_prediction_summary": (
        "关机预测对比",
        "历史对比",
        "停机误差",
    ),
    "equipment.backfill_shutdown_predictions": (
        "补全关机预测",
        "预测回填",
        "历史关机补全",
    ),
    "equipment.create_ac_model": (
        "空调预测",
        "开机预测",
        "关机预测",
        "预测模型",
    ),
    "equipment.predict_with_ac_model": ("空调试算", "达标时长试算", "空调预测"),
    "equipment.predict_shutdown_loss": ("关机失标", "停机建议", "空调预测"),
    "equipment.recommend_with_ac_model": ("开机推荐", "开机策略", "空调预测"),
    "equipment.put_publication": ("预测下发", "OPCUA下发", "空调下发"),
    "bindings.create_binding": (
        "绑点",
        "绑定点位",
        "大屏绑定",
        "接入数据",
        "绑定台账",
        "模型特效绑定",
    ),
    "bindings.list_bindings": ("绑点", "查看绑定"),
    "design.create_dashboard": ("新建大屏", "画布背景", "大屏主题", "卡片外观"),
    "design.update_dashboard": (
        "修改大屏标题",
        "大屏名称",
        "重命名大屏",
        "画布背景",
        "大屏主题",
        "边框",
        "特效",
        "大屏外观",
        "联动规则",
    ),
    "design.apply_node_edits": (
        "修改大屏标题",
        "修改画布文字",
        "改样式",
        "批量修改",
        "布局",
        "保存候选",
        "卡片特效",
        "边框",
        "呼吸描边",
        "毛玻璃",
        "模型特效配置",
        "场景特效",
    ),
    "design.read_node_outline": (
        "布局",
        "找节点",
        "右下图",
        "大屏结构",
        "按位置查找",
    ),
    "design.read_edit_receipt": ("回包丢失", "核对写入", "恢复", "回执"),
    "effects.list_plugins": (
        "特效插件",
        "特效",
        "插件",
        "风道",
        "热力",
        "全息",
        "X-Ray",
    ),
    "effects.get_plugin": (
        "特效插件详情",
        "插件参数",
        "configSchema",
        "特效",
        "插件",
    ),
    "effects.import_plugin": (
        "导入特效插件",
        "上传插件",
        "dtefx",
        "特效",
        "插件",
    ),
    "effects.publish_plugin_version": (
        "发布插件",
        "特效插件发布",
        "特效",
        "插件",
    ),
    "effects.list_plugin_references": ("插件引用", "查引用", "特效插件"),
    "effects.upload_plugin_thumbnail": ("插件封面", "插件缩略图", "特效插件"),
    "effects.delete_plugin": ("删除插件", "删特效插件", "特效插件"),
    "effects.list_model_effects": ("模型特效", "三维特效", "特效"),
    "effects.create_model_effect": (
        "创建模型特效",
        "配置模型特效",
        "模型特效",
        "三维特效",
        "特效",
    ),
    "effects.update_model_effect": (
        "修改模型特效",
        "更新模型特效",
        "模型特效",
        "特效",
    ),
    "effects.get_model_effect_definition": (
        "模型特效正文",
        "特效定义",
        "模型特效",
        "特效",
    ),
    "modeling.list_operators": ("数据分析", "算子", "建模算子"),
    "modeling.get_bdm_capabilities": ("能管取数", "BDM", "能管目录"),
    "modeling.list_bdm_catalog": ("能管取数", "BDM", "能管点位"),
    "modeling.list_templates": ("建模模板", "工作流模板"),
    "modeling.create_workflow_from_template": ("模板建工作流", "建模模板"),
    "modeling.save_pipeline_schedule": ("定时训练", "周期训练", "自动发布"),
    "modeling.list_versions": ("模型版本", "已训练模型"),
    "modeling.publish_version": ("发布模型版本", "模型版本"),
    "modeling.register_formula": ("注册公式", "模型转台账公式"),
    "modeling.list_deployments": ("部署", "模型部署", "对外服务"),
    "modeling.create_deployment": ("部署", "发布对外服务", "模型部署"),
    "modeling.switch_deployment": ("切换部署版本", "部署", "换版"),
    "modeling.rollback_deployment": ("回滚部署", "部署", "版本回滚"),
    "modeling.predict_open_model": ("推理", "模型预测", "在线推理"),
    "modeling.detect_open_model": ("异常检测", "推理", "故障检测"),
    "modeling.calculate_open_model": ("规则计算", "流向追溯", "核算"),
    "modeling.find_command": ("建模回执", "命令回执", "回包丢失"),
    "modeling.get_command": ("建模回执", "命令回执"),
    "reports.preview_template": ("预览报告", "报告试算", "报告预览"),
    "reports.import_document": ("导入Word", "Word模板", "导入报告"),
    "reports.list_api_connections": ("报告API连接", "第三方连接", "业务API"),
    "reports.create_api_connection": ("新建报告API连接", "第三方HTTP连接"),
    "reports.probe_api_source": ("报告API探测", "探针", "嗅探字段", "接口探测"),
    "reports.read_latest_render": ("最新报告", "大屏报告", "report-view"),
    "reports.read_report_runtime_settings": (
        "报告连接",
        "报告时区",
        "业务API连接",
    ),
    "publication.unpublish_dashboard": ("撤回发布", "下线大屏", "取消公开"),
    "publication.validate_dashboard": ("预检", "自检", "验证配置"),
    "runtime_params.list_dashboard_params": (
        "运行参数",
        "大屏参数",
        "系统参数",
    ),
    "runtime_params.list_collect_params": ("运行参数", "采集参数", "归档参数"),
    "runtime_params.list_collect_live_params": ("运行参数", "实时推送参数"),
    "runtime_params.list_dataset_params": ("运行参数", "台账参数"),
    "runtime_params.list_ac_params": ("运行参数", "空调参数"),
    "runtime_params.list_modeling_params": ("运行参数", "建模参数"),
    "runtime_params.list_report_params": ("运行参数", "报告参数"),
}

MODULE_ALIASES: dict[str, tuple[str, ...]] = {  # 模块业务检索别名
    "trend-chart": ("折线图", "时序曲线"),
    "category-combo-chart": ("折线图", "双轴图", "分组柱图"),
    "text-block": ("修改大屏标题", "修改画布文字", "标题文字"),
    "twin-view": (
        "三维",
        "3D",
        "模型特效",
        "特效",
        "星空",
        "底座",
        "光柱",
        "粒子",
        "能量流",
        "场景特效",
        "部件效果",
    ),
    "twin-2d-view": (
        "2D",
        "孪生",
        "2D孪生",
        "组态",
        "流程图",
        "接线图",
        "平面图",
        "预置样式",
        "styleId",
    ),
    "report-view": ("报告展示", "最新报告", "大屏报告"),
    "data-card": ("数据卡片", "可组合卡片", "卡片部件", "进度条"),
}


@dataclass(frozen=True)
class ToolEntry:
    """描述单个常驻 MCP 工具的检索条目。"""

    summary: str
    aliases: tuple[str, ...]
    next_call: dict[str, object]


TOOL_ENTRIES: dict[str, ToolEntry] = {  # 常驻工具目录条目
    "platform_discover": ToolEntry(
        summary=(
            "列出全部分组/专题/工具，" "或按业务词搜索操作、模块、工具与专题"
        ),
        aliases=("发现", "搜索", "列表", "目录", "入门", "帮助", "怎么用"),
        next_call={"name": "platform_discover", "arguments": {}},
    ),
    "platform_describe": ToolEntry(
        summary=(
            "展开 operation 契约、module_type/node_id 模块手册，"
            "或 topic 专题手册（含 topic='tools'）"
        ),
        aliases=(
            "模块手册",
            "节点手册",
            "模块参数",
            "使用方法",
            "工具说明",
            "配置字段",
            "专题手册",
            "特效手册",
            "怎么用",
        ),
        next_call={
            "name": "platform_describe",
            "arguments": {"topic": "tools"},
        },
    ),
    "platform_read": ToolEntry(
        summary=(
            "执行只读查询及无副作用预检/导出/试算/推理，"
            "支持大屏 view='outline' 过滤"
        ),
        aliases=("读取", "查询", "只读", "大纲", "outline", "试算", "推理"),
        next_call={
            "name": "platform_describe",
            "arguments": {"topic": "tools"},
        },
    ),
    "platform_write": ToolEntry(
        summary=(
            "执行创建、修改、删除、发布或启动任务，" "支持幂等键与回执恢复"
        ),
        aliases=("写入", "创建", "修改", "删除", "发布", "幂等键"),
        next_call={
            "name": "platform_describe",
            "arguments": {"topic": "tools"},
        },
    ),
    "dashboard_preview": ToolEntry(
        summary=(
            "渲染大屏草稿或未保存 changes 为 PNG，"
            "支持单节点裁切、视觉诊断与绑定核对"
        ),
        aliases=("截图", "预览", "区域截图", "遮挡", "预检", "试改"),
        next_call={
            "name": "dashboard_preview",
            "arguments": {"dashboard_id": "<大屏 UUID>"},
        },
    ),
}

TOPIC_ALIASES: dict[str, tuple[str, ...]] = {  # 专题手册检索别名
    "tools": (
        "工具用法",
        "使用方法",
        "使用说明",
        "工具说明",
        "怎么用",
        "帮助",
        "入门",
        "错误码",
        "恢复策略",
        "幂等",
        "outline",
        "field",
    ),
    "caller": (
        "我是谁",
        "权限",
        "当前权限",
        "权限码",
        "whoami",
        "账号权限",
        "服务状态",
    ),
    "collection": (
        "数据采集",
        "采集配置",
        "options_json",
        "Modbus",
        "S7",
        "西门子",
        "PLC",
        "HTTP",
        "OPCUA",
        "寻址",
        "JSONPointer",
        "证书",
        "TLS",
        "点位导入",
        "语义向量",
        "语义搜索",
        "向量重建",
    ),
    "ledger": (
        "台账",
        "台账配置",
        "公式语法",
        "跨表公式",
        "公式库",
        "values",
        "人工修正",
        "历史回填",
        "公式重算",
        "datasetKey",
    ),
    "equipment": (
        "空调",
        "空调预测",
        "空调台账",
        "空调关机",
        "开机事件",
        "关机事件",
        "停机失标",
        "两季达标",
        "EMS",
        "预测补全",
        "预测回填",
        "历史对比",
        "预测下发",
    ),
    "modeling": (
        "数据分析",
        "分析建模",
        "算子参数",
        "config_schema",
        "GraphNode",
        "observations",
        "模板配置",
        "能管",
        "BDM",
        "开放推理",
        "持久命令",
    ),
    "reports": (
        "报告模板",
        "doc_json",
        "DataNodeSpec",
        "metricRef",
        "condText",
        "dsChart",
        "dsTable",
        "collect_sources",
        "API连接",
        "接口探测",
        "探针",
        "Word导入",
        "业务API连接",
        "预览报告",
    ),
    "dashboard_appearance": (
        "大屏外观",
        "大屏特效",
        "特效",
        "画布背景",
        "背景",
        "大屏主题",
        "主题",
        "品牌",
        "brand_json",
        "边框",
        "辉光",
        "呼吸描边",
        "毛玻璃",
        "悬停辉光",
        "斜切",
        "透视",
        "联动",
        "卡片外观",
    ),
    "model_effects": (
        "3D",
        "模型特效",
        "特效",
        "特效插件",
        "插件",
        "dtefx",
        "三维特效",
        "场景特效",
        "星空",
        "底座",
        "光柱",
        "粒子",
        "风道",
        "热力",
        "X-Ray",
        "部件脉冲",
        "能量流",
        "素材上传",
        "直传",
    ),
    "bindings": (
        "绑点",
        "数据绑定",
        "大屏绑定",
        "连接点位",
        "detail_json",
        "transform_json",
        "node_key",
        "dataset_key",
        "时间窗",
        "派生绑定",
        "绑定契约",
        "槽位映射",
    ),
    "opcua": (
        "OPCUA服务端",
        "上位机",
        "上位机证书",
        "端口池",
        "地址空间",
        "节点写值",
        "信任证书",
        "opc.tcp",
    ),
    "hierarchy": ("层级图", "计量层级图", "计量拓扑", "汇流点", "版本恢复"),
    "knowledge": (
        "知识库",
        "知识库上传",
        "文档解析",
        "知识检索",
        "知识问答",
        "整库重嵌",
        "平台来源",
        "AI助手",
        "工作流提案",
    ),
    "workflows": (
        "完整流程",
        "端到端",
        "数据采集",
        "数据分析",
        "台账",
        "空调预测",
        "OPCUA",
        "层级图",
        "知识库",
        "运行参数",
        "报告",
    ),
}


def matches(query: str, terms: list[str]) -> bool:
    """忽略大小写与空白匹配搜索词，支持空格分词全命中。

    Args: query, terms。
    """
    tokens = query.casefold().split()
    if not tokens:
        return True
    folded = ["".join(term.casefold().split()) for term in terms]
    joined = "".join(tokens)
    if any(joined in term for term in folded):
        return True
    return all(any(token in term for term in folded) for token in tokens)


def extras(
    query: str, group: str, modules: list[dict[str, Any]]
) -> dict[str, object]:
    """返回搜索命中的模块、常驻工具与专题手册。Args: query, group, modules。"""
    hits = [
        {
            "module_type": module["type"],
            "name": module["display_name"],
            "usage": module["description"],
            "nextCall": {
                "name": "platform_describe",
                "arguments": {"module_type": module["type"]},
            },
        }
        for module in modules
        if matches(
            query,
            [
                module["type"],
                module["display_name"],
                module.get("category") or "",
                *(module.get("keywords") or []),
                *MODULE_ALIASES.get(module["type"], ()),
            ],
        )
    ]
    tools: list[dict[str, object]] = [
        {
            "name": tool_name,
            "summary": entry.summary,
            "matches": entry.aliases,
            "nextCall": entry.next_call,
        }
        for tool_name, entry in TOOL_ENTRIES.items()
        if matches(query, [tool_name, entry.summary, *entry.aliases])
    ]
    topics = [
        {
            "topic": topic_name,
            "summary": summary,
            "nextCall": {
                "name": "platform_describe",
                "arguments": {"topic": topic_name},
            },
        }
        for topic_name, summary in TOPIC_SUMMARIES.items()
        if matches(
            query, [topic_name, summary, *TOPIC_ALIASES.get(topic_name, ())]
        )
    ]
    return {
        "modules": hits if group in {"", "modules"} else [],
        "tools": tools if group in {"", "tools"} else [],
        "topics": topics if group in {"", "topics"} else [],
    }
