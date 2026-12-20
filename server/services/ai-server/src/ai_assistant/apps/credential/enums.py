"""模型凭据模块的允许取值集合与值列表格式化工具。"""

PROVIDER_KINDS = ("codex",)  # 支持的凭据接入类型
AUTH_MODES = ("chatgpt",)  # 支持的认证方式


def sql_values(values: tuple[str, ...]) -> str:
    """将取值集合格式化为 SQL 值列表文本。Args: values。"""
    return ", ".join(f"'{value}'" for value in values)
