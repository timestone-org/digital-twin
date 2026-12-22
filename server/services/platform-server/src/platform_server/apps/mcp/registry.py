"""已登记的平台业务操作分组、稳定操作名、中文摘要与只读动作表。"""

GROUPS: dict[str, dict[str, str]] = {  # 业务分组与允许的 HTTP 方法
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
        "llm-point-embeddings": "get",
        "llm-point-embeddings:rebuild": "post",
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
        "dataset-tables:batch-latest": "post",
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
        "rooms/{room_id}/startup-prediction-summary": "get",
        "rooms/{room_id}/startup-prediction-backfills": "get",
        "rooms/{room_id}/startup-predictions:backfill": "post",
        "rooms/{room_id}/shutdown-batches": "get",
        "rooms/{room_id}/shutdown-batches:rebuild": "post",
        "rooms/{room_id}/shutdown-episodes": "get",
        "rooms/{room_id}/shutdown-exclusions/{started_at}": "put delete",
        "rooms/{room_id}/shutdown-prediction-summary": "get",
        "rooms/{room_id}/shutdown-prediction-backfills": "get",
        "rooms/{room_id}/shutdown-predictions:backfill": "post",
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
        "dashboards/{dashboard_id}:check-candidate": "post",
        "dashboards/{dashboard_id}/snapshots": "get post",
        "dashboards/{dashboard_id}/snapshots/{snapshot_id}": "get",
        "dashboards/{dashboard_id}/snapshots/{snapshot_id}:restore": "post",
        "dashboards/{dashboard_id}/snapshots:compare": "post",
        "dashboards/{dashboard_id}:data-quality": "post",
        "dashboards/{dashboard_id}:verify-interactions": "post",
        "dashboards/{dashboard_id}:live-runtime": "post",
        "dashboards/{dashboard_id}:twin3d-inspect": "post",
        "dashboards/{dashboard_id}:twin3d-ops": "post",
        "dashboards/{dashboard_id}/draft-bridge": "post",
        "dashboards/{dashboard_id}/draft-bridge/{bridge_id}": "get put delete",
        "dashboards/{dashboard_id}:arrange-nodes": "post",
        "dashboards/{dashboard_id}:clone-nodes": "post",
        "dashboards/{dashboard_id}:mutate-config-rows": "post",
        "dashboards/{dashboard_id}:twin2d-align": "post",
        "dashboards/{dashboard_id}:twin2d-styles": "post",
        "dashboards/{dashboard_id}:twin2d-pipes": "post",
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
        "dashboards/{dashboard_id}:plan-bindings": "post",
        "dashboards/{dashboard_id}:apply-bindings": "post",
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
        "effect-plugins/{plugin_id}": "get delete",
        "effect-plugins/{plugin_id}/references": "get",
        "effect-plugins/{plugin_id}:thumbnail": "post",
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
        "report-api-connections": "get post",
        "report-api-connections/{connection_id}": "patch delete",
        "report-api-sources:probe": "post",
        "report-renders": "get post",
        "report-renders/latest": "get",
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

GROUP_DESCRIPTIONS: dict[str, str] = {  # 各业务分组中文说明
    "collection": (
        "数据源（OPC UA / Modbus TCP / 西门子 S7 / HTTP）、TLS 证书、"
        "点位管理、语义向量索引、批量导入与历史聚合"
    ),
    "ledger": (
        "数据台账、列与公式校验、记录读写、人工修正、"
        "历史回填、重算与公共公式库"
    ),
    "equipment": (
        "车间/房间/空调台账、外部 EMS 原始数据与达标配置、"
        "开关机事件与预测对比补全、空调预测模型与下发"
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
    "reports": (
        "报告模板（台账/采集/第三方 API 来源）、在线 HTTP 连接管理与探针、"
        "试算预览、Word 导入、生成任务、最新报告摘要、定时计划与运行设置"
    ),
    "publication": "大屏校验、公开分享发布、发布状态核对与撤回",
    "runtime_params": (
        "大屏、采集、采集实时推送、台账、空调、建模与报告的在线运行参数"
    ),
}

OPERATION_NAMES: dict[tuple[str, str, str], str] = {  # 路由短名显式映射
    ("collection", "llm-point-embeddings", "get"): "read_point_embeddings",
    ("collection", "llm-point-embeddings:rebuild", "post"): (
        "rebuild_point_embeddings"
    ),
    ("ledger", "dataset-tables:batch-latest", "post"): "read_batch_latest",
    ("design", "dashboards/{dashboard_id}:check-candidate", "post"): (
        "check_candidate"
    ),
    ("design", "dashboards/{dashboard_id}/snapshots", "get"): (
        "list_snapshots"
    ),
    ("design", "dashboards/{dashboard_id}/snapshots", "post"): (
        "create_snapshot"
    ),
    ("design", "dashboards/{dashboard_id}/snapshots/{snapshot_id}", "get"): (
        "read_snapshot"
    ),
    (
        "design",
        "dashboards/{dashboard_id}/snapshots/{snapshot_id}:restore",
        "post",
    ): "restore_snapshot",
    ("design", "dashboards/{dashboard_id}/snapshots:compare", "post"): (
        "compare_snapshots"
    ),
    ("design", "dashboards/{dashboard_id}:verify-interactions", "post"): (
        "verify_interactions"
    ),
    ("design", "dashboards/{dashboard_id}:live-runtime", "post"): (
        "inspect_live_runtime"
    ),
    ("design", "dashboards/{dashboard_id}:twin3d-inspect", "post"): (
        "inspect_twin3d"
    ),
    ("design", "dashboards/{dashboard_id}:twin3d-ops", "post"): (
        "manage_twin3d_entities"
    ),
    ("design", "dashboards/{dashboard_id}/draft-bridge", "post"): (
        "open_draft_bridge"
    ),
    ("design", "dashboards/{dashboard_id}/draft-bridge/{bridge_id}", "get"): (
        "read_draft_bridge"
    ),
    ("design", "dashboards/{dashboard_id}/draft-bridge/{bridge_id}", "put"): (
        "sync_draft_bridge"
    ),
    (
        "design",
        "dashboards/{dashboard_id}/draft-bridge/{bridge_id}",
        "delete",
    ): "revoke_draft_bridge",
    ("design", "dashboards/{dashboard_id}:data-quality", "post"): (
        "inspect_data_quality"
    ),
    ("design", "dashboards/{dashboard_id}:arrange-nodes", "post"): (
        "arrange_nodes"
    ),
    ("design", "dashboards/{dashboard_id}:clone-nodes", "post"): (
        "clone_nodes"
    ),
    ("design", "dashboards/{dashboard_id}:mutate-config-rows", "post"): (
        "mutate_config_rows"
    ),
    ("design", "dashboards/{dashboard_id}:twin2d-align", "post"): (
        "align_twin2d_prims"
    ),
    ("design", "dashboards/{dashboard_id}:twin2d-styles", "post"): (
        "manage_twin2d_styles"
    ),
    ("design", "dashboards/{dashboard_id}:twin2d-pipes", "post"): (
        "manage_twin2d_pipes"
    ),
    ("bindings", "dashboards/{dashboard_id}:plan-bindings", "post"): (
        "plan_bindings"
    ),
    ("bindings", "dashboards/{dashboard_id}:apply-bindings", "post"): (
        "apply_bindings"
    ),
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
    ("effects", "effect-plugins/{plugin_id}", "delete"): "delete_plugin",
    ("effects", "effect-plugins/{plugin_id}/references", "get"): (
        "list_plugin_references"
    ),
    ("effects", "effect-plugins/{plugin_id}:thumbnail", "post"): (
        "upload_plugin_thumbnail"
    ),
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
    ("reports", "report-api-connections", "get"): "list_api_connections",
    ("reports", "report-api-connections", "post"): "create_api_connection",
    ("reports", "report-api-connections/{connection_id}", "patch"): (
        "update_api_connection"
    ),
    ("reports", "report-api-connections/{connection_id}", "delete"): (
        "delete_api_connection"
    ),
    ("reports", "report-api-sources:probe", "post"): "probe_api_source",
    ("reports", "report-renders/latest", "get"): "read_latest_render",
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

OPERATION_SUMMARIES: dict[str, str] = {  # 操作中文摘要映射
    "ledger.read_batch_latest": "按编码批量读取多张台账的最新值",
    "design.check_candidate": "对大屏候选修改执行影响分析与全链路预检",
    "design.list_snapshots": "游标分页查询大屏可恢复历史快照列表",
    "design.create_snapshot": "手动创建大屏可恢复版本快照",
    "design.read_snapshot": "读取单条大屏快照详情（不含票据与凭据）",
    "design.restore_snapshot": "按期望版本从历史快照恢复大屏并生成新版本",
    "design.compare_snapshots": (
        "按稳定标识语义对比两版快照或快照与当前版本的布局配置绑定联动差异"
    ),
    "design.verify_interactions": (
        "隔离环境下分步验证点击、弹窗、页签、显隐与跨屏跳转并拦截非只读操作"
    ),
    "design.inspect_live_runtime": (
        "授权只读实时运行态检查（首帧、刷新、质量、断线与陈旧，与隔离预览分离）"
    ),
    "design.inspect_twin3d": (
        "按配置节与实体 ID 只读查询 3D 孪生结构、绑定槽与语义诊断"
    ),
    "design.manage_twin3d_entities": (
        "按 ID 局部增删改重排 3D 孪生实体并自动核验迁移 9 类受管绑定"
    ),
    "design.open_draft_bridge": (
        "在当前标签页显式开启限时浏览器草稿桥接（不自动保存未提交修改）"
    ),
    "design.read_draft_bridge": (
        "按授权会话只读读取浏览器草稿并核对并发保存冲突"
    ),
    "design.sync_draft_bridge": "仅允许原授权标签页同步浏览器草稿与撤销栈深度",
    "design.revoke_draft_bridge": "立即撤销浏览器草稿桥接授权并清除缓存快照",
    "design.inspect_data_quality": (
        "全屏数据质量与经变换单位精度后的最终显示值对照"
    ),
    "design.arrange_nodes": (
        "大屏画布同层对齐、等距分布、同尺寸、整理与层序调整"
    ),
    "design.clone_nodes": "复制节点样式、含绑定模块或容器子树并重定向内部引用",
    "design.mutate_config_rows": "安全增删模块数组配置行并提示与迁移受影响绑定",
    "design.align_twin2d_prims": "按分组自动对齐 2D 样式或单台设备内部图元",
    "design.manage_twin2d_styles": "2D 可复用样式复制、导出与冲突感知导入",
    "design.manage_twin2d_pipes": "2D 端口管道连接、避障自动布线与路线诊断",
    "bindings.plan_bindings": "按稳定身份规划批量绑点与跨节点复制并预览冲突",
    "bindings.apply_bindings": "按期望版本整批原子提交绑点（任一冲突整批拒绝）",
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
    "reports.list_api_connections": "报告第三方业务 API 连接列表",
    "reports.create_api_connection": "新建报告第三方业务 API 连接",
    "reports.update_api_connection": "更新报告第三方业务 API 连接",
    "reports.delete_api_connection": "删除报告第三方业务 API 连接",
    "reports.probe_api_source": "配置期探测第三方业务 API 并自动识别字段",
    "reports.list_renders": "报告生成记录列表",
    "reports.read_latest_render": "读取最新成功生成的报告摘要",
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

READ_POST_OPERATIONS: frozenset[str] = frozenset(  # 只读 POST 操作集合
    {
        "collection.browse_source",
        "collection.browse_subtree",
        "collection.test_source",
        "collection.discover_certificate",
        "collection.get_client_certificate",
        "collection.aggregate_history",
        "ledger.preview_formula",
        "ledger.validate_formula",
        "ledger.read_batch_latest",
        "equipment.predict_with_ac_model",
        "equipment.predict_shutdown_loss",
        "equipment.recommend_with_ac_model",
        "design.export_dashboard",
        "design.check_candidate",
        "design.inspect_data_quality",
        "design.verify_interactions",
        "design.inspect_live_runtime",
        "design.inspect_twin3d",
        "design.compare_snapshots",
        "bindings.plan_bindings",
        "modeling.validate_pipeline",
        "modeling.export_pipeline",
        "modeling.inspect_import",
        "modeling.predict_open_model",
        "modeling.detect_open_model",
        "modeling.calculate_open_model",
        "reports.validate",
        "reports.preview_template",
        "reports.probe_api_source",
        "publication.validate_dashboard",
    }
)
