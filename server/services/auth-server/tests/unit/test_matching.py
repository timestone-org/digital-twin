"""验证路由权限匹配的全序排序、首条命中、通配符与默认拒绝语义。"""

import pytest

from auth_server.apps.auth.services import matching
from auth_server.apps.auth.services.matching import (
    DecisionReason,
    RuleView,
    decide,
    find_rule,
    is_redundant,
    normalize_path,
    order_rules,
    sort_key,
)


def rule(
    pattern: str,
    method: str = "*",
    codes: tuple[str, ...] = (),
    mode: str = "all",
    priority: int = 0,
) -> RuleView:
    """构造测试用路由规则视图。

    Args: pattern, method, codes, mode, priority。
    """
    return RuleView(
        path_pattern=pattern,
        http_method=method,
        permission_codes=frozenset(codes),
        match_mode=mode,
        priority=priority,
    )


def test_star_matches_across_slashes() -> None:
    """验证星号通配符可跨斜杠匹配多级路径。"""
    rules = [rule("/api/v1/auth/users*", "GET", ("user:view",), priority=1)]
    matched = find_rule(
        rules, path="/api/v1/auth/users/1/permissions", method="GET"
    )
    assert matched is not None


def test_higher_priority_wins_even_when_less_specific() -> None:
    """验证高优先级规则优先于更具体但低优先级的规则。"""
    rules = [
        rule("/api/v1/auth/users/*", "GET", ("user:view",), priority=10),
        rule("/api/v1/auth/users/me*", "*", (), priority=99),
    ]
    decision = decide(
        rules,
        path="/api/v1/auth/users/me",
        method="GET",
        held_codes=frozenset(),
    )
    assert decision.is_allowed


def test_first_match_is_final_even_if_a_looser_rule_would_pass() -> None:
    """验证首条命中规则即为最终判定结果。"""
    rules = [
        rule("/x/secret", "GET", ("admin:only",), priority=50),
        rule("/x/*", "GET", (), priority=10),
    ]
    decision = decide(
        rules, path="/x/secret", method="GET", held_codes=frozenset()
    )
    assert not decision.is_allowed
    assert decision.reason is DecisionReason.INSUFFICIENT


def test_no_matching_rule_denies() -> None:
    """验证无匹配规则时默认拒绝访问。"""
    decision = decide(
        [], path="/anything", method="GET", held_codes=frozenset({"a"})
    )
    assert not decision.is_allowed
    assert decision.reason is DecisionReason.NO_RULE


def test_empty_code_rule_allows_any_authenticated_caller() -> None:
    """验证无权限码要求的规则放行已认证请求。"""
    rules = [rule("/open", "GET", (), priority=1)]
    decision = decide(rules, path="/open", method="GET", held_codes=frozenset())
    assert decision.is_allowed
    assert decision.required_codes == frozenset()


def test_all_mode_requires_every_code() -> None:
    """验证全匹配模式要求持有全部权限码。"""
    rules = [rule("/x", "GET", ("a", "b"), priority=1)]
    assert not decide(
        rules, path="/x", method="GET", held_codes=frozenset({"a"})
    ).is_allowed
    assert decide(
        rules, path="/x", method="GET", held_codes=frozenset({"a", "b"})
    ).is_allowed


def test_any_mode_requires_only_one_code() -> None:
    """验证任一匹配模式仅要求持有其中一个权限码。"""
    rules = [rule("/x", "GET", ("a", "b"), mode="any", priority=1)]
    assert decide(
        rules, path="/x", method="GET", held_codes=frozenset({"b"})
    ).is_allowed


def test_method_specific_rule_ignores_other_methods() -> None:
    """验证限定 HTTP 方法的规则不匹配其他方法。"""
    rules = [rule("/x", "POST", ("w",), priority=1)]
    assert find_rule(rules, path="/x", method="GET") is None


def test_wildcard_method_matches_everything() -> None:
    """验证通配 HTTP 方法匹配任意请求方法。"""
    rules = [rule("/x", "*", (), priority=1)]
    assert find_rule(rules, path="/x", method="DELETE") is not None


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("/a/b?x=1", "/a/b"),
        ("/a/b/", "/a/b"),
        ("/", "/"),
        ("", "/"),
        ("/a#frag", "/a"),
        ("/a/%62?x=%31", "/a/b"),
        ("/a/b%2F", "/a/b"),
    ],
    ids=[
        "query",
        "trailing-slash",
        "root",
        "empty",
        "fragment",
        "percent-encoded",
        "encoded-trailing-slash",
    ],
)
def test_path_normalization(raw: str, expected: str) -> None:
    """验证路径规范化处理查询串、尾斜杠、片段与百分号编码。

    Args: raw, expected。
    """
    assert normalize_path(raw) == expected


def test_sort_key_is_a_total_order_on_equal_priority() -> None:
    """验证同优先级规则按确定性全序排列。"""
    shorter = rule("/aaa", "GET", priority=5)
    longer = rule("/aaaa", "GET", priority=5)
    assert sort_key(longer) < sort_key(shorter)


def test_rule_matching_a_broader_rule_with_same_verdict_is_redundant() -> None:
    """验证被更宽规则覆盖且结论一致的规则判定为冗余。"""
    broad = rule("/api/*", "GET", ("v",), priority=10)
    narrow = rule("/api/users*", "GET", ("v",), priority=20)
    assert is_redundant(narrow, [broad, narrow])


def test_rule_with_a_different_verdict_is_not_redundant() -> None:
    """验证结论与更宽规则不同的规则不判定为冗余。"""
    broad = rule("/api/*", "GET", ("v",), priority=10)
    narrow = rule("/api/users*", "GET", ("m",), priority=20)
    assert not is_redundant(narrow, [broad, narrow])


def test_only_rule_of_its_kind_is_not_redundant() -> None:
    """验证唯一存在的规则不判定为冗余。"""
    single = rule("/api/*", "GET", ("v",), priority=10)
    assert not is_redundant(single, [single])


def test_presorted_find_and_decide_skip_resorting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证预排序路由规则匹配与判定一致且不再调用排序键函数。

    Args: monkeypatch。
    """
    unsorted = [
        rule("/api/v1/auth/users*", "GET", ("user:view",), priority=10),
        rule("/api/v1/auth/users/me*", "*", (), priority=99),
        rule("/api/v1/auth/users/me/x", "GET", ("user:manage",), priority=99),
    ]
    ordered = order_rules(unsorted)
    assert ordered == tuple(sorted(unsorted, key=sort_key))

    calls = 0

    def fail_if_called(item: RuleView) -> tuple[int, int, str, str]:
        """记录排序键调用次数以验证预排序路径跳过重排。

        Args: item。
        """
        nonlocal calls
        calls += 1
        return sort_key(item)

    monkeypatch.setattr(matching, "sort_key", fail_if_called)
    matched = find_rule(
        ordered,
        path="/api/v1/auth/users/me/x",
        method="GET",
        is_sorted=True,
    )
    decision = decide(
        ordered,
        path="/api/v1/auth/users/me",
        method="GET",
        held_codes=frozenset(),
        is_sorted=True,
    )
    assert matched == ordered[0]
    assert decision.is_allowed
    assert calls == 0
