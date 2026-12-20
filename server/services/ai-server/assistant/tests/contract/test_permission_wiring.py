"""验证权限码从已认证上下文完整透传至意图收窄闸门的契约。"""

import inspect
from typing import get_type_hints

from ai_assistant.apps.chat import deps as chat_deps
from ai_assistant.apps.chat.schemas.advance import AdvanceIn
from ai_assistant.apps.chat.services import advance_service
from ai_assistant.apps.chat.services.advance_service import AdvanceDeps
from lib.auth import CallerContext


def test_the_advance_deps_carry_the_callers_codes() -> None:
    """验证推进依赖对象包含调用者权限码字段。"""
    assert "codes" in {
        field.name for field in AdvanceDeps.__dataclass_fields__.values()
    }


def test_the_route_dependency_asks_for_an_authenticated_caller() -> None:
    """验证路由依赖声明要求已认证的调用者上下文。"""
    hints = get_type_hints(chat_deps.get_advance_deps, include_extras=True)
    annotated = [str(one) for one in hints.values()]
    assert any(CallerContext.__name__ in one for one in annotated)


def test_the_codes_do_not_come_from_the_request_body() -> None:
    """验证推进请求体不包含权限码相关字段。"""
    forbidden = {"codes", "permissions", "required_codes"}
    assert forbidden & set(AdvanceIn.model_fields) == set()


def test_the_dependency_passes_the_codes_on_rather_than_dropping_them() -> None:
    """验证路由依赖将已认证调用者的权限码继续透传。"""
    source = inspect.getsource(chat_deps.get_advance_deps)
    assert "codes=caller.permissions" in source


def test_deps_of_puts_the_codes_into_the_deps_it_builds() -> None:
    """验证依赖构造函数将权限码写入推进依赖对象。"""
    source = inspect.getsource(advance_service.deps_of)
    assert "codes=codes" in source
