"""验证认证模块入参校验模型的拒绝路径与空值边界契约。"""

import pytest
from pydantic import ValidationError

from auth_server.apps.auth.schemas import (
    LoginIn,
    MeUpdateIn,
    RegistrationIn,
    RoleUpdateIn,
    RouteRuleCreateIn,
    RouteRuleUpdateIn,
    UserCreateIn,
    UserUpdateIn,
)


def test_registration_rejects_privileged_fields() -> None:
    """验证自助注册拒绝携带特权字段。"""
    with pytest.raises(ValidationError):
        RegistrationIn(
            username="newbie",
            email="n@example.com",
            password="Passw0rd12",
            role_id="00000000-0000-4000-8000-000000000001",
        )


def test_self_profile_update_rejects_privileged_fields() -> None:
    """验证个人资料更新拒绝携带特权字段。"""
    for field in ("role_id", "is_active", "permissions"):
        with pytest.raises(ValidationError):
            MeUpdateIn(**{field: "x"})


@pytest.mark.parametrize(
    "password",
    ["short1", "alllettersonly", "1234567890", "  Pw1  "],
    ids=["too-short", "no-digit", "no-letter", "whitespace-padded-short"],
)
def test_weak_passwords_are_rejected(password: str) -> None:
    """验证弱口令在入参校验阶段被拒绝。

    Args: password。
    """
    with pytest.raises(ValidationError):
        RegistrationIn(
            username="newbie", email="n@example.com", password=password
        )


def test_password_is_not_silently_trimmed() -> None:
    """验证口令字段不会被静默裁剪首尾空白。"""
    payload = RegistrationIn(
        username="newbie",
        email="n@example.com",
        password=" Passw0rd12345 ",
    )
    assert payload.password == " Passw0rd12345 "


@pytest.mark.parametrize(
    "username",
    ["ab", "_leading", "has space", "x" * 65, "汉字"],
    ids=["too-short", "bad-first-char", "space", "too-long", "non-ascii"],
)
def test_invalid_usernames_are_rejected(username: str) -> None:
    """验证非法用户名在入参校验阶段被拒绝。

    Args: username。
    """
    with pytest.raises(ValidationError):
        RegistrationIn(
            username=username, email="n@example.com", password="Passw0rd12"
        )


def test_malformed_email_is_rejected() -> None:
    """验证格式错误的邮箱被拒绝。"""
    with pytest.raises(ValidationError):
        UserCreateIn(
            username="newbie",
            email="not-an-email",
            password="Passw0rd12",
            role_id="00000000-0000-4000-8000-000000000001",
        )


def test_login_requires_non_empty_credentials() -> None:
    """验证登录请求拒绝空用户名与空口令。"""
    with pytest.raises(ValidationError):
        LoginIn(username="", password="")


def test_route_rule_pattern_must_be_absolute() -> None:
    """验证路由规则路径模式必须为绝对路径。"""
    with pytest.raises(ValidationError):
        RouteRuleCreateIn(path_pattern="api/v1/x", http_method="GET")


def test_route_rule_method_is_a_string_literal_not_a_number() -> None:
    """验证路由规则 HTTP 方法拒绝数字输入。"""
    with pytest.raises(ValidationError):
        RouteRuleCreateIn(path_pattern="/api/v1/x", http_method=1)


def test_route_rule_priority_is_bounded() -> None:
    """验证路由规则优先级受数值范围限制。"""
    with pytest.raises(ValidationError):
        RouteRuleCreateIn(
            path_pattern="/api/v1/x", http_method="GET", priority=2**31
        )


@pytest.mark.parametrize("model", [MeUpdateIn, UserUpdateIn])
def test_profile_update_rejects_an_explicit_null_email(
    model: type[MeUpdateIn] | type[UserUpdateIn],
) -> None:
    """验证资料更新模型拒绝显式空邮箱。

    Args: model。
    """
    with pytest.raises(ValidationError, match="email"):
        model.model_validate({"email": None})


@pytest.mark.parametrize("model", [MeUpdateIn, UserUpdateIn])
def test_profile_update_still_treats_a_missing_email_as_unchanged(
    model: type[MeUpdateIn] | type[UserUpdateIn],
) -> None:
    """验证资料更新缺省邮箱字段表示保持不变。

    Args: model。
    """
    assert "email" not in model.model_validate({}).model_dump(
        exclude_unset=True
    )


@pytest.mark.parametrize(
    "field",
    [
        "path_pattern",
        "http_method",
        "permission_codes",
        "match_mode",
        "priority",
        "is_enabled",
    ],
)
def test_route_rule_update_rejects_null_on_non_nullable_fields(
    field: str,
) -> None:
    """验证路由规则更新拒绝非空字段传入显式空值。

    Args: field。
    """
    with pytest.raises(ValidationError, match=field):
        RouteRuleUpdateIn.model_validate({field: None})


def test_route_rule_update_may_clear_the_description() -> None:
    """验证路由规则更新允许显式清空描述字段。"""
    payload = RouteRuleUpdateIn.model_validate({"description": None})
    assert payload.model_dump(exclude_unset=True) == {"description": None}


def test_role_update_rejects_explicit_null_name() -> None:
    """验证角色更新拒绝显式空名称且允许清空描述。"""
    with pytest.raises(ValidationError, match="name"):
        RoleUpdateIn.model_validate({"name": None})
    assert "name" not in RoleUpdateIn.model_validate({}).model_dump(
        exclude_unset=True
    )
    cleared = RoleUpdateIn.model_validate({"description": None})
    assert cleared.model_dump(exclude_unset=True) == {"description": None}


def test_login_accepts_rfc5321_long_emails_up_to_254_chars() -> None:
    """验证登录用户名支持最长 254 字符的邮箱并拒绝超长值。"""
    long_email = f"{'a' * 64}@{'b' * 60}.{'c' * 60}.{'d' * 59}.example"
    assert len(long_email) == 254
    payload = LoginIn(username=long_email, password="Passw0rd12")
    assert payload.username == long_email
    with pytest.raises(ValidationError, match="username"):
        LoginIn(username="a" * 255, password="Passw0rd12")
