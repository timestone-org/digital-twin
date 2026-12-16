"""已登记的平台业务操作分组、稳定操作名、中文摘要与只读动作表。"""

# 每项显式列出方法；给 REST 新增方法不会自动扩大 MCP 的权限面。
# 现场下发写值（:write）、/internal/*、探针、匿名公开面、AI 供应商密钥与
# 历史部署密钥、原始二进制文件下载均有意保留在目录之外。
GROUPS: dict[str, dict[str, str]] = {
    "collection": {
        "collect-sources": "get post",
        "collect-sources/{source_id}": "get patch delete",
        "collect-sources/{source_id}:browse": "post",
        "collect-sources/{source_id}:browse-subtree": "post",
        "collect-sources/{source_id}:test": "post",
        "collect-sources:discover-certificate": "post",
        "collect-sources:read-client-certificate": "post",
        "collect-sources:create-client-certificate": "post",
        "collect-sources:replace-client-certificate": "post",
        "collect-points": "get post",
        "collect-points/{point_id}": "patch delete",
        "collect-points:import": "post",
        "collect-points:batch-delete": "post",
        "collect-point-matches": "get",
        "point-histories": "get",
        "point-histories/latest": "get",
        "point-histories:aggregate": "post",
    },
    "ledger": {
        "dataset-tables": "get post",
        "dataset-tables/{table_id}": "get patch delete",
        "dataset-tables/{table_id}/columns": "get post",
        "dataset-tables/{table_id}/columns/{column_id}": "patch delete",
        "dataset-tables/{table_id}/columns:reorder": "post",
        "dataset-tables/{table_id}/formula-functions": "get",
        "dataset-tables/{table_id}/formula:preview": "post",
        "dataset-tables/{table_id}/formula:validate": "post",
        "dataset-tables/{table_id}/records": "get post",
        "dataset-tables/{table_id}/records/{row_id}": "patch delete",
        "dataset-tables/{table_id}/records/{row_id}/overrides": "put delete",
        "dataset-tables/{table_id}/overrides:clear": "post",
        "dataset-tables/{table_id}/backfill": "get post delete",
        "dataset-tables/{table_id}/recompute": "get",
        "dataset-tables/{table_id}:recompute": "post",
        "dataset-tables/{table_id}/latest": "get",
        "dataset-tables/{table_id}/series": "get",
        "formulas": "get post",
        "formulas/{formula_id}": "get patch delete",
        "formulas/{formula_id}/usages": "get",
        "formulas/{formula_id}:restore": "post",
    },
    "equipment": {
        "workshops": "get post",
        "workshops/{workshop_id}": "get patch delete",
        "rooms": "get post",
        "rooms/{room_id}": "get patch delete",
        "rooms/{room_id}/live-readings": "get",
        "rooms/{room_id}/startup-batches": "get",
        "rooms/{room_id}/startup-batches:rebuild": "post",
        "rooms/{room_id}/startup-episodes": "get",
        "rooms/{room_id}/startup-exclusions/{started_at}": "put delete",
        "ac-units": "get post",
        "ac-units/{ac_unit_id}": "get patch delete",
        "ac-units:relocate": "post",
        "ac-units/{ac_unit_id}/data-bindings": "get",
        "ac-units/{ac_unit_id}/data-bindings/{dataset}": "put delete",
        "ac-units/{ac_unit_id}/metric-limits": "get put",
        "ac-units/{ac_unit_id}/compliance-policies": "get put",
        "ac-units/{ac_unit_id}/raw-samples": "get",
        "ac-units/{ac_unit_id}/raw-series": "get",
        "ac-datasets": "get",
        "ac-datasets/{dataset}/source-objects": "get",
        "ac-models": "get post",
        "ac-models/{model_id}": "get patch delete",
        "ac-models/{model_id}/predictions": "get",
        "ac-models/{model_id}/training-schedule": "get put",
        "ac-models/{model_id}/workflow-bindings": "get put",
        "ac-models/{model_id}/workflow-candidates": "get",
        "ac-models/{model_id}:adopt-version": "post",
        "ac-models/{model_id}:retrain": "post",
        "ac-models/{model_id}:predict": "post",
        "ac-models/{model_id}:predict-shutdown-loss": "post",
        "ac-models/{model_id}:recommend": "post",
        "ac-models/{model_id}/publication": "get put delete",
        "ac-models/{model_id}/publication:publish": "post",
    },
    "projects": {
        "dashboard-projects": "get post",
        "dashboard-projects/{project_id}": "get patch delete",
        "dashboard-projects/{project_id}/themes": "get post",
        "dashboard-projects/{project_id}/themes/{theme_id}": "patch delete",
        "dashboard-templates": "get post",
        "dashboard-templates/{template_id}": "get delete",
        "dashboard-templates/{template_id}:instantiate": "post",
    },
    "design": {
        "module-types": "get",
        "module-types/{module_type}": "get",
        "dashboards": "get post",
        "dashboards/{dashboard_id}": "get patch delete",
        "dashboards/{dashboard_id}/thumbnail": "get put",
        "dashboards/{dashboard_id}/nodes": "post",
        "dashboard-nodes": "get",
        "dashboard-nodes/{node_id}": "get patch delete",
        "dashboards/{dashboard_id}:replace-layout": "post",
        "dashboards/{dashboard_id}:apply-node-edits": "post",
        "dashboards/{dashboard_id}/node-outlines": "get",
        "dashboards/{dashboard_id}/edit-receipts/{command_id}": "get",
        "dashboards/{dashboard_id}:duplicate": "post",
        "dashboards/{dashboard_id}:export": "post",
        "dashboards:import": "post",
    },
    "bindings": {
        "dashboard-bindings": "get",
        "dashboard-nodes/{node_id}/bindings": "post",
        "dashboard-bindings/{binding_id}": "patch delete",
    },
    "assets": {
        "assets": "get",
        "assets/kinds": "get",
        "assets/{asset_id}": "get patch delete",
        "assets:presign-upload": "post",
        "assets/{asset_id}:finalize": "post",
        "assets/{asset_id}:recompress": "post",
        "assets/{asset_id}:presign-replacement": "post",
        "assets/{asset_id}:replace": "post",
    },
    "effects": {
        "assets/{asset_id}/effects": "get post",
        "assets/{asset_id}/effects/{effect_id}": "get patch delete",
        "assets/{asset_id}/effects/{effect_id}/definition": "get",
        "effect-plugins": "get",
        "effect-plugins/{plugin_id}": "get",
        "effect-plugins:import": "post",
        "effect-plugins/{plugin_id}/versions/{version}:publish": "post",
        "effect-plugins/{plugin_id}/versions/{version}:deprecate": "post",
        "effect-plugins/{plugin_id}/versions/{version}:disable": "post",
        "effect-plugins/{plugin_id}/versions/{version}": "delete",
    },
    "modeling": {
        "modeling-operators": "get",
        "modeling-bdm-capabilities": "get",
        "modeling-bdm-catalogs": "get",
        "modeling-bdm-indicators": "get",
        "modeling-bdm-systems": "get",
        "modeling-builtin-templates": "get",
        "modeling-templates": "get post",
        "modeling-templates/{template_id}": "get patch delete",
        "modeling-templates/{template_id}/configuration": "get",
        "modeling-templates/{template_id}:create-workflow": "post",
        "modeling-pipeline-folders": "get post",
        "modeling-pipeline-folders/{folder_id}": "patch delete",
        "modeling-pipelines": "get post",
        "modeling-pipelines/{pipeline_id}": "get patch delete",
        "modeling-pipelines/{pipeline_id}/deletion-impact": "get",
        "modeling-pipelines/{pipeline_id}:delete": "post",
        "modeling-pipelines/{pipeline_id}:validate": "post",
        "modeling-pipelines/{pipeline_id}:run": "post",
        "modeling-pipelines/{pipeline_id}:export": "post",
        "modeling-pipelines:inspect-import": "post",
        "modeling-pipelines:import": "post",
        "modeling-pipelines:move": "post",
        "modeling-pipelines/{pipeline_id}/schedule": "get put",
        "modeling-runs": "get",
        "modeling-runs/{run_id}": "get delete",
        "modeling-runs/{run_id}/deletion-impact": "get",
        "modeling-runs/{run_id}:delete": "post",
        "modeling-runs/{run_id}:cancel": "post",
        "modeling-runs/{run_id}:deploy": "post",
        "modeling-runs/{run_id}/nodes/{node_id}": "get",
        "modeling-runs/{run_id}/operator-results": "get",
        "modeling-model-versions": "get post",
        "modeling-model-versions/folders": "get post",
        "modeling-model-versions/folders/{folder_id}": "patch",
        "modeling-model-versions/{version_id}": "get patch delete",
        "modeling-model-versions/{version_id}/deletion-impact": "get",
        "modeling-model-versions/{version_id}:delete": "post",
        "modeling-model-versions/{version_id}:archive": "post",
        "modeling-model-versions/{version_id}:restore": "post",
        "modeling-model-versions/{version_id}/deployments": "get",
        "modeling-model-versions/{version_id}:register-formula": "post",
        "modeling-instances": "get post",
        "modeling-instances/{instance_id}": "get",
        "modeling-instances/{instance_id}/configuration": "get put",
        "modeling-instances/{instance_id}:train": "post",
        "modeling-instances/{instance_id}:deploy": "post",
        "modeling-instances/{instance_id}:archive": "post",
        "modeling-instances/{instance_id}:restore": "post",
        "modeling-deployments": "get post",
        "modeling-deployments/{deployment_id}": "get patch delete",
        "modeling-deployments/{deployment_id}/call-stats": "get",
        "modeling-deployments/{deployment_id}/switches": "get",
        "modeling-deployments/{deployment_id}:switch": "post",
        "modeling-deployments/{deployment_id}:rollback": "post",
        "modeling-bindings": "get post",
        "modeling-bindings/{binding_id}": "patch delete",
        "open-models/{code}": "get",
        "open-models/{code}:predict": "post",
        "open-models/{code}:detect": "post",
        "open-models/{code}:calculate": "post",
        "modeling-commands": "get",
        "modeling-commands/{command_id}": "get",
    },
    "reports": {
        "report-templates": "get post",
        "report-templates/{template_id}": "get put delete",
        "report-templates:validate": "post",
        "report-templates/{template_id}:preview": "post",
        "report-templates:upload-ticket": "post",
        "report-templates:import": "post",
        "report-renders": "get post",
        "report-renders/{render_id}": "get",
        "report-renders/runtime/settings": "get",
        "report-schedules": "get post",
        "report-schedules/{schedule_id}": "put delete",
    },
    "publication": {
        "dashboards/{dashboard_id}:validate": "post",
        "dashboards/{dashboard_id}/publication": "get",
        "dashboards/{dashboard_id}:publish": "post",
        "dashboards/{dashboard_id}:unpublish": "post",
    },
    "runtime_params": {
        "runtime-params": "get",
        "runtime-params/{section}": "put",
        "runtime-params/{section}:reset": "post",
        "collect-runtime-params": "get",
        "collect-runtime-params/{section}": "put",
        "collect-runtime-params/{section}:reset": "post",
        "collect-live-runtime-params": "get",
        "collect-live-runtime-params/{section}": "put",
        "collect-live-runtime-params/{section}:reset": "post",
        "dataset-tables/runtime-params": "get",
        "dataset-tables/runtime-params/{section}": "put",
        "dataset-tables/runtime-params/{section}:reset": "post",
        "ac-runtime-params": "get",
        "ac-runtime-params/{section}": "put",
        "ac-runtime-params/{section}:reset": "post",
        "modeling-runtime-params": "get",
        "modeling-runtime-params/{section}": "put",
        "modeling-runtime-params/{section}:reset": "post",
        "report-schedules/runtime-params": "get",
        "report-schedules/runtime-params/{section}": "put",
        "report-schedules/runtime-params/{section}:reset": "post",
    },
}

