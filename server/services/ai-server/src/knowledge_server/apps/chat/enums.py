"""定义对话域的闭合取值集合及取值列表格式化工具。"""

MESSAGE_ROLES = ("user", "assistant", "tool")  # 消息角色取值
STEP_KINDS = ("model", "server_tool", "client_tool")  # 步骤类型取值
# 步骤状态取值
STEP_STATES = ("running", "awaiting_client", "succeeded", "failed", "aborted")


def sql_values(values: tuple[str, ...]) -> str:
    """将取值元组格式化为约束可用的字符串列表。

    Args: values。
    """
    return ", ".join(f"'{value}'" for value in values)
