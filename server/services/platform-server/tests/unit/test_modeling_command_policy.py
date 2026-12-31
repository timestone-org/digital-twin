"""验证建模命令作用域、请求指纹与可信外部操作者边界。"""

import uuid

import pytest

from lib.auth import CallerContext
from lib.errors import PermissionDenied, ValidationFailed
from platform_server.apps.modeling.services.command_policy import (
    choose_operation,
    fingerprint,
    hash_key,
    parse_scope,
)
from platform_server.apps.modeling.services.operator_audit import (
    resolve_operator,
)

ACCOUNT = uuid.UUID("0192f0c0-0000-7000-8000-000000000011")  # 测试平台账号标识
RESOURCE = uuid.UUID("0192f0c0-0000-7000-8000-000000000012")  # 测试建模资源标识


def test_json_order_does_not_change_request_fingerprint():
    """验证 JSON 字段顺序变化不影响请求指纹，取值变化则改变指纹。"""
    original = fingerprint("POST", "/models", b'{"a":1,"b":2}', None)
    reordered = fingerprint("POST", "/models", b'{ "b":2, "a":1 }', None)
    changed = fingerprint("POST", "/models", b'{"a":2,"b":2}', None)
    assert original == reordered
    assert original != changed


@pytest.mark.parametrize("part", ["method", "path", "operator"])
def test_request_identity_fields_change_fingerprint(part):
    """验证方法、路径或操作者变化会生成不同请求指纹。Args: part。"""
    original = fingerprint("POST", "/models", b"{}", None)
    candidate = fingerprint(
        "PUT" if part == "method" else "POST",
        "/other-models" if part == "path" else "/models",
        b"{}",
        "external-user" if part == "operator" else None,
    )
    assert original != candidate


@pytest.mark.parametrize("key", ["", "a" * 257, "非ASCII", "new\nline"])
def test_invalid_idempotency_key_is_rejected(key):
    """验证非法幂等键会被拒绝。Args: key。"""
    with pytest.raises(ValidationFailed):
        hash_key(key)


@pytest.mark.parametrize("body", [b"bad json", b'{"value":NaN}', b"\xff"])
def test_invalid_json_is_rejected_before_reservation(body):
    """验证非法 JSON 请求体在计算指纹时被拒绝。Args: body。"""
    with pytest.raises(ValidationFailed):
        fingerprint("POST", "/models", body, None)


@pytest.mark.parametrize(
    ("name", "resource"),
    [("create_instance", RESOURCE), ("train_instance", None)],
)
def test_operation_requires_matching_resource_scope(name, resource):
    """验证命令操作名必须匹配是否携带资源标识。Args: name, resource。"""
    with pytest.raises(ValidationFailed):
        choose_operation(name, resource)


@pytest.mark.parametrize(
    "scope",
    [
        "other.create_instance",
        "modeling.not_real",
        "modeling.train_instance.bad",
    ],
)
def test_unknown_operation_scope_is_rejected(scope):
    """验证未知命令作用域字符串会被拒绝。Args: scope。"""
    with pytest.raises(ValidationFailed):
        parse_scope(scope)


def test_operation_recovers_resource_and_required_permission():
    """验证解析作用域可还原资源标识、所需权限及响应状态码。"""
    operation = parse_scope(f"modeling.train_instance.{RESOURCE}")
    assert operation.resource_id == RESOURCE
    assert operation.permission == "modeling:run"
    assert operation.http_status == 202
    assert operation.scope == f"modeling.train_instance.{RESOURCE}"
    assert (
        choose_operation("create_deployment", None).permission
        == "modeling:publish"
    )
    assert choose_operation("create_instance", None).http_status == 201


def test_import_pipeline_is_an_unscoped_design_command():
    """验证导入流水线属于无资源作用域的设计命令并拒绝资源标识。"""
    operation = choose_operation("import_pipeline", None)
    assert operation.scope == "modeling.import_pipeline"
    assert operation.permission == "modeling:manage"
    assert operation.http_status == 201
    with pytest.raises(ValidationFailed):
        choose_operation("import_pipeline", RESOURCE)


def test_trusted_operator_is_separate_from_platform_account():
    """验证可信网关断言的外部操作者独立于平台账号标识。"""
    caller = CallerContext(ACCOUNT, "gateway", "partner")
    identity = resolve_operator(caller, "bdm-user-7", (ACCOUNT,), "127.0.0.1")
    assert identity.account_user_id == ACCOUNT
    assert identity.external_operator_id == "bdm-user-7"


def test_untrusted_account_cannot_assert_external_identity():
    """验证非可信账号禁止声明外部操作者身份。"""
    caller = CallerContext(ACCOUNT, "regular", "partner")
    with pytest.raises(PermissionDenied):
        resolve_operator(caller, "bdm-user-7", (), None)


@pytest.mark.parametrize("operator", ["", "with spaces", "a" * 129, "操作员"])
def test_trusted_gateway_still_needs_valid_operator_identifier(operator):
    """验证可信网关提交非法外部操作者标识时仍被拒绝。Args: operator。"""
    caller = CallerContext(ACCOUNT, "gateway", "partner")
    with pytest.raises(ValidationFailed):
        resolve_operator(caller, operator, (ACCOUNT,), None)


def test_account_without_external_assertion_needs_no_gateway_trust():
    """验证未声明外部操作者时普通账号无需网关信任即可解析。"""
    caller = CallerContext(ACCOUNT, "regular", "partner")
    identity = resolve_operator(caller, None, (), None)
    assert identity.external_operator_id is None