GROUP_DESCRIPTIONS: dict[str, str] = {
    "collection": (
        "数据源（OPC UA / Modbus / HTTP）、TLS 证书、"
        "点位管理、批量导入与历史聚合"
    ),
    "ledger": (
        "数据台账、列与公式校验、记录读写、人工修正、"
        "历史回填、重算与公共公式库"
    ),
    "equipment": (
        "车间/房间/空调台账、外部 EMS 原始数据与达标配置、"
        "开机事件、空调预测模型与下发"
    ),
    "projects": "大屏项目、项目主题与大屏模板管理",
    "design": (
        "大屏画布、节点树、局部修改、大纲过滤、缩略图、" "导入导出与模块清单"
    ),
    "bindings": (
        "大屏节点数据槽绑定（实时点位、台账、历史序列、静态与派生运算）"
    ),
    "assets": "图片、图标与三维模型素材查询、直传、替换、重压与删除",
    "effects": (
        "三维模型特效方案（v1 声明式 / v2 插件组合）与全局特效插件库治理"
    ),
    "modeling": (
        "分析建模工作流、能管 BDM 目录、模板、训练运行、模型版本、"
        "实例、部署、开放推理与命令回执"
    ),
    "reports": "报告模板、试算预览、Word 导入、生成任务、定时计划与运行设置",
    "publication": "大屏校验、公开分享发布、发布状态核对与撤回",
    "runtime_params": (
        "大屏、采集、采集实时推送、台账、空调、建模与报告的在线运行参数"
    ),
}

