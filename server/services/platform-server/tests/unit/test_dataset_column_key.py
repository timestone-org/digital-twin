"""验证台账列标识校验放行中文及常见标识符并拒绝公式保留字符。"""

import pytest
from pydantic import BaseModel, ValidationError

from platform_server.apps.dataset.schemas.common import ColumnKey

# 公式语法保留字符集合
FORBIDDEN_CHARACTERS = (
    " ",
    "\t",
    "'",
    '"',
    "(",
    ")",
    ",",
    ".",
    ":",
    "{",
    "}",
    "[",
    "]",
    "@",
)


class _Holder(BaseModel):
    """用于触发列标识字段校验的模型。"""

    key: ColumnKey


@pytest.mark.parametrize("value", ["进水量", "inflow_1", "一号机_电耗", "a-b"])
def test_a_key_without_formula_tokens_is_accepted(value: str) -> None:
    """验证不含公式保留字符的列标识可通过校验。Args: value。"""
    assert _Holder(key=value).key == value


@pytest.mark.parametrize("character", FORBIDDEN_CHARACTERS)
def test_a_key_carrying_a_formula_token_is_rejected(character: str) -> None:
    """验证包含公式保留字符的列标识会被拒绝。Args: character。"""
    with pytest.raises(ValidationError):
        _Holder(key=f"a{character}b")
