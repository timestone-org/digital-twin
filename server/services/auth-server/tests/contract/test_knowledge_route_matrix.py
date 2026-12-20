"""验证知识库与语音接口在网关规则目录中的权限判定契约。"""

import pytest

from auth_server.apps.auth.catalog import KNOWLEDGE_MANAGE, KNOWLEDGE_USE
from auth_server.apps.auth.services.matching import find_rule
from contract.rule_views import catalog_rule_views

KNOWLEDGE_PREFIX = "/api/v1/knowledge"  # 知识库接口前缀

EXPECTED: tuple[tuple[str, str, frozenset[str]], ...] = (  # 端点期望权限映射
    (f"{KNOWLEDGE_PREFIX}/health", "GET", frozenset()),
    (f"{KNOWLEDGE_PREFIX}/ready", "GET", frozenset()),
    (f"{KNOWLEDGE_PREFIX}/openapi.json", "GET", frozenset()),
    (f"{KNOWLEDGE_PREFIX}/capabilities", "GET", frozenset({KNOWLEDGE_USE})),
    (f"{KNOWLEDGE_PREFIX}/speech/ws", "GET", frozenset({KNOWLEDGE_USE})),
    (
        f"{KNOWLEDGE_PREFIX}/knowledge-bases/library:search",
        "POST",
        frozenset({KNOWLEDGE_USE}),
    ),
    (
        f"{KNOWLEDGE_PREFIX}/knowledge-bases/library:ask",
        "POST",
        frozenset({KNOWLEDGE_USE}),
    ),
    (
        f"{KNOWLEDGE_PREFIX}/chat-sessions",
        "POST",
        frozenset({KNOWLEDGE_USE}),
    ),
)


@pytest.mark.parametrize(("path", "method", "expected"), EXPECTED)
def test_each_endpoint_resolves_to_the_intended_codes(
    path: str, method: str, expected: frozenset[str]
) -> None:
    """验证每个知识库端点均匹配到期望的权限码。

    Args: path, method, expected。
    """
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None, f"{method} {path} 没有任何规则命中，闸 1 会直接拒"
    assert rule.permission_codes == expected


def test_speech_websocket_needs_the_same_code_as_search() -> None:
    """验证语音连接端点与检索端点要求相同的使用权限。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{KNOWLEDGE_PREFIX}/speech/ws", method="GET"
    )
    assert rule is not None
    assert rule.permission_codes == frozenset({KNOWLEDGE_USE})


def test_speech_websocket_is_not_swallowed_by_a_broader_rule() -> None:
    """验证语音连接端点命中自身专属规则而非通配规则。"""
    rule = find_rule(
        catalog_rule_views(), path=f"{KNOWLEDGE_PREFIX}/speech/ws", method="GET"
    )
    assert rule is not None
    assert rule.path_pattern == f"{KNOWLEDGE_PREFIX}/speech/ws"


@pytest.mark.parametrize(
    ("suffix", "method"),
    [
        ("", "GET"),
        ("", "POST"),
        (":preview", "POST"),
        ("/job", "GET"),
        ("/job:cancel", "POST"),
    ],
)
def test_reembedding_is_always_a_management_operation(
    suffix: str, method: str
) -> None:
    """验证重嵌入相关端点均要求知识库管理权限。

    Args: suffix, method。
    """
    path = f"{KNOWLEDGE_PREFIX}/knowledge-bases/library/reembeddings{suffix}"
    rule = find_rule(catalog_rule_views(), path=path, method=method)
    assert rule is not None
    assert rule.permission_codes == frozenset({KNOWLEDGE_MANAGE})


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
def test_source_management_requires_management_permission(method: str) -> None:
    """验证知识源变更端点要求知识库管理权限。

    Args: method。
    """
    rule = find_rule(
        catalog_rule_views(),
        path=f"{KNOWLEDGE_PREFIX}/sources/source",
        method=method,
    )
    assert rule is not None
    assert rule.permission_codes == frozenset({KNOWLEDGE_MANAGE})


@pytest.mark.parametrize(
    ("module", "code"),
    [("knowledge", "knowledge:manage"), ("assistant", "assistant:manage")],
)
def test_runtime_management_routes(module: str, code: str) -> None:
    """验证各模块运行参数管理端点要求对应模块管理权限。

    Args: module, code。
    """
    root = f"/api/v1/{module}/runtime-params"
    for method, path in [
        ("GET", root),
        ("PUT", root + "/" + module),
        ("POST", root + "/" + module + ":reset"),
    ]:
        rule = find_rule(catalog_rule_views(), path=path, method=method)
        assert rule is not None
        assert rule.permission_codes == frozenset({code})
