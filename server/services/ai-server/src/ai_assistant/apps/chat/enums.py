"""定义会话域使用的闭合枚举值集合及其 SQL 值列表生成工具。"""

SURFACE_KINDS = (  # 助手所处工作面种类集合
    "dashboard-editor",
    "twin-editor",
    "twin2d-editor",
    "dataset-table",
    "report-editor",
    "collect-source",
    "dashboard-view",
)

MESSAGE_ROLES = ("user", "assistant", "tool")  # 会话消息角色集合

STEP_KINDS = ("model", "server_tool", "client_tool")  # 执行步骤种类集合

# 执行步骤状态集合
STEP_STATES = ("running", "awaiting_client", "succeeded", "failed", "aborted")


def sql_values(values: tuple[str, ...]) -> str:
    """将字符串集合拼接为 SQL 单引号值列表。

    Args: values。
    """
    return ", ".join(f"'{value}'" for value in values)
