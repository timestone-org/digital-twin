"""按业务执行链声明重放语义；REST 依赖声明请求头不构成幂等证明。"""

# 使用 WriteGate.run_once 的数据库写入口（Redis 幂等缓存，24 小时窗口）。
_RECEIPTS = frozenset(
    {
        "collection.create_source",
        "collection.create_points",
        "collection.import_points",
        "collection.create_client_certificate",
        "collection.replace_client_certificate",
        "ledger.create_table",
        "ledger.create_column",
        "ledger.create_formula",
        "ledger.start_backfill",
        "ledger.start_recompute",
        "equipment.rebuild_startup_batches",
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
        "design.duplicate_dashboard",
        "design.import_dashboard",
        "bindings.create_binding",
        "modeling.create_pipeline",
        "reports.create_template",
        "reports.create_schedule",
        "publication.publish_dashboard",
        "publication.unpublish_dashboard",
    }
)

# 使用 DurableModelingGate / 持久建模命令回执的入口（平台 ADR-0009）。
_DURABLE_COMMANDS = frozenset(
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

_TASK_RECEIPTS = frozenset(
    {
        "reports.start_render",
        "reports.import_document",
    }
)

_VERSION_GUARDED = frozenset(
    {
        "design.replace_layout",
        "reports.update_template",
        "reports.update_schedule",
    }
)

KEYED_MODES = frozenset(
    {
        "task_receipt",
        "cached_receipt",
        "transactional_receipt",
        "durable_command",
    }
)


_MODE_GROUPS: tuple[tuple[frozenset[str], str], ...] = (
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
    """生成给 Agent 遵循的丢包与冲突恢复说明。Args: name, is_read_only。"""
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
