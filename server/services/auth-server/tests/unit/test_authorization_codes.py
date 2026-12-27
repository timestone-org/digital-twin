"""验证带来源标记的权限行拆分为内置、角色与直授三个独立码集的契约。"""

from auth_server.apps.auth.crud.user import _split_codes


def test_each_source_takes_only_the_rows_flagged_for_it() -> None:
    """验证每个来源码集仅收录对应标记为真的权限码。"""
    codes = _split_codes(
        [
            ("dashboard:view", True, True, False),
            ("dashboard:manage", True, False, True),
            ("report:export", False, True, True),
        ]
    )
    assert codes.role_codes == frozenset({"dashboard:view", "report:export"})
    assert codes.direct_codes == frozenset(
        {"dashboard:manage", "report:export"}
    )
    assert codes.builtin_codes == frozenset(
        {"dashboard:view", "dashboard:manage"}
    )


def test_builtin_baseline_keeps_codes_the_caller_does_not_hold() -> None:
    """验证内置权限基准保留调用者未持有的权限码全集。"""
    codes = _split_codes(
        [
            ("dashboard:view", True, True, False),
            ("system:admin", True, False, False),
        ]
    )
    assert codes.builtin_codes > (codes.role_codes | codes.direct_codes)


def test_no_rows_means_three_empty_sets() -> None:
    """验证输入为空时三个来源码集均为空集合。"""
    codes = _split_codes([])
    assert codes.role_codes == frozenset()
    assert codes.direct_codes == frozenset()
    assert codes.builtin_codes == frozenset()
