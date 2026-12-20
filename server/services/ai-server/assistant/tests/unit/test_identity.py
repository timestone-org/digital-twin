"""验证转发上游平台身份头的白名单筛选与缺失值/空值省略契约。"""

from ai_assistant.upstream.identity import FORWARDED, caller_headers


def test_signed_identity_headers_go_through() -> None:
    """验证白名单内的签名身份头均被原样转发。"""
    given = {name: f"v{index}" for index, name in enumerate(FORWARDED)}
    assert caller_headers(given) == given


def test_unrelated_headers_are_left_behind() -> None:
    """验证不在白名单内的请求头不会被转发。"""
    got = caller_headers(
        {"X-Auth-User-Id": "u1", "Authorization": "Bearer x", "Host": "h"}
    )
    assert got == {"X-Auth-User-Id": "u1"}


def test_a_missing_header_is_omitted_not_blanked() -> None:
    """验证缺失的身份头被省略而非填充空字符串。"""
    got = caller_headers({"X-Auth-User-Id": "u1"})
    assert "X-Auth-Sig" not in got


def test_an_empty_header_is_treated_as_missing() -> None:
    """验证值为空的身份头按缺失处理并被省略。"""
    got = caller_headers({"X-Auth-User-Id": "u1", "X-Auth-Sig": ""})
    assert "X-Auth-Sig" not in got


def test_nothing_in_means_nothing_out() -> None:
    """验证输入为空映射时输出也为空映射。"""
    assert caller_headers({}) == {}
