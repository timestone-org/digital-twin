"""声明平台操作重放语义与丢包恢复说明。"""

_RECEIPTS = frozenset(  # 短期回执类写操作
    {
        "collection.create_source",
        "collection.create_points",
        "collection.import_points",
        "collection.create_client_certificate",
        "collection.replace_client_certificate",
        "collection.rebuild_point_embeddings",
        "ledger.create_table",
        "ledger.create_column",
        "ledger.create_formula",
        "ledger.start_backfill",
        "ledger.start_recompute",
        "equipment.rebuild_startup_batches",
        "equipment.rebuild_shutdown_batches",
        "equipment.backfill_startup_predictions",
        "equipment.backfill_shutdown_predictions",
        "equipment.create_ac_model",
        "equipment.adopt_ac_version",
        "equipment.retrain_ac_model",
        "equipment.publish_now",
        "projects.create_project",
        "projects.create_theme",
        "projects.create_template",
        "projects.instantiate_template",
        "design.create_dashboard",
        "design.create_node",
        "design.create_snapshot",
        "design.restore_snapshot",
        "design.arrange_nodes",
        "design.clone_nodes",
        "design.mutate_config_rows",
        "design.align_twin2d_prims",
        "design.manage_twin2d_styles",
        "design.manage_twin2d_pipes",
        "design.manage_twin3d_entities",
        "design.duplicate_dashboard",
        "design.import_dashboard",
        "bindings.create_binding",
        "bindings.apply_bindings",
        "modeling.create_pipeline",
        "reports.create_template",
        "reports.create_schedule",
        "reports.create_api_connection",
        "publication.publish_dashboard",
        "publication.unpublish_dashboard",
        "opcua.create_instance",
        "opcua.create_node",
        "opcua.write_node_value",
        "hierarchy.create_project",
        "knowledge.start_reembedding",
        "knowledge.create_chat_session",
    }
)

_DURABLE_COMMANDS = frozenset(  # 持久命令回执类写操作
    {
        "modeling.start_run",
        "modeling.import_pipeline",
        "modeling.move_pipelines",
        "modeling.confirm_pipeline_deletion",
        "modeling.create_pipeline_folder",
        "modeling.rename_pipeline_folder",
        "modeling.delete_pipeline_folder",
        "modeling.create_template",
        "modeling.create_workflow_from_template",
        "modeling.cancel_run",
        "modeling.deploy_run",
        "modeling.delete_run",
        "modeling.confirm_run_deletion",
        "modeling.publish_version",
        "modeling.update_version_metadata",
        "modeling.retire_version",
        "modeling.confirm_version_deletion",
        "modeling.archive_version",
        "modeling.restore_version",
        "modeling.create_model_folder",
        "modeling.rename_model_folder",
        "modeling.create_instance",
        "modeling.configure_instance",
        "modeling.train_instance",
        "modeling.deploy_instance",
        "modeling.archive_instance",
        "modeling.restore_instance",
        "modeling.create_deployment",
        "modeling.update_deployment",
        "modeling.delete_deployment",
        "modeling.switch_deployment",
        "modeling.rollback_deployment",
    }
)

_TASK_RECEIPTS = frozenset(  # 任务回执类写操作
    {
        "reports.start_render",
        "reports.import_document",
    }
)

_VERSION_GUARDED = frozenset(  # 版本并发保护类写操作
    {
        "design.replace_layout",
        "reports.update_template",
        "reports.update_schedule",
        "reports.update_api_connection",
        "hierarchy.save_project",
        "hierarchy.restore_project",
    }
)

KEYED_MODES = frozenset(  # 需携带幂等键的恢复模式
    {
        "task_receipt",
        "cached_receipt",
        "transactional_receipt",
        "durable_command",
    }
)


_MODE_GROUPS: tuple[tuple[frozenset[str], str], ...] = (  # 操作与恢复模式映射
    (frozenset({"design.apply_node_edits"}), "transactional_receipt"),
    (_DURABLE_COMMANDS, "durable_command"),
    (_TASK_RECEIPTS, "task_receipt"),
    (_RECEIPTS, "cached_receipt"),
    (_VERSION_GUARDED, "version_guarded"),
)


def mode(name: str, *, is_read_only: bool) -> str:
    """返回操作的真实重放与恢复模式。Args: name, is_read_only。"""
    if is_read_only:
        return "read"
    for operations, strategy in _MODE_GROUPS:
        if name in operations:
            return strategy
    return "verify_before_retry"


def recovery_info(name: str, *, is_read_only: bool) -> dict[str, object]:
    """生成丢包与冲突恢复说明。Args: name, is_read_only。"""
    strategy = mode(name, is_read_only=is_read_only)
    instructions = {
        "task_receipt": (
            "按相同账号、键与原参数重发，返回原报告任务；同键异参返回 409。"
        ),
        "read": "可重新读取当前状态。",
        "cached_receipt": (
            "仅以同一账号、目标、键及原参数在 24 "
            "小时内重放；处理中或结果未知时先核对。"
        ),
        "durable_command": (
            "先以同一账号与原键调用 modeling.find_command（或按返回的 "
            "command_id 调用 modeling.get_command）核对持久命令回执；"
            "相同参数重发返回原结果，同键异参返回 409。"
        ),
        "version_guarded": (
            "丢包后重读版本和目标字段；409 "
            "时重新比较，禁止自动换新版本覆盖。"
        ),
        "verify_before_retry": (
            "没有 MCP 重放保证。丢包后先按业务标识查询结果，不自动重提。"
        ),
        "transactional_receipt": (
            "同一账号和大屏以 UUID " "键查回执或重发原参数；同键异参返回 409。"
        ),
    }
    result: dict[str, object] = {
        "mode": strategy,
        "onLostResponse": instructions[strategy],
    }
    if strategy == "transactional_receipt":
        result["lookup"] = "design.read_edit_receipt"
    elif strategy == "durable_command":
        result["lookup"] = ["modeling.find_command", "modeling.get_command"]
    return result
