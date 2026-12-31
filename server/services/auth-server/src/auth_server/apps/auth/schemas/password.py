"""定义口令强度校验约束与字段类型。"""

from typing import Annotated

from pydantic import AfterValidator, Field

MIN_LENGTH = 10  # 口令最小长度
MAX_LENGTH = 128  # 口令最大长度


def _has_letter_and_digit(value: str) -> str:
    """校验口令同时包含字母与数字。Args: value。"""
    if not any(char.isalpha() for char in value):
        raise ValueError("口令必须包含字母")
    if not any(char.isdigit() for char in value):
        raise ValueError("口令必须包含数字")
    return value


RawPassword = Annotated[
    str,
    Field(min_length=MIN_LENGTH, max_length=MAX_LENGTH),
    AfterValidator(_has_letter_and_digit),
]