# 仅为新增路由消歧或提供语义清晰的短名；存量 124 项操作名保持原样兼容。
OPERATION_NAMES: dict[tuple[str, str, str], str] = {
    ("equipment", "ac-units/{ac_unit_id}/data-bindings", "get"): (
        "list_ac_data_bindings"
    ),
    ("equipment", "ac-units/{ac_unit_id}/data-bindings/{dataset}", "put"): (
        "put_ac_data_binding"
    ),
    ("equipment", "ac-units/{ac_unit_id}/data-bindings/{dataset}", "delete"): (
        "delete_ac_data_binding"
    ),
    ("assets", "assets/{asset_id}", "delete"): "delete_asset",
    ("assets", "assets/{asset_id}:presign-replacement", "post"): (
        "presign_replacement"
    ),
    ("assets", "assets/{asset_id}:replace", "post"): "replace_asset",
    ("effects", "assets/{asset_id}/effects", "get"): "list_model_effects",
    ("effects", "assets/{asset_id}/effects", "post"): "create_model_effect",
    ("effects", "assets/{asset_id}/effects/{effect_id}", "get"): (
        "get_model_effect"
    ),
    ("effects", "assets/{asset_id}/effects/{effect_id}", "patch"): (
        "update_model_effect"
    ),
    ("effects", "assets/{asset_id}/effects/{effect_id}", "delete"): (
        "delete_model_effect"
    ),
    ("effects", "assets/{asset_id}/effects/{effect_id}/definition", "get"): (
        "get_model_effect_definition"
    ),
    ("effects", "effect-plugins", "get"): "list_plugins",
    ("effects", "effect-plugins/{plugin_id}", "get"): "get_plugin",
    ("effects", "effect-plugins:import", "post"): "import_plugin",
    (
        "effects",
        "effect-plugins/{plugin_id}/versions/{version}:publish",
        "post",
    ): "publish_plugin_version",
    (
        "effects",
        "effect-plugins/{plugin_id}/versions/{version}:deprecate",
        "post",
    ): "deprecate_plugin_version",
    (
        "effects",
        "effect-plugins/{plugin_id}/versions/{version}:disable",
        "post",
    ): "disable_plugin_version",
    ("effects", "effect-plugins/{plugin_id}/versions/{version}", "delete"): (
        "delete_plugin_version"
    ),
    ("modeling", "modeling-templates/{template_id}/configuration", "get"): (
        "get_template_configuration"
    ),
    ("modeling", "modeling-templates/{template_id}:create-workflow", "post"): (
        "create_workflow_from_template"
    ),
    ("modeling", "modeling-pipeline-folders", "get"): "list_pipeline_folders",
    ("modeling", "modeling-pipeline-folders", "post"): "create_pipeline_folder",
    ("modeling", "modeling-pipeline-folders/{folder_id}", "patch"): (
        "rename_pipeline_folder"
    ),
    ("modeling", "modeling-pipeline-folders/{folder_id}", "delete"): (
        "delete_pipeline_folder"
    ),
    ("modeling", "modeling-pipelines/{pipeline_id}/deletion-impact", "get"): (
        "preview_pipeline_deletion"
    ),
    ("modeling", "modeling-pipelines/{pipeline_id}:delete", "post"): (
        "confirm_pipeline_deletion"
    ),
    ("modeling", "modeling-pipelines/{pipeline_id}/schedule", "get"): (
        "get_pipeline_schedule"
    ),
    ("modeling", "modeling-pipelines/{pipeline_id}/schedule", "put"): (
        "save_pipeline_schedule"
    ),
    ("modeling", "modeling-runs/{run_id}/deletion-impact", "get"): (
        "preview_run_deletion"
    ),
    ("modeling", "modeling-runs/{run_id}:delete", "post"): (
        "confirm_run_deletion"
    ),
    ("modeling", "modeling-model-versions/folders", "get"): (
        "list_model_folders"
    ),
    ("modeling", "modeling-model-versions/folders", "post"): (
        "create_model_folder"
    ),
    ("modeling", "modeling-model-versions/folders/{folder_id}", "patch"): (
        "rename_model_folder"
    ),
    (
        "modeling",
        "modeling-model-versions/{version_id}/deletion-impact",
        "get",
    ): "preview_version_deletion",
    ("modeling", "modeling-model-versions/{version_id}:delete", "post"): (
        "confirm_version_deletion"
    ),
    ("modeling", "modeling-instances/{instance_id}/configuration", "get"): (
        "get_instance_configuration"
    ),
    ("modeling", "modeling-deployments/{deployment_id}/call-stats", "get"): (
        "deployment_call_stats"
    ),
    ("modeling", "modeling-deployments/{deployment_id}/switches", "get"): (
        "list_deployment_switches"
    ),
    ("modeling", "modeling-bindings", "get"): "list_model_bindings",
    ("modeling", "modeling-bindings", "post"): "create_model_binding",
    ("modeling", "modeling-bindings/{binding_id}", "patch"): (
        "update_model_binding"
    ),
    ("modeling", "modeling-bindings/{binding_id}", "delete"): (
        "remove_model_binding"
    ),
    ("modeling", "open-models/{code}", "get"): "get_open_model_signature",
    ("modeling", "open-models/{code}:predict", "post"): "predict_open_model",
    ("modeling", "open-models/{code}:detect", "post"): "detect_open_model",
    ("modeling", "open-models/{code}:calculate", "post"): (
        "calculate_open_model"
    ),
    ("reports", "report-templates:upload-ticket", "post"): (
        "issue_upload_ticket"
    ),
    ("reports", "report-renders/runtime/settings", "get"): (
        "read_report_runtime_settings"
    ),
    ("runtime_params", "runtime-params", "get"): "list_dashboard_params",
    ("runtime_params", "runtime-params/{section}", "put"): (
        "update_dashboard_params"
    ),
    ("runtime_params", "runtime-params/{section}:reset", "post"): (
        "reset_dashboard_params"
    ),
    ("runtime_params", "collect-runtime-params", "get"): "list_collect_params",
    ("runtime_params", "collect-runtime-params/{section}", "put"): (
        "update_collect_params"
    ),
    ("runtime_params", "collect-runtime-params/{section}:reset", "post"): (
        "reset_collect_params"
    ),
    ("runtime_params", "collect-live-runtime-params", "get"): (
        "list_collect_live_params"
    ),
    ("runtime_params", "collect-live-runtime-params/{section}", "put"): (
        "update_collect_live_params"
    ),
    (
        "runtime_params",
        "collect-live-runtime-params/{section}:reset",
        "post",
    ): "reset_collect_live_params",
    ("runtime_params", "dataset-tables/runtime-params", "get"): (
        "list_dataset_params"
    ),
    ("runtime_params", "dataset-tables/runtime-params/{section}", "put"): (
        "update_dataset_params"
    ),
    (
        "runtime_params",
        "dataset-tables/runtime-params/{section}:reset",
        "post",
    ): "reset_dataset_params",
    ("runtime_params", "ac-runtime-params", "get"): "list_ac_params",
    ("runtime_params", "ac-runtime-params/{section}", "put"): (
        "update_ac_params"
    ),
    ("runtime_params", "ac-runtime-params/{section}:reset", "post"): (
        "reset_ac_params"
    ),
    ("runtime_params", "modeling-runtime-params", "get"): (
        "list_modeling_params"
    ),
    ("runtime_params", "modeling-runtime-params/{section}", "put"): (
        "update_modeling_params"
    ),
    ("runtime_params", "modeling-runtime-params/{section}:reset", "post"): (
        "reset_modeling_params"
    ),
    ("runtime_params", "report-schedules/runtime-params", "get"): (
        "list_report_params"
    ),
    ("runtime_params", "report-schedules/runtime-params/{section}", "put"): (
        "update_report_params"
    ),
    (
        "runtime_params",
        "report-schedules/runtime-params/{section}:reset",
        "post",
    ): "reset_report_params",
}

