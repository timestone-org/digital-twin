"""按业务执行链声明重放语义；REST 依赖声明请求头不构成幂等证明。"""

# 使用 WriteGate.run_once 的数据库写入口。
_RECEIPTS = frozenset(
    {
        "collection.create_source",
        "collection.create_points",
        "collection.import_points",
        "ledger.create_table",
        "ledger.create_column",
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
        "modeling.start_run",
        "reports.create_template",
        "reports.create_schedule",
        "publication.publish_dashboard",
        "publication.unpublish_dashboard",
    }
)


def mode(name: str, *, is_read_only: bool) -> str:
    if is_read_only:
        return "read"
    if name == "design.apply_node_edits":
        return "transactional_receipt"
    if name == "reports.start_render":
        return "task_receipt"
    if name in _RECEIPTS:
        return "cached_receipt"
    if name == "design.replace_layout":
        return "version_guarded"
    return "verify_before_retry"


def recovery_info(name: str, *, is_read_only: bool) -> dict[str, object]:
    strategy = mode(name, is_read_only=is_read_only)
    instructions = {
        "task_receipt": "按相同账号、键、参数重发，返回原报告任务。异参冲突。",
        "read": "可重新读取当前状态。",
        "cached_receipt": (
            "仅以同一账号、目标、键及原参数在 24 "
            "小时内重放；处理中或结果未知时先核对。"
        ),
        "version_guarded": (
            "丢包后重读版本和目标字段；409 "
            "时重新比较，禁止自动换新版本覆盖。"
        ),
        "verify_before_retry": (
            "没有 MCP 重放保证。" "丢包后先按业务标识查询结果，不自动重提。"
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
    return result
