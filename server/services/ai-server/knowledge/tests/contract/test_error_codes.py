"""验证知识服务错误码分段、唯一性与 HTTP 状态码契约。"""

import inspect

from knowledge_server.apps.chat import errors as chat_errors
from knowledge_server.apps.knowledge import errors as knowledge_errors
from knowledge_server.apps.speech import errors as speech_errors
from lib.errors import AppError

DOMAIN_PREFIX = 23  # 知识服务错误码领域号
CODE_LENGTH = 5  # 错误码十进制位数
ERROR_MODULES = (knowledge_errors, chat_errors, speech_errors)  # 各模块错误定义


def _error_types() -> list[type[AppError]]:
    """收集全部业务错误子类。"""
    return [
        one
        for module in ERROR_MODULES
        for _, one in inspect.getmembers(module, inspect.isclass)
        if issubclass(one, AppError) and one is not AppError
    ]


def test_every_error_sits_in_domain_23() -> None:
    """验证全部错误码均属于领域号 23 且长度合规。"""
    for one in _error_types():
        code = str(one.code)
        assert len(code) == CODE_LENGTH, one.__name__
        assert int(code[1:3]) == DOMAIN_PREFIX, one.__name__


def test_codes_are_unique() -> None:
    """验证全部错误码互不重复。"""
    codes = [one.code for one in _error_types()]
    assert len(set(codes)) == len(codes)


def test_status_matches_the_first_digit() -> None:
    """验证错误码首位数字与 HTTP 状态码首位一致。"""
    for one in _error_types():
        assert str(one.code)[0] == str(one.http_status)[0], one.__name__


def test_nothing_answers_with_a_bare_200() -> None:
    """验证全部业务错误均返回 4xx 及以上状态码。"""
    for one in _error_types():
        assert one.http_status >= 400, one.__name__