OPERATION_SUMMARIES: dict[str, str] = {
    "equipment.list_ac_models": "空调预测模型列表",
    "equipment.get_ac_model": "空调预测模型详情",
    "equipment.delete_ac_model": "删除空调预测模型",
    "assets.presign_replacement": "申请素材替换直传凭证",
    "assets.replace_asset": "确认替换素材内容（保留名称与引用）",
    "modeling.create_workflow_from_template": "基于建模模板创建独立工作流",
    "modeling.preview_pipeline_deletion": "预览删除工作流的影响范围",
    "modeling.confirm_pipeline_deletion": "按确认范围删除工作流",
    "modeling.get_pipeline_schedule": "读取工作流定时训练规则",
    "modeling.save_pipeline_schedule": "保存工作流定时训练规则",
    "modeling.preview_run_deletion": "预览删除训练记录的影响范围",
    "modeling.confirm_run_deletion": "按确认范围删除训练记录",
    "modeling.preview_version_deletion": "预览删除模型版本的影响范围",
    "modeling.confirm_version_deletion": "按确认范围删除模型版本",
    "modeling.archive_version": "归档模型版本",
    "modeling.restore_version": "恢复已归档的模型版本",
    "modeling.list_version_deployments": "查看引用该模型版本的对外服务",
    "modeling.archive_instance": "归档模型实例",
    "modeling.restore_instance": "恢复已归档的模型实例",
    "modeling.deployment_call_stats": "查看对外服务调用量统计",
    "modeling.list_deployment_switches": "查看对外服务的版本切换历史",
    "modeling.switch_deployment": "切换对外服务的部署模型版本",
    "modeling.rollback_deployment": "回滚对外服务到上一个模型版本",
    "modeling.list_model_bindings": "模型公式绑定列表",
    "modeling.update_model_binding": "更新模型公式绑定（换版本或启停）",
    "modeling.remove_model_binding": "删除模型公式绑定",
    "modeling.predict_open_model": "调用已发布模型执行在线预测",
    "modeling.detect_open_model": "调用已发布模型执行设备异常检测",
    "modeling.calculate_open_model": "调用已发布模型执行规则计算",
    "modeling.find_command": "按操作与幂等键查询建模命令回执",
    "modeling.get_command": "按命令 ID 查询建模命令回执",
    "reports.list_templates": "报告模板列表",
    "reports.create_template": "新建报告模板",
    "reports.read_template": "报告模板详情",
    "reports.update_template": "更新报告模板",
    "reports.delete_template": "删除报告模板",
    "reports.validate": "校验报告模板正文与数据引用",
    "reports.preview_template": "试算并预览报告模板数据",
    "reports.issue_upload_ticket": "申请 Word 报告模板直传凭证",
    "reports.import_document": "提交 Word 报告模板导入任务",
    "reports.list_renders": "报告生成记录列表",
    "reports.start_render": "发起报告生成任务",
    "reports.read_render": "报告生成任务详情",
    "reports.read_report_runtime_settings": (
        "查看报告时区、定时开关与可用业务 API 连接"
    ),
    "reports.list_schedules": "报告定时规则列表",
    "reports.create_schedule": "新建报告定时规则",
    "reports.update_schedule": "更新报告定时规则",
    "reports.delete_schedule": "删除报告定时规则",
    "runtime_params.list_dashboard_params": "大屏运行参数目录与当前取值",
    "runtime_params.update_dashboard_params": "修改一组大屏运行参数",
    "runtime_params.reset_dashboard_params": "恢复一组大屏运行参数的默认值",
    "runtime_params.list_collect_params": "采集与归档运行参数目录与当前取值",
    "runtime_params.update_collect_params": "修改一组采集与归档运行参数",
    "runtime_params.reset_collect_params": "恢复一组采集与归档运行参数的默认值",
    "runtime_params.list_collect_live_params": (
        "采集实时推送运行参数目录与当前取值"
    ),
    "runtime_params.update_collect_live_params": "修改一组采集实时推送运行参数",
    "runtime_params.reset_collect_live_params": (
        "恢复一组采集实时推送运行参数的默认值"
    ),
    "runtime_params.list_dataset_params": "台账采集运行参数目录与当前取值",
    "runtime_params.update_dataset_params": "修改一组台账采集运行参数",
    "runtime_params.reset_dataset_params": "恢复一组台账采集运行参数的默认值",
    "runtime_params.list_ac_params": "空调预测运行参数目录与当前取值",
    "runtime_params.update_ac_params": "修改一组空调预测运行参数",
    "runtime_params.reset_ac_params": "恢复一组空调预测运行参数的默认值",
    "runtime_params.list_modeling_params": "分析建模运行参数目录与当前取值",
    "runtime_params.update_modeling_params": "修改一组分析建模运行参数",
    "runtime_params.reset_modeling_params": "恢复一组分析建模运行参数的默认值",
    "runtime_params.list_report_params": "报告定时运行参数目录与当前取值",
    "runtime_params.update_report_params": "修改一组报告定时运行参数",
    "runtime_params.reset_report_params": "恢复一组报告定时运行参数的默认值",
}

# 无状态查询、预检、导出或推理类 POST 操作，归入只读工具 platform_read。
READ_POST_OPERATIONS: frozenset[str] = frozenset(
    {
        "collection.browse_source",
        "collection.browse_subtree",
        "collection.test_source",
        "collection.discover_certificate",
        "collection.get_client_certificate",
        "collection.aggregate_history",
        "ledger.preview_formula",
        "ledger.validate_formula",
        "equipment.predict_with_ac_model",
        "equipment.predict_shutdown_loss",
        "equipment.recommend_with_ac_model",
        "design.export_dashboard",
        "modeling.validate_pipeline",
        "modeling.export_pipeline",
        "modeling.inspect_import",
        "modeling.predict_open_model",
        "modeling.detect_open_model",
        "modeling.calculate_open_model",
        "reports.validate",
        "reports.preview_template",
        "publication.validate_dashboard",
    }
)
