"""识别数据库完整性错误命中的约束名称。"""

from sqlalchemy.exc import IntegrityError

from lib.db import classify_db_error


def violates(error: IntegrityError, constraint: str) -> bool:
    """判断完整性错误是否命中指定约束名。Args: error, constraint。"""
    return classify_db_error(error).constraint_name == constraint
