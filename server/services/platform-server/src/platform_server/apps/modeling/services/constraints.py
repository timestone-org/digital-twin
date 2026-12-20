"""识别数据库完整性错误命中的约束名称。"""

from sqlalchemy.exc import IntegrityError


def violates(error: IntegrityError, constraint: str) -> bool:
    """判断完整性错误是否命中指定约束名。Args: error, constraint。"""
    cause = getattr(error.orig, "__cause__", None)
    return getattr(cause, "constraint_name", None) == constraint
